// The drive pickers' keys (Google Drive and OneDrive / SharePoint), saved by admins in the app (Settings → Files from
// drives, worker/signin-settings.ts) and kept encrypted in `settings` (row `signin`, its name from when it also held
// sign-in settings) with the data key (worker/secrets.ts).
//
// The rest of the Worker keeps reading them as env values (env.GOOGLE_CLIENT_ID, …): withConfig() lays the saved values
// over the environment at the start of every request. Deploy-time variables only fill in a setting the first time the
// instance sees it (`seeded`); from then on the app's value is the one used.
//
// Without a usable TOKEN_KEY or when it can't be read, the environment is used as it is; Settings shows the values but
// can't change them.
import { type Env, nowIso } from './lib';
import { type KeyStatus, dataKey } from './secrets';
import { openToken, sealToken } from './token-crypto';

export const CONFIG_KEYS = ['GOOGLE_CLIENT_ID', 'GOOGLE_PICKER_API_KEY', 'GOOGLE_APP_ID', 'MS_CLIENT_ID', 'MS_TENANT_ID', 'MS_FILES'] as const;
export type ConfigKey = (typeof CONFIG_KEYS)[number];
export type ConfigValues = Partial<Record<ConfigKey, string>>;
/** Never sent back to the browser, only "set" and their last four characters. */
export const SECRET_KEYS: readonly ConfigKey[] = ['GOOGLE_PICKER_API_KEY'];

const INFO = 'signin-config';
interface Stored { values: ConfigValues; seeded: ConfigKey[] }
export interface ConfigState { status: KeyStatus; values: ConfigValues }

const fromEnv = (env: Env): ConfigValues => Object.fromEntries(CONFIG_KEYS.filter((k) => env[k]).map((k) => [k, env[k]!]));
const readSetting = (db: D1Database, key: string) => db.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first<{ value: string }>();
const putSetting = (db: D1Database, key: string, value: string, actorId: string | null) =>
  db.prepare(
    'INSERT INTO settings (key, value, updated_by, updated_at) VALUES (?, ?, ?, ?) ' +
      'ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at',
  ).bind(key, value, actorId, nowIso());

// Kept briefly per isolate: one D1 read every few seconds rather than on every request. A save here clears it; other
// isolates catch up within TTL.
const TTL = 10_000;
let cache: { at: number; tokenKey: string; state: ConfigState } | null = null;
export const forgetConfig = () => { cache = null; };

/** The saved settings (seeding any not seen before from the environment), or the environment's when they can't be used. */
export async function configState(env: Env, fresh = false): Promise<ConfigState> {
  if (!fresh && cache && cache.tokenKey === env.TOKEN_KEY && Date.now() - cache.at < TTL) return cache.state;
  const state = await load(env);
  cache = { at: Date.now(), tokenKey: env.TOKEN_KEY ?? '', state };
  return state;
}

async function load(env: Env): Promise<ConfigState> {
  const k = await dataKey(env);
  if (k.status !== 'ok') return { status: k.status, values: fromEnv(env) };
  const row = await readSetting(env.DB, 'signin');
  let stored: Stored = { values: {}, seeded: [] };
  if (row?.value) {
    const plain = await openToken(k.material, INFO, row.value);
    if (!plain) return { status: 'key_changed', values: fromEnv(env) };
    stored = JSON.parse(plain) as Stored;
    // Older instances also kept sign-in settings here; only the drive keys are still used.
    stored.values = Object.fromEntries(Object.entries(stored.values).filter(([k]) => (CONFIG_KEYS as readonly string[]).includes(k))) as ConfigValues;
  }
  const unseen = CONFIG_KEYS.filter((key) => !stored.seeded.includes(key));
  if (unseen.length) {
    for (const key of unseen) if (env[key] && stored.values[key] === undefined) stored.values[key] = env[key];
    stored.seeded = [...stored.seeded, ...unseen];
    await putSetting(env.DB, 'signin', await sealToken(k.material, INFO, JSON.stringify(stored)), null).run();
  }
  return { status: 'ok', values: stored.values };
}

/** The environment with the saved settings laid over it: what every route reads. */
export async function withConfig(env: Env): Promise<Env> {
  const st = await configState(env);
  if (st.status !== 'ok') return env;
  return { ...env, ...Object.fromEntries(CONFIG_KEYS.map((key) => [key, st.values[key] || undefined])) };
}

/** Saves changes (an empty string clears a setting). Throws when the settings can't be saved here (no usable key). */
export async function saveConfig(env: Env, actorId: string, changes: ConfigValues): Promise<ConfigValues> {
  const k = await dataKey(env);
  if (k.status !== 'ok') throw new Error('Settings can’t be saved without a working TOKEN_KEY.');
  const st = await configState(env, true);
  const values: ConfigValues = { ...st.values };
  for (const [key, v] of Object.entries(changes) as [ConfigKey, string][]) {
    if (v) values[key] = v;
    else delete values[key];
  }
  const stored: Stored = { values, seeded: [...CONFIG_KEYS] };
  await putSetting(env.DB, 'signin', await sealToken(k.material, INFO, JSON.stringify(stored)), actorId).run();
  forgetConfig();
  return values;
}

// Settings → Files from drives (admins): the Google Drive and OneDrive pickers' keys. Saved encrypted by
// worker/signin-config.ts. The Picker API key never comes back to the browser: only whether it's set, and its last four
// characters.
//
// Mounted on /api/admin/signin, on /api only, not /v1 (an exception to docs/multi-instance.md rule 2, on purpose): /v1
// accepts the OAuth tokens AI assistants and other instances' apps use, and those shouldn't change instance settings.
import { Hono } from 'hono';
import type { SigninField, SigninSettings } from '../shared/types';
import { type AppEnv, type Ctx, auditStmt, bad, conflict, forbidden } from './lib';
import { msTenant } from './microsoft';
import { startOver, tokenKeyOk } from './secrets';
import { type ConfigKey, type ConfigValues, CONFIG_KEYS, SECRET_KEYS, configState, forgetConfig, saveConfig } from './signin-config';

export const signinAdmin = new Hono<AppEnv>();

signinAdmin.use('*', async (c, next) => {
  if (c.get('viewer').role !== 'admin') throw forbidden('Only admins can do that.');
  await next();
});

async function describe(c: Ctx): Promise<SigninSettings> {
  const st = await configState(c.env, true);
  const origin = new URL(c.req.url).origin;
  const fields = Object.fromEntries(CONFIG_KEYS.map((k): [ConfigKey, SigninField] => {
    const v = st.values[k];
    if (!v) return [k, { set: false }];
    return [k, SECRET_KEYS.includes(k) ? { set: true, hint: v.slice(-4) } : { set: true, value: v }];
  })) as Record<ConfigKey, SigninField>;
  return {
    status: st.status === 'no_key' && c.env.TOKEN_KEY ? 'short_key' : st.status,
    fields,
    redirects: { pickerOrigin: origin, onedrive: `${origin}/picker-signin.html` },
  };
}

signinAdmin.get('/', async (c) => c.json(await describe(c)));

/** One line of text, trimmed; '' clears it. */
function clean(k: ConfigKey, raw: unknown): string {
  if (typeof raw !== 'string') throw bad(`${k} must be text.`);
  const v = raw.trim();
  if (/[\r\n]/.test(v) || v.length > 2000) throw bad('That value is too long, or has line breaks in it.');
  if (k === 'MS_TENANT_ID' && v && !msTenant({ MS_TENANT_ID: v }))
    throw bad('The tenant must be your organization’s tenant ID (a GUID) or one of its domains, never “common”, “organizations” or “consumers”.');
  if (k === 'MS_FILES' && v && v !== 'on') throw bad(`${k} is "on" or empty.`);
  return v;
}

/** Saves the drive keys. Values given replace the saved ones ('' clears one); ones left out stay as they are. */
signinAdmin.put('/files', async (c) => {
  const v = c.get('viewer');
  if (!tokenKeyOk(c.env)) throw conflict('These settings are set by the deployment on this instance. Add TOKEN_KEY to its tenants file and deploy to manage them here.');
  const st = await configState(c.env, true);
  if (st.status !== 'ok') throw conflict('The saved settings can’t be read with this TOKEN_KEY. Start over below, or deploy with the old key as TOKEN_KEY_OLD.');
  const body = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
  const changes: ConfigValues = {};
  for (const k of CONFIG_KEYS) if (k in body) changes[k] = clean(k, body[k]);
  if (!Object.keys(changes).length) throw bad('Nothing to save.');
  await saveConfig(c.env, v.id, changes);
  await auditStmt(c.env.DB, v.id, 'drive_settings_changed', null, { keys: Object.keys(changes) }).run();
  return c.json(await describe(c));
});

/** After TOKEN_KEY changed without TOKEN_KEY_OLD: forget what can't be read, and start again with this key. */
signinAdmin.post('/start-over', async (c) => {
  const v = c.get('viewer');
  const st = await configState(c.env, true);
  if (st.status !== 'key_changed') throw conflict('The saved settings can be read: there’s nothing to start over.');
  await startOver(c.env);
  forgetConfig();
  await auditStmt(c.env.DB, v.id, 'drive_settings_reset', null, null).run();
  return c.json(await describe(c));
});

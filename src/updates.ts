// "Update available" for admins. SleekSky says which release the instance runs and which approved ones are newer
// (/api/app/init → release, passed on by the Worker in the bootstrap); the owner installs them from the SleekSky console,
// or they install by themselves, depending on the app's update channel. Off SleekSky there is no notice.
import { S, set } from './store';
import { api } from './api';
import type { Bootstrap } from '../shared/types';

export const APP_VERSION = __APP_VERSION__;
export const APP_COMMIT = __APP_COMMIT__;

const SEEN = 'tv:update-seen';

export interface Release { version: string; publishedAt: string | null; notes?: string; security?: boolean }

/** Works out the notice from SleekSky's answer (admins only). `force`: reload that answer now. */
export async function checkForUpdate(force = false) {
  if (S().me?.role !== 'admin' || !S().skyRelease) { set({ update: null }); return; }
  if (force) {
    set({ updateChecking: true });
    try {
      const b = await api.get<Bootstrap>('/api/bootstrap');
      set({ skyRelease: b.updates?.release ?? null });
    } catch { /* try again next time */ } finally { set({ updateChecking: false }); }
  }
  const rel = S().skyRelease;
  if (!rel) { set({ update: null, latestRelease: null }); return; }
  const p = rel.pending.at(-1);
  const latest: Release | null = p
    ? { version: p.version, publishedAt: new Date(p.at).toISOString(), notes: rel.pending.map((x) => x.notes).filter(Boolean).join('\n\n'), security: rel.pending.some((x) => x.security) }
    : rel.version ? { version: rel.version, publishedAt: null } : null;
  set({ latestRelease: latest, updateCheckedAt: Date.now(), update: p ? latest : null });
}

/** The dot on the avatar shows until the admin has looked at this version's notice. */
export const updateSeen = (version: string) => localStorage.getItem(SEEN) === version;
export function markUpdateSeen(version: string) {
  localStorage.setItem(SEEN, version);
  set({ updateSeenTick: Date.now() });
}

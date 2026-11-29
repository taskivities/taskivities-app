// Settings → Files from drives (admins): the keys that turn on picking files from Google Drive and OneDrive. Saved
// encrypted on the server (worker/signin-settings.ts). The Picker API key never comes back: a saved one shows as
// "ends in …"; leave its box empty to keep it.
import { useEffect, useState } from 'react';
import type { SigninSettings as Data } from '../../shared/types';
import { ApiError, api } from '../api';
import { toast, toastError } from '../actions';

interface Field { key: string; label: string; secret?: boolean; toggle?: string; placeholder?: string }

const FIELDS: { title: string; fields: Field[] }[] = [
  {
    title: 'Google Drive',
    fields: [
      { key: 'GOOGLE_CLIENT_ID', label: 'OAuth client ID', placeholder: '….apps.googleusercontent.com' },
      { key: 'GOOGLE_PICKER_API_KEY', label: 'Picker API key', secret: true },
      { key: 'GOOGLE_APP_ID', label: 'Cloud project number' },
    ],
  },
  {
    title: 'OneDrive and SharePoint',
    fields: [
      { key: 'MS_CLIENT_ID', label: 'Application (client) ID' },
      { key: 'MS_TENANT_ID', label: 'Directory (tenant) ID, or one of its domains', placeholder: 'contoso.com' },
      { key: 'MS_FILES', label: 'The app registration has the SPA redirect URI and file permissions', toggle: 'on' },
    ],
  },
];

export function DriveSettings() {
  const [d, setD] = useState<Data | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [saveErr, setSaveErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api.get<Data>('/api/admin/signin').then(setD).catch((e) => setErr(e instanceof Error ? e.message : 'Could not load the settings.'));
  }, []);
  const on = d ? [
    d.fields.GOOGLE_CLIENT_ID?.set && d.fields.GOOGLE_PICKER_API_KEY?.set && d.fields.GOOGLE_APP_ID?.set && 'Google Drive',
    d.fields.MS_CLIENT_ID?.set && d.fields.MS_TENANT_ID?.set && d.fields.MS_FILES?.set && 'OneDrive',
  ].filter(Boolean).join(' · ') : '';
  const readOnly = d?.status !== 'ok';
  const value = (f: Field) => draft[f.key] ?? (f.secret ? '' : d?.fields[f.key]?.value ?? '');
  const save = async () => {
    setBusy(true); setSaveErr(null);
    try {
      setD(await api.put<Data>('/api/admin/signin/files', draft));
      setDraft({}); setOpen(false); toast('Files from drives: saved.');
    } catch (e) {
      setSaveErr(e instanceof ApiError || e instanceof Error ? e.message : 'Could not save.');
    } finally {
      setBusy(false);
    }
  };
  const startOver = async () => {
    if (!confirm('Forget the saved drive keys and enter them again? This can’t be undone.')) return;
    try { setD(await api.post<Data>('/api/admin/signin/start-over')); toast('Started over. Enter the drive keys again.'); } catch (e) { toastError(e); }
  };
  return (
    <section className="sec">
      <div className="sec-h"><h2>Files from drives</h2><span className="cnt">{on || (d ? 'Off' : '')}</span></div>
      {err && <div className="set-err" role="alert">{err}</div>}
      {d?.status === 'no_key' && (
        <div className="set-note" role="status">These come from the deployment's settings on this instance, so they can't be changed here. Add a
          <b> TOKEN_KEY</b> line to its <code>tenants/&lt;instance&gt;.env</code> to manage them here; the current values move over by themselves.</div>
      )}
      {d?.status === 'short_key' && (
        <div className="set-note" role="status">This instance's TOKEN_KEY is too short to protect saved settings (it needs 32 characters or more),
          so these come from the deployment's settings and can't be changed here.</div>
      )}
      {d?.status === 'key_changed' && (
        <div className="set-err" role="alert">
          This instance's TOKEN_KEY changed, and the saved drive keys can't be read with the new one. Deploy with the old key as
          <b> TOKEN_KEY_OLD</b> (next to the new TOKEN_KEY) and they move over by themselves. If the old key is lost, start over and enter them again.
          <div className="set-actions" style={{ marginTop: 10 }}><button className="btn-ghost" data-act="drives-start-over" onClick={() => void startOver()}>Start over…</button></div>
        </div>
      )}
      {d && (
        <div className="card ss-card">
          <div className={`ss-part${open ? ' open' : ''}`} data-part="files">
            <div className="ss-head">
              <b>Google Drive and OneDrive</b>
              {on && <span className="ss-pill on">Set up</span>}
              <button className="btn-ghost sm" data-act="drives-open" onClick={() => { setOpen(!open); setSaveErr(null); setDraft({}); }}>
                {open ? 'Close' : readOnly ? 'View' : on ? 'Change' : 'Set up'}
              </button>
            </div>
            {open && (
              <div className="ss-body">
                <p>Lets people attach files from their drives, as a copy or a link. Each person picks files signed in to their own account there.
                  Google Drive needs an OAuth client (Web application), the Picker API key and the Cloud project's number; OneDrive needs a
                  single-tenant Entra app registration (see the README).</p>
                <div className="ss-paste">
                  {([['Authorized JavaScript origin (Google)', d.redirects.pickerOrigin], ['SPA redirect URI (Microsoft)', d.redirects.onedrive]] as const).map(([label, v]) => (
                    <div key={label}>
                      <span>{label}</span>
                      <code>{v}</code>
                      <button className="btn-ghost sm" onClick={() => void navigator.clipboard.writeText(v).then(() => toast('Copied.'))}>Copy</button>
                    </div>
                  ))}
                </div>
                {FIELDS.map((g) => (
                  <div key={g.title}>
                    <b className="ss-sub">{g.title}</b>
                    {g.fields.map((f) => f.toggle ? (
                      <label key={f.key} className="ss-check">
                        <input type="checkbox" disabled={readOnly} checked={value(f) === f.toggle} data-act={`drives-${f.key}`}
                          onChange={(e) => setDraft({ ...draft, [f.key]: e.target.checked ? f.toggle! : '' })} />
                        {f.label}
                      </label>
                    ) : (
                      <label key={f.key} className="ss-field">
                        <span>{f.label}</span>
                        <input className="inv-in" type={f.secret ? 'password' : 'text'} autoComplete="off" spellCheck={false} disabled={readOnly}
                          data-act={`drives-${f.key}`} value={value(f)}
                          placeholder={f.secret && d.fields[f.key]?.set ? `Saved, ends in ${d.fields[f.key].hint}. Type to replace it.` : f.placeholder ?? ''}
                          onChange={(e) => setDraft({ ...draft, [f.key]: e.target.value })} />
                      </label>
                    ))}
                  </div>
                ))}
                {saveErr && <div className="set-err" role="alert">{saveErr}</div>}
                {!readOnly && (
                  <div className="set-actions">
                    <button className="btn-primary" data-act="drives-save" disabled={busy || !Object.keys(draft).length} onClick={() => void save()}>{busy ? 'Saving…' : 'Save'}</button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

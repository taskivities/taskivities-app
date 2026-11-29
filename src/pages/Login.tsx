import { useEffect, useState } from 'react';
import { LogoMark } from '../components/ui';

const readCookie = (name: string) => {
  const m = document.cookie.match(new RegExp('(?:^|; )' + name + '=([^;]*)'));
  return m ? decodeURIComponent(m[1]) : null;
};

const MESSAGES: Record<string, string> = {
  cancelled: 'Sign-in was cancelled. Try again when you\'re ready.',
  expired: 'That sign-in link expired. Please try again.',
  platform: "SleekSky didn't complete the sign-in. Please try again.",
};

/** Whether this instance runs on SleekSky (the only way to sign in), and the team's name and wordmark. */
type Methods = { platform?: boolean; name?: string; wordmark?: string | null };

export function Login() {
  const params = new URLSearchParams(location.search);
  const error = params.get('error');
  const signedOut = params.has('signed_out');
  // Set when an AI assistant's sign-in (/authorize) sent the person here first.
  const next = params.get('next');
  const nextQs = next ? `next=${encodeURIComponent(next)}` : '';
  const [denied] = useState(() => {
    const v = readCookie('tv_denied');
    if (v) document.cookie = 'tv_denied=; Max-Age=0; Path=/';
    return v;
  });
  const [devEmail, setDevEmail] = useState('jordan@example.com');
  const [methods, setMethods] = useState<Methods | null>(null);
  const q = nextQs ? `?${nextQs}` : '';
  useEffect(() => {
    fetch('/auth/methods').then((r) => (r.ok ? r.json() : {})).then((m: Methods) => {
      // On SleekSky, nothing to choose: go straight on (people signed in to SleekSky come right back), unless the last
      // try failed or was refused, so they can read why, or they just signed out.
      if (m.platform && !error && !signedOut && !import.meta.env.DEV) { location.replace(`/auth/platform${q}`); return; }
      setMethods(m);
      if (m.name) document.title = m.name;
    }).catch(() => setMethods({}));
  }, [error, signedOut, q]);
  return (
    <div className="app">
      <div className="signin">
        <div className="si-card">
          <LogoMark big />
          {methods?.wordmark
            ? <h1 className="si-wordmark"><img src={`/wordmark.svg?v=${encodeURIComponent(methods.wordmark)}`} alt={methods.name || 'Taskivities'} /></h1>
            : <h1>{methods ? methods.name || 'Taskivities' : '\u00a0'}</h1>}
          <p>Your team's week, at a glance.</p>
          {error === 'no_access' && (
            <div className="si-msg" role="alert">
              {denied ? <><b>{denied}</b> doesn't</> : "That account doesn't"} have access to {methods?.name || 'Taskivities'}. Ask an admin to add this address (or enable it again, if it was disabled), or sign in with the one they added.
            </div>
          )}
          {error && MESSAGES[error] && <div className="si-msg" role="alert">{MESSAGES[error]}</div>}
          {signedOut && <div className="si-note" role="status">You're signed out.</div>}
          {methods?.platform
            ? <a className="gbtn primary" data-act="signin-platform" href={`/auth/platform${q}`}>Continue with SleekSky</a>
            : methods && <div className="si-msg" role="status">This app signs people in through SleekSky, and this copy isn't running there.</div>}
          <div className="si-foot">Only people an admin has added can sign in.</div>
          {import.meta.env.DEV && (
            <div className="si-dev">
              <div className="lbl">Local development sign-in</div>
              <form onSubmit={(e) => { e.preventDefault(); location.href = `/auth/dev-login?email=${encodeURIComponent(devEmail)}${nextQs ? `&${nextQs}` : ''}`; }}>
                <input value={devEmail} onChange={(e) => setDevEmail(e.target.value)} aria-label="Email to sign in as" />
                <button type="submit">Sign in</button>
              </form>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

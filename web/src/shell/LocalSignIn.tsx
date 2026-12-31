import { BookOpen, Eye, EyeOff, LogIn, UserPlus } from 'lucide-react';
import { useState } from 'react';
import { tenantProfile } from '../../../shared/tenant-profile';
import { ApiError, request } from '../api/client';
import { BrandMark } from './BrandMark';

function errorText(error: unknown, signup: boolean) {
  if (error instanceof ApiError) {
    if (error.status === 429) return 'Too many attempts. Wait a few minutes and try again.';
    if (error.code === 'registration_closed')
      return 'Registration is closed. Sign in with an existing account.';
    if (error.code === 'username_taken')
      return 'That username is taken. Choose another or sign in.';
    if (error.code === 'invalid_credentials')
      return signup
        ? 'Check your username and use a password with 15 to 256 characters.'
        : 'Check your username and password and try again.';
  }
  return 'Could not connect to your account. Please try again.';
}

export function LocalSignIn({ allowSignup }: { allowSignup: boolean }) {
  const [signup, setSignup] = useState(false);
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const action = signup ? '/auth/local/signup' : '/auth/local/login';
  return (
    <main className="tasks-signin local-signin">
      <div>
        <BrandMark size="lg" />
        <span>{tenantProfile.productName}</span>
        <h1>{signup ? 'Create your account' : 'Sign in'}</h1>
        <form
          action={action}
          method="post"
          onSubmit={async (event) => {
            event.preventDefault();
            if (busy) return;
            const data = new FormData(event.currentTarget);
            setBusy(true);
            setError('');
            try {
              await request(action, {
                method: 'POST',
                body: JSON.stringify({
                  username: data.get('username'),
                  password: data.get('password'),
                  ...(signup ? { timezone: Intl.DateTimeFormat().resolvedOptions().timeZone } : {}),
                }),
              });
              // Start a fresh query cache in the new account and keep the original route.
              window.location.reload();
            } catch (failure) {
              setError(errorText(failure, signup));
              setBusy(false);
            }
          }}
        >
          <label htmlFor="local-username">Username</label>
          <input
            autoCapitalize="none"
            autoComplete="username"
            spellCheck={false}
            autoCorrect="off"
            id="local-username"
            name="username"
            required
            minLength={3}
            maxLength={32}
            aria-describedby={signup ? 'username-help' : undefined}
          />
          {signup ? (
            <small id="username-help">
              Use 3–32 letters, numbers, dots, underscores or hyphens. Start with a letter or
              number.
            </small>
          ) : null}
          <label htmlFor="local-password">Password</label>
          <div className="local-password">
            <input
              key={action}
              autoComplete={signup ? 'new-password' : 'current-password'}
              id="local-password"
              name="password"
              required
              type={show ? 'text' : 'password'}
              minLength={signup ? 15 : 1}
              maxLength={512}
              aria-describedby={signup ? 'password-help' : undefined}
            />
            <button
              type="button"
              aria-label={show ? 'Hide password' : 'Show password'}
              onClick={() => setShow(!show)}
            >
              {show ? (
                <EyeOff size={18} aria-hidden="true" />
              ) : (
                <Eye size={18} aria-hidden="true" />
              )}
            </button>
          </div>
          {signup ? (
            <small id="password-help">
              Use at least 15 characters. Save your password because there’s no email reset.
            </small>
          ) : null}
          {error ? <p role="alert">{error}</p> : null}
          <button className="tasks-login" type="submit" disabled={busy}>
            {signup ? <UserPlus aria-hidden="true" /> : <LogIn aria-hidden="true" />}
            {busy ? 'Please wait…' : signup ? 'Create account' : 'Sign in'}
          </button>
        </form>
        {allowSignup ? (
          <button
            type="button"
            className="local-switch"
            disabled={busy}
            onClick={() => {
              setSignup(!signup);
              setShow(false);
              setError('');
            }}
          >
            {signup ? 'Already have an account? Sign in' : 'Create an account'}
          </button>
        ) : null}
        <a href="/docs" className="account-guide" target="_blank" rel="noopener noreferrer">
          <BookOpen size={16} aria-hidden="true" />
          Tasks documentation
        </a>
      </div>
    </main>
  );
}

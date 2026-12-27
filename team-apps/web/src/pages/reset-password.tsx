import { useState } from 'react';
import { Field, FormError, useSubmit } from '../components/form';
import { Gate } from '../components/gate';
import { useTitle } from '../components/shell';
import { api } from '../lib/api';
import { navigate } from '../lib/router';

export function ResetPasswordPage() {
  useTitle('New password');
  // The token is after the hash, so it is never sent in a request line or a log.
  const [token] = useState(() => location.hash.slice(1));
  const [done, setDone] = useState(false);
  const form = useSubmit(async (data) => {
    if (data.get('password') !== data.get('again'))
      throw new Error('The two passwords are not the same.');
    await api('POST', '/account/reset', { token, password: data.get('password') });
    history.replaceState(null, '', location.pathname);
    setDone(true);
  });
  return (
    <Gate focus={done ? 1 : 0.2}>
      <h1>{done ? 'Password changed' : 'New password'}</h1>
      <p className="say">
        {done
          ? 'Sign in with it now.'
          : token
            ? 'This link works once.'
            : 'This link is not complete. Open it again from the message you received.'}
      </p>
      {done ? (
        <button
          type="button"
          className="btn main big"
          onClick={() => navigate('/', { replace: true })}
        >
          Sign in
        </button>
      ) : (
        token && (
          <form onSubmit={form.submit}>
            <Field
              label="New password"
              name="password"
              type="password"
              autoComplete="new-password"
              required
              minLength={12}
              maxLength={128}
              hint="At least 12 characters."
            />
            <Field
              label="New password again"
              name="again"
              type="password"
              autoComplete="new-password"
              required
              minLength={12}
              maxLength={128}
            />
            <FormError text={form.error} />
            <button className="btn main big" disabled={form.busy}>
              Save password
            </button>
          </form>
        )
      )}
    </Gate>
  );
}

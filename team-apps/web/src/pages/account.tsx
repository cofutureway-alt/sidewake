import { Field, FormError, Switch, useSubmit } from '../components/form';
import { PageHead, useTitle } from '../components/shell';
import { api } from '../lib/api';
import { attempt, leave, refresh, useAppState, useLight } from '../lib/store';
import type { Settings } from '../lib/types';

export function AccountPage() {
  useTitle('Account');
  const { user, settings, service, apps } = useAppState();
  useLight(null);
  const password = useSubmit(async (data, form) => {
    if (data.get('password') !== data.get('again'))
      throw new Error('The two new passwords are not the same.');
    await api('POST', '/account/password', {
      current_password: data.get('current'),
      password: data.get('password'),
    });
    form.reset();
    await leave();
  });
  async function change(next: Partial<Settings>) {
    if (await attempt(() => api('PUT', '/settings', { ...settings, ...next }))) await refresh();
  }
  return (
    <>
      <PageHead title={user.name} text={user.email}>
        <button type="button" className="btn glass" onClick={() => void leave()}>
          Sign out
        </button>
      </PageHead>
      <div className="columns">
        <section className="panel glass">
          <h2>Notices</h2>
          <Switch
            label="Tell me before an app stops working"
            hint="When a renewal is due and the phone cannot be reached."
            checked={settings.renewal_reminder}
            change={(value) => void change({ renewal_reminder: value })}
          />
          <Switch
            label="Send notices by email too"
            hint={
              service.mail.configured ? `To ${user.email}.` : 'This server cannot send email yet.'
            }
            checked={settings.email_notifications}
            disabled={!service.mail.configured}
            change={(value) => void change({ email_notifications: value })}
          />
        </section>
        <section className="panel glass">
          <h2>Change password</h2>
          <form onSubmit={password.submit}>
            <Field
              label="Current password"
              name="current"
              type="password"
              autoComplete="current-password"
              required
              maxLength={128}
            />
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
            <FormError text={password.error} />
            <p className="hint">
              You are signed out everywhere and sign in again with the new password.
            </p>
            <button
              className="btn main"
              disabled={password.busy}
              onClick={() => password.setError('')}
            >
              Change password
            </button>
          </form>
        </section>
      </div>
    </>
  );
}

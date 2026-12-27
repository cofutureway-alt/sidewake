import { useState } from 'react';
import type { FormEvent } from 'react';
import { Field, FormError, useSubmit } from '../components/form';
import { Gate } from '../components/gate';
import { useTitle } from '../components/shell';
import { api } from '../lib/api';
import { enter, useStore } from '../lib/store';
import type { User } from '../lib/types';

export function SignInPage() {
  const session = useStore((value) => value.session)!;
  const setup = session.setup_required;
  useTitle(setup ? 'Set up' : 'Sign in');
  const [filled, setFilled] = useState(0);
  const [welcome, setWelcome] = useState(false);
  const form = useSubmit(async (data) => {
    const { user } = await api<{ user: User }>(
      'POST',
      setup ? '/setup' : '/login',
      Object.fromEntries(data),
    );
    setWelcome(true);
    await new Promise((done) =>
      setTimeout(done, matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 520),
    );
    await enter(user);
  });
  function measure(event: FormEvent<HTMLFormElement>) {
    const fields = [...event.currentTarget.querySelectorAll('input')];
    setFilled(fields.filter((field) => field.value && field.validity.valid).length / fields.length);
  }
  return (
    <Gate focus={welcome ? 1 : filled * 0.7}>
      <h1>{setup ? 'Set up Sidewake' : 'Sign in'}</h1>
      <p className="say">
        {setup
          ? 'Create the administrator account. You add apps and people after that.'
          : 'Install, update and renew the apps on your iPhone.'}
      </p>
      <form onSubmit={form.submit} onInput={measure}>
        {setup && session.setup_token_required && (
          <Field
            label="Setup code"
            name="setup_token"
            type="password"
            autoComplete="off"
            required
            maxLength={128}
            hint="SIDEWAKE_SETUP_TOKEN from the server settings."
          />
        )}
        {setup && (
          <Field
            label="Your name"
            name="name"
            autoComplete="name"
            required
            minLength={2}
            maxLength={60}
          />
        )}
        <Field
          label="Email"
          name="email"
          type="email"
          autoComplete="email"
          required
          maxLength={254}
        />
        <Field
          label="Password"
          name="password"
          type="password"
          autoComplete={setup ? 'new-password' : 'current-password'}
          required
          minLength={12}
          maxLength={128}
          hint={setup ? 'At least 12 characters.' : undefined}
        />
        <FormError text={form.error} />
        <button className="btn main big" disabled={form.busy}>
          {setup ? 'Create account' : 'Sign in'}
        </button>
        {!setup && (
          <p className="hint">Forgot your password? An administrator can send you a new link.</p>
        )}
      </form>
    </Gate>
  );
}

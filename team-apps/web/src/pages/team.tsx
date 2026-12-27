import { useEffect, useState } from 'react';
import { Field, FormError, useSubmit } from '../components/form';
import { Icon } from '../components/icon';
import { Confirm, Dialog, Menu } from '../components/overlay';
import { PageHead, useTitle } from '../components/shell';
import { api } from '../lib/api';
import { copyText } from '../lib/copy';
import { plural } from '../lib/format';
import { attempt, toast, useAppState, useLight } from '../lib/store';
import type { User } from '../lib/types';

type Member = User & { devices: number };

export function TeamPage() {
  useTitle('Team');
  const state = useAppState();
  useLight(null);
  const [members, setMembers] = useState<Member[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [blocking, setBlocking] = useState<Member | null>(null);
  const [link, setLink] = useState<{ name: string; url: string } | null>(null);

  async function load() {
    const result = await attempt(() => api<{ members: Member[] }>('GET', '/team'));
    if (result) setMembers(result.members);
  }
  useEffect(() => void load(), []);

  async function setAccess(member: Member, disabled: boolean) {
    if (await attempt(() => api('PATCH', `/team/${member.id}/access`, { disabled }))) await load();
  }
  async function makeLink(member: Member) {
    const result = await attempt(() =>
      api<{ path: string }>('POST', `/team/${member.id}/reset-link`),
    );
    if (result) setLink({ name: member.name, url: location.origin + result.path });
  }

  return (
    <>
      <PageHead title="Team" text="Everyone here can install published apps on their own iPhones.">
        <button type="button" className="btn glass" onClick={() => setAdding(true)}>
          <Icon name="plus" />
          Add person
        </button>
      </PageHead>
      <section className="panel glass is-list is-wide" aria-busy={!members}>
        {members?.map((member) => (
          <div key={member.id} className={`line ${member.disabled ? 'is-away' : ''}`}>
            <span>
              <strong>{member.name}</strong>
              <small>{member.email}</small>
            </span>
            <small>{member.role === 'admin' ? 'Administrator' : 'Member'}</small>
            <small>{member.disabled ? 'No access' : plural(member.devices, 'iPhone')}</small>
            {member.id === state.user.id ? (
              <span className="menu-gap" />
            ) : (
              <Menu label={`Manage ${member.name}`} icon="more">
                {(close) => (
                  <>
                    <button type="button" onClick={() => (close(), void makeLink(member))}>
                      Make a password link
                    </button>
                    {member.role !== 'admin' && (
                      <button
                        type="button"
                        onClick={() => {
                          close();
                          if (member.disabled) void setAccess(member, false);
                          else setBlocking(member);
                        }}
                      >
                        {member.disabled ? 'Give access again' : 'Remove access'}
                      </button>
                    )}
                  </>
                )}
              </Menu>
            )}
          </div>
        ))}
      </section>
      {adding && <AddPerson close={() => setAdding(false)} added={load} />}
      {blocking && (
        <Confirm
          title={`Remove access for ${blocking.name}`}
          text="They are signed out and their waiting requests stop. Their phones and history stay, and you can give access again."
          action="Remove access"
          run={() => setAccess(blocking, true)}
          close={() => setBlocking(null)}
        />
      )}
      {link && (
        <Dialog title={`Password link for ${link.name}`} close={() => setLink(null)}>
          <p>It works once and for one hour. Send it only to {link.name}.</p>
          <output className="mono code-line">{link.url}</output>
          <div className="row end">
            <button type="button" className="btn quiet" onClick={() => setLink(null)}>
              Close
            </button>
            <button
              type="button"
              className="btn main"
              onClick={async () => {
                if (await copyText(link.url)) toast('The link was copied.');
                else
                  toast('The browser did not allow copying. Select the link instead.', 'attention');
              }}
            >
              Copy link
            </button>
          </div>
        </Dialog>
      )}
    </>
  );
}

function AddPerson({ close, added }: { close: () => void; added: () => Promise<void> }) {
  const form = useSubmit(async (data) => {
    await api('POST', '/team', Object.fromEntries(data));
    await added();
    toast(`${data.get('name')} can sign in now.`);
    close();
  });
  return (
    <Dialog title="Add person" close={close}>
      <form onSubmit={form.submit}>
        <Field
          label="Name"
          name="name"
          minLength={2}
          maxLength={60}
          required
          autoFocus
          autoComplete="off"
        />
        <Field
          label="Email"
          name="email"
          type="email"
          maxLength={254}
          required
          autoComplete="off"
        />
        <Field
          label="First password"
          name="password"
          type="password"
          minLength={12}
          maxLength={128}
          required
          autoComplete="new-password"
          hint="At least 12 characters. They can change it in their account."
        />
        <FormError text={form.error} />
        <div className="row end">
          <button type="button" className="btn quiet" onClick={close}>
            Cancel
          </button>
          <button className="btn main" disabled={form.busy}>
            Add person
          </button>
        </div>
      </form>
    </Dialog>
  );
}

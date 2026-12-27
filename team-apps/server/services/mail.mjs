import nodemailer from 'nodemailer';
import { parseJson } from '../lib/util.mjs';
import { say } from '../messages/index.mjs';

export class MailWorker {
  constructor({ db, smtp, transport }) {
    this.db = db;
    this.from = smtp.from;
    this.configured = !!smtp.host && !!smtp.from;
    if (this.configured)
      this.transport =
        transport ||
        nodemailer.createTransport({
          host: smtp.host,
          port: smtp.port,
          secure: smtp.secure,
          requireTLS: !smtp.secure,
          auth: smtp.user ? { user: smtp.user, pass: smtp.password } : undefined,
          connectionTimeout: 10000,
          socketTimeout: 20000,
        });
    // A process may have stopped after SMTP accepted a message. Do not silently send it twice.
    db.prepare("UPDATE notifications SET email_state='unknown' WHERE email_state='sending'").run();
  }

  start() {
    if (!this.configured) return;
    this.timer = setInterval(() => void this.tick(), 15000);
    this.timer.unref();
  }

  tick() {
    if (this.pending) return this.pending;
    this.pending = this.sendNext()
      .catch(() => {})
      .finally(() => {
        this.pending = null;
      });
    return this.pending;
  }

  async sendNext() {
    const row = this.db
      .prepare(
        `SELECT notifications.*,users.email,settings.data AS preferences FROM notifications
         JOIN users ON users.id=notifications.user_id
         LEFT JOIN settings ON settings.user_id=users.id
         WHERE email_state='pending' AND users.disabled=0 ORDER BY created_at LIMIT 1`,
      )
      .get();
    if (!row) return;
    const mark = (state) =>
      this.db.prepare('UPDATE notifications SET email_state=? WHERE id=?').run(state, row.id);
    if (parseJson(row.preferences, {}).emailNotifications === false) return void mark('skipped');
    mark('sending');
    const name = say('mail.signature');
    try {
      await this.transport.sendMail({
        from: this.from,
        to: row.email,
        subject: `${name} | ${row.title}`,
        text: `${row.title}\n\n${row.detail}\n\n${name}`,
      });
      mark('sent');
    } catch {
      mark('failed');
    }
  }

  async stop() {
    clearInterval(this.timer);
    await this.pending;
    this.transport?.close();
  }
}

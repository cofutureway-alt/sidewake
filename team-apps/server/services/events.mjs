import { randomUUID } from 'node:crypto';

/* The activity record: who did what. */
export const createEventLog =
  (db) =>
  (userId, title, detail = '') => {
    db.prepare('INSERT INTO events(id,user_id,title,detail,created_at) VALUES(?,?,?,?,?)').run(
      randomUUID(),
      userId,
      title,
      detail,
      new Date().toISOString(),
    );
  };

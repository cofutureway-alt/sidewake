import { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { DATABASE_FILE, LEGACY_DATABASE_FILE } from '../config/legacy.mjs';
import { migrate } from './migrations.mjs';

/* Runs `work` in one write transaction. A call made inside another one joins it. */
export function transaction(db, work) {
  if (db.isTransaction) return work();
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function initializeDatabase(db) {
  db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
  transaction(db, () => migrate(db));
  return db;
}

/* An existing database from before the rename is used where it is, never renamed. */
export function databasePath(dir) {
  const current = join(dir, DATABASE_FILE);
  const earlier = join(dir, LEGACY_DATABASE_FILE);
  return !existsSync(current) && existsSync(earlier) ? earlier : current;
}

export function openDatabase(dir) {
  return initializeDatabase(new DatabaseSync(databasePath(dir)));
}

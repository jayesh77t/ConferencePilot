import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';

let dbInstance: Database.Database | null = null;

export function resolveSafeDbPath(rawPath?: string): string {
  const candidate =
    rawPath?.trim() ||
    process.env.SQLITE_DB_PATH?.trim() ||
    process.env.DATABASE_PATH?.trim() ||
    path.resolve(process.cwd(), 'data', 'conferencepilot.db');

  if (candidate === ':memory:') {
    return candidate;
  }

  const workspaceRoot = path.resolve(process.cwd());
  const resolved = path.resolve(workspaceRoot, candidate);
  if (resolved !== workspaceRoot && !resolved.startsWith(workspaceRoot + path.sep)) {
    throw new Error('SQLite database path must reside inside the application workspace');
  }

  return resolved;
}

export function getDb(customPath?: string): Database.Database {
  if (dbInstance && !customPath) {
    return dbInstance;
  }

  const dbPath = resolveSafeDbPath(customPath);
  if (dbPath !== ':memory:') {
    const dir = path.dirname(dbPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  const db = new Database(dbPath);
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  if (dbPath !== ':memory:') {
    db.pragma('journal_mode = WAL');
    db.pragma('synchronous = NORMAL');
  }

  if (!customPath) {
    dbInstance = db;
  }
  return db;
}

export function resetDbForTests(db: Database.Database): void {
  dbInstance = db;
}

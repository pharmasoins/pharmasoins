// Native Node.js SQLite WAL adapter implementing the Cloudflare D1 `prepare/bind/first/all/run/batch`
// interface plus a local filesystem R2-compatible blob bucket for large encrypted vault payloads.
// Zero third-party dependencies — uses built-in `node:sqlite` (Node 22.5+ / 26 LTS on Oracle VPS).

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = fileURLToPath(new URL('../..', import.meta.url));
const DEFAULT_MIGRATIONS_DIR = path.join(ROOT_DIR, 'cloudflare', 'remote-vault-migrations');

function toSqlValue(value) {
  if (value === undefined) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  return value;
}

class SqliteD1Statement {
  constructor(db, sql, params = []) {
    this._db = db;
    this._sql = String(sql);
    this._params = params;
  }

  bind(...values) {
    return new SqliteD1Statement(this._db, this._sql, values.map(toSqlValue));
  }

  async first(columnName = null) {
    const stmt = this._db.prepare(this._sql);
    const row = stmt.get(...this._params);
    if (!row) return null;
    if (columnName) return Object.hasOwn(row, columnName) ? row[columnName] : null;
    return { ...row };
  }

  async all() {
    const stmt = this._db.prepare(this._sql);
    const rows = stmt.all(...this._params).map((row) => ({ ...row }));
    return { success: true, results: rows, meta: {} };
  }

  async run() {
    const stmt = this._db.prepare(this._sql);
    const info = stmt.run(...this._params);
    return {
      success: true,
      meta: {
        changes: Number(info?.changes ?? 0),
        last_row_id: Number(info?.lastInsertRowid ?? 0),
      },
    };
  }
}

export function applyRemoteVaultMigrations(db, migrationsDir = DEFAULT_MIGRATIONS_DIR) {
  if (!fs.existsSync(migrationsDir)) return 0;
  const files = fs.readdirSync(migrationsDir)
    .filter((f) => /^\d+.*\.sql$/i.test(f))
    .sort();
  let applied = 0;
  for (const file of files) {
    const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
    if (sql.trim()) {
      db.exec(sql);
      applied += 1;
    }
  }
  return applied;
}

/**
 * Opens (or creates) the sovereign SQLite WAL database on Oracle VPS and returns a D1-compatible
 * handle that works unmodified with `remote-vault-core.mjs`, `usage-metrics.mjs`, and `takeDurableRateLimit`.
 */
export function createSqliteD1Adapter(dbPath, { migrationsDir = DEFAULT_MIGRATIONS_DIR, applyMigrations = true } = {}) {
  const isMemory = dbPath === ':memory:';
  if (!isMemory) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true, mode: 0o750 });
  }
  const db = new DatabaseSync(dbPath);
  if (!isMemory) {
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('PRAGMA synchronous = NORMAL;');
    db.exec('PRAGMA temp_store = MEMORY;');
    db.exec('PRAGMA cache_size = -16000;'); // 16 MiB page cache in RAM (ample on 24 GiB VPS)
  }
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec('PRAGMA foreign_keys = ON;');
  if (applyMigrations) {
    applyRemoteVaultMigrations(db, migrationsDir);
  }

  return {
    backend: 'sqlite-wal',
    dbPath,
    raw: db,
    prepare(sql) {
      return new SqliteD1Statement(db, sql);
    },
    async batch(statements) {
      const results = [];
      db.exec('BEGIN IMMEDIATE;');
      try {
        for (const st of statements) {
          if (st instanceof SqliteD1Statement) {
            results.push(await st.run());
          }
        }
        db.exec('COMMIT;');
      } catch (err) {
        try { db.exec('ROLLBACK;'); } catch { /* ignore rollback error */ }
        throw err;
      }
      return results;
    },
    async exec(sql) {
      db.exec(String(sql));
      return { count: 1 };
    },
    /** Safe online snapshot using SQLite VACUUM INTO (atomic, consistent under WAL). */
    backupTo(destPath) {
      const cleanDest = path.resolve(String(destPath));
      fs.mkdirSync(path.dirname(cleanDest), { recursive: true, mode: 0o700 });
      if (fs.existsSync(cleanDest)) fs.unlinkSync(cleanDest);
      const escaped = cleanDest.replace(/'/g, "''");
      db.exec(`VACUUM INTO '${escaped}';`);
      try { fs.chmodSync(cleanDest, 0o600); } catch { /* Windows ignores POSIX mode */ }
      return cleanDest;
    },
    close() {
      try { db.close(); } catch { /* already closed */ }
    },
  };
}

const SAFE_BLOB_SEG_RE = /^[A-Za-z0-9._:-]{1,120}$/;

function resolveBlobPath(baseDir, key) {
  const parts = String(key ?? '').split('/').filter(Boolean);
  if (parts.length === 0 || parts.length > 6) throw new Error('blob-key-invalid');
  for (const part of parts) {
    if (part === '.' || part === '..' || !SAFE_BLOB_SEG_RE.test(part)) {
      throw new Error('blob-key-invalid');
    }
  }
  const safeParts = parts.map((p) => p.replace(/:/g, '__'));
  const resolved = path.resolve(baseDir, ...safeParts);
  const rootResolved = path.resolve(baseDir);
  if (!resolved.startsWith(rootResolved + path.sep)) {
    throw new Error('blob-key-escape');
  }
  return resolved;
}

/**
 * Local disk R2-compatible encrypted blob store for oversized vault snapshots/events (> 512 KB).
 * Keeps 100% of ciphertext on the Montreal Oracle VPS disk with 0600 permissions.
 */
export function createLocalBlobBucket(dirPath) {
  const rootDir = path.resolve(String(dirPath));
  fs.mkdirSync(rootDir, { recursive: true, mode: 0o750 });

  return {
    rootDir,
    async put(key, value) {
      const target = resolveBlobPath(rootDir, key);
      fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o750 });
      const tmp = `${target}.tmp-${process.pid}-${Date.now()}`;
      const buf = typeof value === 'string' ? Buffer.from(value, 'utf8') : Buffer.from(value);
      fs.writeFileSync(tmp, buf, { mode: 0o600 });
      fs.renameSync(tmp, target);
    },
    async get(key) {
      let target;
      try {
        target = resolveBlobPath(rootDir, key);
      } catch {
        return null;
      }
      if (!fs.existsSync(target)) return null;
      const buf = fs.readFileSync(target);
      return {
        async text() { return buf.toString('utf8'); },
        async arrayBuffer() { return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength); },
      };
    },
    async delete(key) {
      let target;
      try {
        target = resolveBlobPath(rootDir, key);
      } catch {
        return;
      }
      try { fs.unlinkSync(target); } catch { /* missing is fine */ }
    },
  };
}

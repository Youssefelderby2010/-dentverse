import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { D1DatabaseLike } from '../../shared/d1.ts';

export interface MigrationReport {
  applied: string[];
  verified: string[];
}

function sha256Hex(content: string): string {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}

export function listMigrationFiles(migrationsDir: string): string[] {
  if (!fs.existsSync(migrationsDir)) {
    return [];
  }
  return fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort((a, b) => a.localeCompare(b));
}

export async function runLocalMigrations(
  db: D1DatabaseLike,
  migrationsDir = path.resolve(process.cwd(), 'migrations'),
): Promise<MigrationReport> {
  const files = listMigrationFiles(migrationsDir);
  const applied: string[] = [];
  const verified: string[] = [];

  await db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id TEXT PRIMARY KEY,
      filename TEXT NOT NULL UNIQUE,
      checksum TEXT NOT NULL,
      applied_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  const existing = await db
    .prepare('SELECT id, filename, checksum FROM schema_migrations ORDER BY filename ASC')
    .all<{ id: string; filename: string; checksum: string }>();

  const appliedByFilename = new Map<string, { id: string; checksum: string }>();
  for (const row of existing.results) {
    appliedByFilename.set(row.filename, { id: row.id, checksum: row.checksum });
  }

  for (const filename of files) {
    const fullPath = path.join(migrationsDir, filename);
    const sql = fs.readFileSync(fullPath, 'utf8');
    if (/\bDROP\s+(TABLE|INDEX|VIEW|TRIGGER)\b/i.test(sql)) {
      throw new Error(
        `Migration safety guard blocked ${filename}: destructive DROP statements are forbidden.`,
      );
    }

    const checksum = sha256Hex(sql);
    const recorded = appliedByFilename.get(filename);

    if (recorded) {
      if (recorded.checksum !== checksum) {
        throw new Error(
          `Migration checksum mismatch for ${filename}: expected ${recorded.checksum}, got ${checksum}. Stopping immediately to prevent schema drift.`,
        );
      }
      verified.push(filename);
      continue;
    }

    await db.exec('BEGIN IMMEDIATE;');
    try {
      await db.exec(sql);
      await db
        .prepare(
          'INSERT INTO schema_migrations (id, filename, checksum) VALUES (?, ?, ?)',
        )
        .bind(crypto.randomUUID(), filename, checksum)
        .run();
      await db.exec('COMMIT;');
      applied.push(filename);
    } catch (err) {
      await db.exec('ROLLBACK;');
      throw err;
    }
  }

  return { applied, verified };
}

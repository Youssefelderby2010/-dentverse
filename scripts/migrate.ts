import 'dotenv/config';
import path from 'node:path';
import { resolveLocalDbPath } from '../src/server/db/local-env.ts';
import { LocalSqliteD1Adapter } from '../src/server/db/sqlite-d1.ts';
import { runLocalMigrations } from '../src/server/db/migrate.ts';

async function main() {
  const dbPath = resolveLocalDbPath(process.env.LOCAL_DB_PATH);
  const db = new LocalSqliteD1Adapter(dbPath);
  try {
    const report = await runLocalMigrations(db, path.resolve(process.cwd(), 'migrations'));
    console.log(
      `Local migrations complete (${dbPath}): applied=${report.applied.length}, verified=${report.verified.length}`,
    );
  } finally {
    db.close();
  }
}

main().catch((err) => {
  console.error('Migration failed:', err);
  process.exit(1);
});

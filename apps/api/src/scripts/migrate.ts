import { SQL } from 'bun';
import { drizzle } from 'drizzle-orm/bun-sql';
import { migrate } from 'drizzle-orm/bun-sql/migrator';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { fileURLToPath } from 'node:url';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
    throw new Error('DATABASE_URL is required to run database migrations');
}

// One persistent connection keeps the advisory lock held during migration transactions.
const client = new SQL(databaseUrl, {
    max: 1,
    idleTimeout: 0,
    maxLifetime: 0,
    connectionTimeout: 15,
});

try {
    console.log('[database-migrations] Waiting for deployment migration lock');
    await client`SELECT pg_advisory_lock(724234, 1)`;
    const migrationsFolder = fileURLToPath(new URL('../../drizzle/', import.meta.url));
    const migrations = readMigrationFiles({ migrationsFolder });
    const [ledger] = await client`SELECT to_regclass('drizzle.__drizzle_migrations') AS name`;
    if (ledger.name) {
        const rows = await client`SELECT hash, created_at FROM drizzle.__drizzle_migrations ORDER BY created_at, id`;
        if (!rows.length) {
            const [existing] = await client`SELECT count(*)::integer AS count FROM pg_tables WHERE schemaname = 'public'`;
            if (existing.count > 0) throw new Error('Database contains tables but its migration ledger is empty. Explicit schema/history reconciliation is required before migration.');
        }
        // Drizzle uses timestamps, not hashes, to decide what to replay. A rebuilt
        // journal must not silently replay CREATEs over a populated database.
        for (const [index, row] of rows.entries()) {
            const expected = migrations[index];
            if (!expected || Number(row.created_at) !== expected.folderMillis || row.hash !== expected.hash) {
                throw new Error('Migration ledger diverges from the checked-in journal. Stop and reconcile schema, migration hashes and timestamps from backups before retrying; no ledger rows were changed.');
            }
        }
    } else {
        const [existing] = await client`SELECT count(*)::integer AS count FROM pg_tables WHERE schemaname = 'public'`;
        if (existing.count > 0) throw new Error('Database contains tables but has no migration ledger. Explicit schema/history reconciliation is required before migration.');
    }
    await migrate(drizzle({ client }), {
        migrationsFolder,
    });
    console.log('[database-migrations] Schema is up to date');
} finally {
    // Closing the session also releases its advisory lock after failures.
    await client.close({ timeout: 5 });
}

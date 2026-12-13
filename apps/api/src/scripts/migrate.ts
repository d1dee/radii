import { SQL } from 'bun';
import { drizzle } from 'drizzle-orm/bun-sql';
import { migrate } from 'drizzle-orm/bun-sql/migrator';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createMigrationBackup } from './migrationBackup';
import { migrateWithExistingVerification } from './verifiedMigrate';
import { cloneMigrateSwap } from './migrationSwap';

if (process.argv.slice(2).includes('--help')) {
    console.log(`Usage: bun run db:migrate [--clone-swap [--auto-terminate] | --verify-existing]

Normal mode requires an exact recorded history prefix and applies pending migrations.
--clone-swap automatically clones the current database and creates an empty
verification database, migrates and verifies the clone, then atomically swaps names.
The original database is retained under a recovery name. On pre-cutover failure its
original name and connection availability are restored. Requires database ownership
and CREATEDB permissions and a direct PostgreSQL connection. Stop database clients
first, or add --auto-terminate to disconnect them automatically.
Cluster identification also requires EXECUTE on pg_catalog.pg_control_system().
Backup and recovery files use the existing Docker or local backup storage automatically.
No manually created reference database is needed for --clone-swap. Interrupted
swaps are recovered from a durable local manifest on the next --clone-swap run.
--auto-terminate disconnects client sessions on the databases involved in clone-swap.
Open transactions in those sessions are rolled back. The migration role must have
permission to terminate those sessions. Prepared transactions are never resolved
automatically. Without this flag, active sessions block the operation.

Recovery mode verifies existing objects against the original migration chain using
MIGRATION_VERIFY_DATABASE_URL, which must name a separate EMPTY database. Reference
changes are rolled back. Stop all application, worker and RADIUS database writers.
A verified backup is required before target changes. Existing definitions, required
rows, constraints and financial consistency must pass before history is recorded.
Conflicts roll back the target transaction; business records are never auto-repaired.`);
    process.exit(0);
}
const verifyExisting = process.argv.slice(2).includes('--verify-existing');
const cloneSwap = process.argv.slice(2).includes('--clone-swap');
const autoTerminate = process.argv.slice(2).includes('--auto-terminate');
if (process.argv.slice(2).some((argument) => !['--verify-existing', '--clone-swap', '--auto-terminate'].includes(argument)) || (verifyExisting && cloneSwap) || (autoTerminate && !cloneSwap))
    throw new Error('Usage: db:migrate [--clone-swap [--auto-terminate] | --verify-existing]');
const verificationUrl = process.env.MIGRATION_VERIFY_DATABASE_URL;
if (verifyExisting && !verificationUrl)
    throw new Error('--verify-existing requires MIGRATION_VERIFY_DATABASE_URL pointing to a separate empty database. Stop all database writers before running recovery.');

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
    throw new Error('DATABASE_URL is required to run database migrations');
}
if (cloneSwap) {
    await cloneMigrateSwap(databaseUrl, { autoTerminate });
    process.exit(0);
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
    const migrationsFolder = fileURLToPath(
        new URL('../../drizzle/', import.meta.url),
    );
    const journal = JSON.parse(
        readFileSync(`${migrationsFolder}/meta/_journal.json`, 'utf8'),
    ) as {
        entries: { idx: number; when: number; tag: string }[];
    };
    const migrations = readMigrationFiles({ migrationsFolder });
    if (
        migrations.length === 0 ||
        journal.entries.some(
            (entry, index) =>
                entry.idx !== index ||
                !Number.isSafeInteger(entry.when) ||
                entry.when <= 0 ||
                (index > 0 && entry.when <= journal.entries[index - 1].when),
        )
    ) {
        throw new Error(
            'Invalid migration journal: expected nonempty, sequential entries with strictly increasing timestamps. No migrations were applied.',
        );
    }

    // Inspect a consistent snapshot without creating or repairing any ledger objects.
    const { issues, appliedCount } = await client.begin(
        'ISOLATION LEVEL REPEATABLE READ READ ONLY',
        async (tx) => {
            const problems: string[] = [];
            const ledgers = await tx<{ schemaname: string }[]>`
            SELECT schemaname FROM pg_catalog.pg_tables
            WHERE tablename = '__drizzle_migrations' ORDER BY schemaname
        `;
            for (const ledger of ledgers) {
                if (ledger.schemaname !== 'drizzle') {
                    problems.push(
                        `Migration ledger found in unexpected schema ${JSON.stringify(ledger.schemaname)}; this runner uses drizzle.__drizzle_migrations. Verify the previous deployment's migration configuration.`,
                    );
                }
            }
            const hasLedger = ledgers.some(
                (ledger) => ledger.schemaname === 'drizzle',
            );
            const rows = hasLedger
                ? await tx<
                      { id: number; created_at: string | null; hash: string }[]
                  >`
            SELECT id, created_at::text AS created_at, hash
            FROM drizzle.__drizzle_migrations AS ledger ORDER BY ledger.created_at, ledger.id
        `
                : [];
            if (rows.length === 0) {
                const tables = await tx<{ tablename: string }[]>`
                SELECT tablename FROM pg_catalog.pg_tables
                WHERE schemaname = 'public' ORDER BY tablename
            `;
                if (tables.length > 0 && !verifyExisting) {
                    problems.push(
                        `${hasLedger ? 'Empty' : 'Missing'} drizzle.__drizzle_migrations ledger, but public tables already exist: ${tables.map((table) => JSON.stringify(table.tablename)).join(', ')}. The initial CREATE TABLE migration cannot safely be replayed; verify the existing schema and recover its migration history or establish a verified baseline.`,
                    );
                }
            }
            for (const [index, row] of rows.entries()) {
                const expected = migrations[index];
                const actual = `ledger row id=${row.id}, timestamp=${JSON.stringify(row.created_at)}, sha256=${JSON.stringify(row.hash)}`;
                if (
                    expected &&
                    row.created_at === String(expected.folderMillis) &&
                    row.hash === expected.hash
                ) {
                    continue;
                }
                const matches = migrations.flatMap(
                    (migration, migrationIndex) => {
                        const sameTimestamp =
                            row.created_at === String(migration.folderMillis);
                        const sameHash = row.hash === migration.hash;
                        return sameTimestamp || sameHash
                            ? [
                                  `${journal.entries[migrationIndex].tag} (${sameTimestamp && sameHash ? 'timestamp and hash match, but sequence differs' : sameHash ? 'SQL hash matches, timestamp differs' : 'timestamp matches, SQL hash differs'})`,
                              ]
                            : [];
                    },
                );
                if (!expected) {
                    problems.push(
                        `Unexpected applied migration: ${actual}; the checked-in journal contains only ${migrations.length} entries. The database has extra history absent from this deployment.`,
                    );
                } else {
                    const differences = [
                        ...(row.created_at !== String(expected.folderMillis)
                            ? ['timestamp mismatch']
                            : []),
                        ...(row.hash !== expected.hash
                            ? ['SQL hash mismatch']
                            : []),
                    ];
                    problems.push(
                        `${differences.join(' and ')} at journal position ${index}: ${actual}; expected ${journal.entries[index].tag}, timestamp=${expected.folderMillis}, sha256=${expected.hash}.`,
                    );
                }
                problems.push(
                    matches.length > 0
                        ? `Known journal matches for row id=${row.id}: ${matches.join('; ')}.`
                        : `No checked-in migration matches the timestamp or SQL hash of row id=${row.id}; recover the migration files from the deployment that wrote this row.`,
                );
            }
            console.log(
                `[database-migrations] Preflight: ${rows.length} applied ledger rows; ${migrations.length} checked-in migrations`,
            );
            return { issues: problems, appliedCount: rows.length };
        },
    );
    if (issues.length > 0) {
        throw new Error(
            [
                'Migration preflight failed:',
                ...issues.map((issue) => `- ${issue}`),
                'No migrations were applied and no ledger rows were changed.',
                'Back up the database and compare its schema and ledger with the last working deployment before retrying. Do not clear the ledger or replace its hashes/timestamps to silence this check.',
                'These findings concern recorded history and existing tables; they do not establish whether the full database schema matches the application.',
            ].join('\n'),
        );
    }
    const pending = journal.entries.slice(appliedCount);
    if (pending.length > 0 || verifyExisting) {
        await createMigrationBackup(
            databaseUrl,
            pending.length ? pending.map((entry) => entry.tag) : ['verify-existing-schema-and-rows'],
        );
        console.log(
            '[database-migrations] Verified backup complete; applying pending migrations. The backup is retained even if migration fails.',
        );
        if (verifyExisting) {
            await migrateWithExistingVerification(client, databaseUrl, verificationUrl!, migrations, appliedCount);
        } else {
            await migrate(drizzle({ client }), { migrationsFolder });
        }
    } else {
        console.log(
            '[database-migrations] No pending migrations; backup not needed',
        );
    }
    console.log('[database-migrations] Schema is up to date');
} finally {
    // Closing the session also releases its advisory lock after failures.
    await client.close({ timeout: 5 });
}

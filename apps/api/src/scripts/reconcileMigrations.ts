import { SQL } from 'bun';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createMigrationBackup } from './migrationBackup';
import {
    compareMigrationSchemas,
    intendedPhoneConstraint,
    legacyPhoneConstraint,
    planMigrationReconciliation,
    readMigrationSchema,
} from './migrationSchema';

const databaseUrl = process.env.DATABASE_URL;
const referenceUrl = process.env.MIGRATION_REFERENCE_DATABASE_URL;
if (!databaseUrl || !referenceUrl)
    throw new Error(
        'DATABASE_URL and MIGRATION_REFERENCE_DATABASE_URL are required. The reference must be a separate, clean database migrated from this exact revision.',
    );
const apply = process.argv.includes('--apply');
const approvedHash = process.argv
    .find((argument) => argument.startsWith('--expected-history='))
    ?.slice('--expected-history='.length);
const approvedSchema = process.argv.find((argument) => argument.startsWith('--expected-schema='))?.slice('--expected-schema='.length);
const digest = (value: unknown) =>
    createHash('sha256').update(JSON.stringify(value)).digest('hex');
const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;
const client = new SQL(databaseUrl, {
    max: 1,
    idleTimeout: 0,
    maxLifetime: 0,
    connectionTimeout: 15,
});
const reference = new SQL(referenceUrl, {
    max: 1,
    idleTimeout: 0,
    maxLifetime: 0,
    connectionTimeout: 15,
});
const migrations = readMigrationFiles({
    migrationsFolder: fileURLToPath(new URL('../../drizzle/', import.meta.url)),
});
try {
    await client`SELECT pg_advisory_lock(724234, 1)`;
    const [sourceIdentity] =
        await client`SELECT current_database() AS name, inet_server_addr()::text AS host, inet_server_port() AS port`;
    const [referenceIdentity] =
        await reference`SELECT current_database() AS name, inet_server_addr()::text AS host, inet_server_port() AS port`;
    if (sourceIdentity.name === referenceIdentity.name)
        throw new Error(
            'Target and reference must use different database names; reconciliation refused.',
        );
    const expected = await reference.begin(
        'ISOLATION LEVEL REPEATABLE READ READ ONLY',
        async (tx) => {
            const rows = await tx<
                { hash: string; timestamp: string | null }[]
            >`SELECT hash, created_at::text AS timestamp FROM drizzle.__drizzle_migrations ORDER BY created_at, id`;
            if (
                rows.length !== migrations.length ||
                rows.some(
                    (row, index) =>
                        row.hash !== migrations[index].hash ||
                        row.timestamp !==
                            String(migrations[index].folderMillis),
                )
            ) {
                throw new Error(
                    'Reference database history does not match this checked-in migration chain.',
                );
            }
            return readMigrationSchema(tx);
        },
    );
    const inspection = await client.begin(
        'ISOLATION LEVEL REPEATABLE READ READ ONLY',
        async (tx) => {
            const history =
                await tx`SELECT id, hash, created_at::text AS timestamp FROM drizzle.__drizzle_migrations ORDER BY created_at, id`;
            const schema = await readMigrationSchema(tx);
            return { history: Array.from(history), schema };
        },
    );
    const historyHash = digest(inspection.history);
    const schemaHash = digest(inspection.schema);
    const result = planMigrationReconciliation(inspection.schema, expected);
    console.log(
        `[migration-reconciliation] ${JSON.stringify({ mode: apply ? 'apply' : 'dry-run', historySha256: historyHash, schemaSha256: schemaHash, appliedRows: inspection.history.length, baselineMigrations: migrations.length, ...result }, null, 2)}`,
    );
    if (result.issues.length > 0)
        throw new Error(
            'Schema is not compatible with the reference. No ledger or application schema changes were made. Resolve the listed differences with reviewed migrations on a restored copy first.',
        );
    if (result.repairPhoneConstraint) {
        const [invalid] =
            await client`SELECT count(*)::text AS count FROM public.pppoe_service_account WHERE normalized_phone !~ ${'^[+][1-9][0-9]{7,14}$'}`;
        if (invalid.count !== '0')
            throw new Error(
                `Cannot repair the phone constraint: ${invalid.count} existing rows violate the intended pattern. No changes made; correct these records through a reviewed data repair first.`,
            );
    }
    if (!apply) {
        console.log(
            `[migration-reconciliation] Required schema checks passed. Review retainedForeignKeys: retained tables may still restrict deletes or impose additional behavior. Stop all application/RADIUS writers, then explicitly adopt the baseline with --apply --expected-history=${historyHash} --expected-schema=${schemaHash}${result.extraTables.length || result.extraColumns.length ? ' --preserve-extra-objects' : ''}. Extra objects and their constraints will be retained, not certified as equivalent to this branch.`,
        );
    } else {
        if (approvedHash !== historyHash || approvedSchema !== schemaHash)
            throw new Error(
                'Apply requires the exact --expected-history and --expected-schema hashes reported by a dry run; no changes made.',
            );
        if ((result.extraTables.length || result.extraColumns.length) && !process.argv.includes('--preserve-extra-objects')) {
            throw new Error('Review the retained objects and inbound foreign keys, then explicitly acknowledge --preserve-extra-objects. Their existing restrictions will remain; no changes made.');
        }
        const backup = await createMigrationBackup(databaseUrl, [
            'explicit schema-verified migration baseline adoption',
        ]);
        const archive = `__drizzle_migrations_archive_${randomUUID().replaceAll('-', '')}`;
        await client.begin(async (tx) => {
            await tx`SET LOCAL lock_timeout = '15s'`;
            await tx`LOCK TABLE drizzle.__drizzle_migrations IN ACCESS EXCLUSIVE MODE`;
            await tx.unsafe(
                `LOCK TABLE ${expected.tables.map((table) => `public.${quote(table.table)}`).join(', ')} IN SHARE MODE`,
            );
            const history =
                await tx`SELECT id, hash, created_at::text AS timestamp FROM drizzle.__drizzle_migrations ORDER BY created_at, id`;
            if (digest(Array.from(history)) !== historyHash)
                throw new Error(
                    'Migration history changed during backup; reconciliation rolled back.',
                );
            const verified = await readMigrationSchema(tx);
            const changes = planMigrationReconciliation(verified, expected);
            if (
                changes.issues.length > 0 ||
                digest(verified) !== digest(inspection.schema)
            )
                throw new Error(
                    'Database schema changed during backup; reconciliation rolled back.',
                );
            if (changes.repairPhoneConstraint) {
                const constraints = await tx<{ name: string }[]>`
                    SELECT conname AS name FROM pg_catalog.pg_constraint
                    WHERE conrelid = 'public.pppoe_service_account'::regclass
                        AND pg_catalog.pg_get_constraintdef(oid) = ${legacyPhoneConstraint}
                `;
                if (constraints.length !== 1)
                    throw new Error(
                        'Expected exactly one legacy phone constraint; reconciliation rolled back.',
                    );
                await tx.unsafe(
                    `ALTER TABLE public.pppoe_service_account DROP CONSTRAINT ${quote(constraints[0].name)}, ADD CONSTRAINT ${quote(constraints[0].name)} ${intendedPhoneConstraint}`,
                );
            }
            const adopted = await readMigrationSchema(tx);
            if (compareMigrationSchemas(adopted, expected).issues.length > 0)
                throw new Error(
                    'Schema verification after repair failed; reconciliation rolled back.',
                );
            await tx.unsafe(
                `ALTER TABLE drizzle.__drizzle_migrations RENAME TO ${quote(archive)}`,
            );
            await tx`CREATE TABLE drizzle.__drizzle_migrations (id integer GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, hash text NOT NULL, created_at bigint)`;
            for (const migration of migrations) {
                await tx`INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES (${migration.hash}, ${migration.folderMillis})`;
            }
            await tx`CREATE TABLE IF NOT EXISTS drizzle.__drizzle_baseline_audit (
                id text PRIMARY KEY, adopted_at timestamptz NOT NULL DEFAULT now(), archive_table text NOT NULL,
                old_history jsonb NOT NULL, adopted_history jsonb NOT NULL, schema_sha256 text NOT NULL, source_schema_sha256 text NOT NULL, backup jsonb NOT NULL, repairs jsonb NOT NULL
            )`;
            await tx`INSERT INTO drizzle.__drizzle_baseline_audit (id, archive_table, old_history, adopted_history, schema_sha256, source_schema_sha256, backup, repairs)
                VALUES (${randomUUID()}, ${`drizzle.${archive}`}, ${inspection.history}::jsonb,
                    ${migrations.map((migration) => ({ hash: migration.hash, timestamp: String(migration.folderMillis) }))}::jsonb,
                    ${digest(adopted)}, ${schemaHash}, ${backup}::jsonb, ${{ repairPhoneConstraint: changes.repairPhoneConstraint, preservedExtraObjects: process.argv.includes('--preserve-extra-objects') }}::jsonb)`;
        });
        console.log(
            `[migration-reconciliation] Baseline adopted. Original ledger preserved unchanged as drizzle.${archive}; audit stored in drizzle.__drizzle_baseline_audit; backup=${JSON.stringify(backup.path)}; phoneConstraintRepaired=${result.repairPhoneConstraint}. No application records were modified. Run db:migrate to verify normal startup.`,
        );
    }
} finally {
    await client.close({ timeout: 5 });
    await reference.close({ timeout: 5 });
}

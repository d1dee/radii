import { SQL } from 'bun';
import type { MigrationMeta } from 'drizzle-orm/migrator';
import { compareMigrationSchemas, readMigrationSchema } from './migrationSchema';
import { verifyMigrationRows } from './migrationRows';

const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;

async function readNotNullConstraints(db: SQL) {
    return db<{
        table: string; name: string; definition: string; validated: boolean;
        noInherit: boolean; deferrable: boolean; deferred: boolean; local: boolean; inherited: number;
    }[]>`
        SELECT c.relname AS "table", k.conname AS name,
            pg_catalog.pg_get_constraintdef(k.oid) AS definition, k.convalidated AS validated,
            k.connoinherit AS "noInherit", k.condeferrable AS deferrable, k.condeferred AS deferred,
            k.conislocal AS local, k.coninhcount AS inherited
        FROM pg_catalog.pg_constraint k JOIN pg_catalog.pg_class c ON c.oid = k.conrelid
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND k.contype = 'n'
        ORDER BY c.relname, k.conname
    `;
}

// Migration chunks can contain several statements, but function/DO bodies must
// remain intact so a duplicate object does not skip later, unrelated statements.
export function splitMigrationStatements(sql: string) {
    const statements: string[] = [];
    let statement = '';
    let delimiter = '';
    let escaped = false;
    let blockDepth = 0;
    for (let index = 0; index < sql.length; index++) {
        const char = sql[index];
        if (blockDepth) {
            if (sql.startsWith('/*', index)) { blockDepth++; index++; }
            else if (sql.startsWith('*/', index)) { blockDepth--; index++; }
            continue;
        }
        if (delimiter) {
            if (escaped && char === '\\') {
                statement += sql.slice(index, index + 2);
                index++;
                continue;
            }
            if (sql.startsWith(delimiter, index)) {
                statement += delimiter;
                index += delimiter.length - 1;
                if ((delimiter === "'" || delimiter === '"') && sql[index + 1] === delimiter) {
                    statement += delimiter;
                    index++;
                } else {
                    delimiter = '';
                    escaped = false;
                }
            } else statement += char;
            continue;
        }
        if (sql.startsWith('--', index)) {
            const end = sql.indexOf('\n', index);
            index = end < 0 ? sql.length : end;
            statement += '\n';
        } else if (sql.startsWith('/*', index)) {
            blockDepth = 1;
            index++;
            statement += ' ';
        } else if (char === "'" || char === '"') {
            escaped = char === "'" && /(?:^|[^\w$])E$/i.test(statement);
            delimiter = char;
            statement += char;
        } else if (char === '$' && /^\$(?:[A-Za-z_][A-Za-z_0-9]*)?\$/.test(sql.slice(index))) {
            delimiter = sql.slice(index).match(/^\$(?:[A-Za-z_][A-Za-z_0-9]*)?\$/)![0];
            statement += delimiter;
            index += delimiter.length - 1;
        } else if (char === ';') {
            if (statement.trim()) statements.push(statement.trim());
            statement = '';
        } else statement += char;
    }
    if (delimiter || blockDepth) throw new Error('Unterminated SQL string or comment in migration');
    if (statement.trim()) statements.push(statement.trim());
    return statements;
}

const withdrawalTriggerSetup = `DO $$ DECLARE name text; BEGIN
 FOREACH name IN ARRAY ARRAY['withdrawal_destination','withdrawal','withdrawal_attempt','withdrawal_schedule','withdrawal_occurrence','withdrawal_archive'] LOOP
  EXECUTE format('CREATE TRIGGER immutable_rows BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION withdrawal_reject_mutation()',name);
  EXECUTE format('CREATE TRIGGER immutable_truncate BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION withdrawal_reject_mutation()',name);
 END LOOP;
END $$`;

export function canVerifyDuplicate(statement: string, error: unknown) {
    const code = (error as { errno?: string; code?: string })?.errno ?? (error as { code?: string })?.code;
    if (['42P07', '42710', '42701', '42723'].includes(code || '')) {
        return /^(?:CREATE\s+(?:(?:UNIQUE|CONSTRAINT)\s+)?(?:TABLE|INDEX|FUNCTION|TRIGGER|TYPE|SEQUENCE)\b|ALTER\s+TABLE\b)/i.test(statement) ||
            statement === withdrawalTriggerSetup;
    }
    // The cutover seed has an intentionally dynamic timestamp. Preserve the
    // original marker; its singleton row is verified rather than recreated.
    return code === '23505' && /^INSERT INTO withdrawal_ledger_cutover \(id\) VALUES \(1\)$/i.test(statement);
}

export async function migrateWithExistingVerification(
    client: SQL,
    databaseUrl: string,
    referenceUrl: string,
    migrations: MigrationMeta[],
    appliedCount: number,
) {
    const reference = new SQL(referenceUrl, {
        max: 1, idleTimeout: 0, maxLifetime: 0, connectionTimeout: 15,
    });
    const rollbackReference = new Error('Discard migration reference transaction');
    try {
        const [targetIdentity] = await client`SELECT current_database() AS name`;
        const [referenceIdentity] = await reference`SELECT current_database() AS name`;
        if (targetIdentity.name === referenceIdentity.name || databaseUrl === referenceUrl)
            throw new Error('Verification requires a separate empty database with a different name.');
        await reference.begin(async (expectedDb) => {
            await expectedDb`SELECT pg_advisory_xact_lock(724234, 1)`;
            await expectedDb`SET LOCAL search_path = public, pg_catalog`;
            await expectedDb`SET LOCAL standard_conforming_strings = on`;
            const [objects] = await expectedDb`
                SELECT count(*)::text AS count FROM pg_catalog.pg_class c
                JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
                WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
                    AND n.nspname NOT LIKE 'pg_toast%' AND n.nspname NOT LIKE 'pg_temp%'
            `;
            const before = await readMigrationSchema(expectedDb);
            if (objects.count !== '0' || before.functions.length || before.enums.length)
                throw new Error('MIGRATION_VERIFY_DATABASE_URL must point to an empty database, not an existing application or reconciliation reference database.');
            for (const migration of migrations)
                for (const chunk of migration.sql) await expectedDb.unsafe(chunk);
            const expected = await readMigrationSchema(expectedDb);
            const expectedNotNull = await readNotNullConstraints(expectedDb);
            await client.begin(async (tx) => {
                await tx`SET LOCAL lock_timeout = '15s'`;
                await tx`SET LOCAL search_path = public, pg_catalog`;
                await tx`SET LOCAL standard_conforming_strings = on`;
                await tx`SET LOCAL row_security = off`;
                const actual = await readMigrationSchema(tx);
                // Block writes and DDL on retained tables while checking both
                // definitions and rows. Operators must also stop other writers.
                if (actual.tables.length)
                    await tx.unsafe(`LOCK TABLE ${actual.tables.map((table) => `public.${quote(table.table)}`).join(', ')} IN ACCESS EXCLUSIVE MODE`);
                await tx`CREATE SCHEMA IF NOT EXISTS drizzle`;
                await tx`CREATE TABLE IF NOT EXISTS drizzle.__drizzle_migrations (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at bigint)`;
                await tx`LOCK TABLE drizzle.__drizzle_migrations IN ACCESS EXCLUSIVE MODE`;
                const history = await tx<{ hash: string; timestamp: string }[]>`
                    SELECT hash, created_at::text AS timestamp FROM drizzle.__drizzle_migrations ORDER BY created_at, id
                `;
                if (history.length !== appliedCount || history.some((row, index) =>
                    row.hash !== migrations[index].hash || row.timestamp !== String(migrations[index].folderMillis)))
                    throw new Error('Migration history changed since preflight; verification rolled back.');
                const hasCutover = actual.tables.some((table) => table.table === 'withdrawal_ledger_cutover');
                if (!hasCutover && actual.tables.some((table) =>
                    ['withdrawal_journals', 'withdrawal_ledger_lines', 'withdrawal_collection_sources'].includes(table.table)))
                    throw new Error('Existing withdrawal ledger objects have no cutover table. Refusing to invent a new financial cutover.');
                if (hasCutover) {
                    const [marker] = await tx`
                        SELECT count(*) = 1 AND count(*) FILTER (WHERE id = 1 AND isfinite(created_at) AND created_at <= clock_timestamp()) = 1 AS valid
                        FROM public.withdrawal_ledger_cutover
                    `;
                    if (!marker.valid)
                        throw new Error('Existing withdrawal cutover must contain its original singleton marker. Refusing to invent a new financial cutover.');
                }
                // PostgreSQL 18 exposes named NOT NULL constraints. A historical
                // agent->affiliate column rename can leave the old name behind,
                // while the released recovery SQL looks up its canonical name.
                // Rename only a definition-identical constraint, never recreate it.
                for (const constraint of await readNotNullConstraints(tx)) {
                    if (!constraint.name.includes('agent')) continue;
                    const canonicalName = constraint.name.replaceAll('agent', 'affiliate');
                    const canonical = expectedNotNull.find(row => row.table === constraint.table && row.name === canonicalName);
                    if (!canonical) continue;
                    if (!constraint.validated || JSON.stringify({ ...constraint, name: canonicalName }) !== JSON.stringify(canonical))
                        throw new Error(`Legacy affiliate NOT NULL constraint ${constraint.table}.${constraint.name} differs from the original migration definition; refusing to rename it.`);
                    await tx.unsafe(`ALTER TABLE public.${quote(constraint.table)} RENAME CONSTRAINT ${quote(constraint.name)} TO ${quote(canonicalName)}`);
                }
                let duplicates = 0;
                for (const migration of migrations.slice(appliedCount)) {
                    for (const chunk of migration.sql) {
                        for (const statement of splitMigrationStatements(chunk)) {
                            try {
                                await tx.savepoint(async (sp) => { await sp.unsafe(statement); });
                            } catch (error) {
                                if (!canVerifyDuplicate(statement, error)) throw error;
                                duplicates++;
                            }
                        }
                    }
                }
                const verified = await readMigrationSchema(tx);
                const unsupported = await tx<{ name: string }[]>`
                    SELECT 'relation public.' || c.relname AS name
                    FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
                    WHERE n.nspname = 'public' AND c.relkind NOT IN ('r', 'p', 'i', 'I', 'S')
                    UNION ALL
                    SELECT 'rewrite rule public.' || c.relname || '.' || r.rulename
                    FROM pg_catalog.pg_rewrite r JOIN pg_catalog.pg_class c ON c.oid = r.ev_class
                    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public'
                    UNION ALL
                    SELECT 'type public.' || t.typname
                    FROM pg_catalog.pg_type t JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace
                    LEFT JOIN pg_catalog.pg_class c ON c.oid = t.typrelid
                    WHERE n.nspname = 'public' AND (t.typtype = 'd' OR (t.typtype = 'c' AND c.relkind = 'c'))
                    UNION ALL
                    SELECT 'standalone sequence public.' || c.relname
                    FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
                    WHERE n.nspname = 'public' AND c.relkind = 'S' AND NOT EXISTS (
                        SELECT 1 FROM pg_catalog.pg_depend d WHERE d.classid = 'pg_class'::regclass
                            AND d.objid = c.oid AND d.deptype IN ('a', 'i'))
                `;
                const comparison = compareMigrationSchemas(verified, expected);
                // Recovery is stricter than baseline adoption: no uncertified
                // extra objects may hide surviving behavior from another branch.
                const differences = [...comparison.issues,
                    ...unsupported.map((object) => `Unsupported existing object: ${object.name}`),
                    ...comparison.extraTables.map((table) => `Unexpected table: ${table}`),
                    ...comparison.extraColumns.map((column) => `Unexpected column: ${column}`)];
                for (const index of verified.indexes)
                    if (!expected.indexes.some((candidate) => JSON.stringify(candidate) === JSON.stringify(index)))
                        differences.push(`Unexpected index: ${index.table}.${index.name}`);
                if (differences.length)
                    throw new Error(`Existing-object verification failed; all attempted migrations rolled back:\n${differences.join('\n')}`);
                await verifyMigrationRows(tx);
                await tx`SET CONSTRAINTS ALL IMMEDIATE`;
                for (const migration of migrations.slice(appliedCount))
                    await tx`INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES (${migration.hash}, ${migration.folderMillis})`;
                console.log(`[database-migrations] Verified ${duplicates} existing statements against the original migration schema and checked existing rows; recording ${migrations.length - appliedCount} migrations. No existing history hashes were changed.`);
            });
            // The reference is disposable and remains empty even on success.
            throw rollbackReference;
        });
    } catch (error) {
        if (error !== rollbackReference) throw error;
    } finally {
        await reference.close({ timeout: 5 });
    }
}

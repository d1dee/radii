import type { SQL } from 'bun';

export async function readMigrationSchema(db: SQL) {
    const tables = await db<
        { table: string; rls: boolean; forceRls: boolean; kind: string; partition: boolean; partitionKey: string | null }[]
    >`
        SELECT c.relname AS "table", c.relrowsecurity AS rls, c.relforcerowsecurity AS "forceRls",
            c.relkind::text AS kind, c.relispartition AS partition, pg_catalog.pg_get_partkeydef(c.oid) AS "partitionKey"
        FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') ORDER BY c.relname
    `;
    const columns = await db<
        {
            table: string;
            column: string;
            type: string;
            notNull: boolean;
            default: string | null;
            identity: string;
            generated: string;
            collation: string | null;
        }[]
    >`
        SELECT c.relname AS "table", a.attname AS "column", pg_catalog.format_type(a.atttypid, a.atttypmod) AS type,
            a.attnotnull AS "notNull", pg_catalog.pg_get_expr(d.adbin, d.adrelid) AS "default",
            a.attidentity AS identity, a.attgenerated AS generated,
            CASE WHEN a.attcollation <> t.typcollation THEN a.attcollation::regcollation::text END AS collation
        FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        JOIN pg_catalog.pg_type t ON t.oid = a.atttypid
        LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
        WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND a.attnum > 0 AND NOT a.attisdropped
        ORDER BY c.relname, a.attname
    `;
    const constraints = await db<
        { table: string; name: string; definition: string; validated: boolean; referencedTable: string | null }[]
    >`
        SELECT c.relname AS "table", k.conname AS name, pg_catalog.pg_get_constraintdef(k.oid) AS definition, k.convalidated AS validated,
            CASE WHEN k.contype = 'f' THEN rn.nspname || '.' || r.relname END AS "referencedTable"
        FROM pg_catalog.pg_constraint k JOIN pg_catalog.pg_class c ON c.oid = k.conrelid
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        LEFT JOIN pg_catalog.pg_class r ON r.oid = k.confrelid
        LEFT JOIN pg_catalog.pg_namespace rn ON rn.oid = r.relnamespace
        WHERE n.nspname = 'public' AND k.contype <> 'n'
        ORDER BY c.relname, definition
    `;
    const indexes = await db<
        { table: string; name: string; definition: string; unique: boolean; valid: boolean }[]
    >`
        SELECT c.relname AS "table", idx.relname AS name, substring(pg_catalog.pg_get_indexdef(i.indexrelid) FROM ' USING .*$') AS definition,
            i.indisunique AS "unique", i.indisvalid AS valid
        FROM pg_catalog.pg_index i JOIN pg_catalog.pg_class c ON c.oid = i.indrelid
        JOIN pg_catalog.pg_class idx ON idx.oid = i.indexrelid
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint k WHERE k.conindid = i.indexrelid)
        ORDER BY c.relname, definition
    `;
    const triggers = await db<{ table: string; definition: string; enabled: string }[]>`
        SELECT c.relname AS "table", CASE WHEN t.tgisinternal THEN
            jsonb_build_object('constraint', k.conname, 'function', t.tgfoid::regprocedure::text,
                'type', t.tgtype, 'deferrable', t.tgdeferrable, 'initiallyDeferred', t.tginitdeferred,
                'referencedTable', t.tgconstrrelid::regclass::text, 'columns', t.tgattr::text,
                'arguments', encode(t.tgargs, 'hex'))::text
            ELSE pg_catalog.pg_get_triggerdef(t.oid) END AS definition,
            t.tgenabled::text AS enabled
        FROM pg_catalog.pg_trigger t JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        LEFT JOIN pg_catalog.pg_constraint k ON k.oid = t.tgconstraint
        WHERE n.nspname = 'public' ORDER BY c.relname, definition
    `;
    const sequences = await db<{ table: string; column: string; name: string; type: string; start: string; increment: string; minimum: string; maximum: string; cache: string; cycle: boolean }[]>`
        SELECT t.relname AS "table", a.attname AS "column", s.relname AS name, p.seqtypid::regtype::text AS type,
            p.seqstart::text AS start, p.seqincrement::text AS increment, p.seqmin::text AS minimum,
            p.seqmax::text AS maximum, p.seqcache::text AS cache, p.seqcycle AS cycle
        FROM pg_catalog.pg_sequence p JOIN pg_catalog.pg_class s ON s.oid = p.seqrelid
        JOIN pg_catalog.pg_depend d ON d.classid = 'pg_class'::regclass AND d.objid = s.oid AND d.deptype IN ('a', 'i')
        JOIN pg_catalog.pg_class t ON t.oid = d.refobjid
        JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace
        JOIN pg_catalog.pg_attribute a ON a.attrelid = t.oid AND a.attnum = d.refobjsubid
        WHERE n.nspname = 'public' ORDER BY t.relname, a.attname, s.relname
    `;
    const functions = await db<{ table: string; name: string; definition: string }[]>`
        SELECT '' AS "table", p.oid::regprocedure::text AS name,
            pg_catalog.pg_get_functiondef(p.oid) AS definition
        FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.prokind IN ('f', 'p')
            AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_depend d
                WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
        ORDER BY name
    `;
    const policies = await db<{ table: string; name: string; command: string; permissive: boolean; roles: string[]; using: string | null; check: string | null }[]>`
        SELECT c.relname AS "table", p.polname AS name, p.polcmd::text AS command,
            p.polpermissive AS permissive,
            ARRAY(SELECT CASE WHEN role = 0 THEN 'public' ELSE pg_catalog.pg_get_userbyid(role) END
                FROM unnest(p.polroles) role ORDER BY 1) AS roles,
            pg_catalog.pg_get_expr(p.polqual, p.polrelid) AS using,
            pg_catalog.pg_get_expr(p.polwithcheck, p.polrelid) AS check
        FROM pg_catalog.pg_policy p JOIN pg_catalog.pg_class c ON c.oid = p.polrelid
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' ORDER BY c.relname, p.polname
    `;
    const enums = await db<{ table: string; name: string; labels: string[] }[]>`
        SELECT '' AS "table", t.typname AS name,
            array_agg(e.enumlabel ORDER BY e.enumsortorder) AS labels
        FROM pg_catalog.pg_type t JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace
        JOIN pg_catalog.pg_enum e ON e.enumtypid = t.oid
        WHERE n.nspname = 'public' GROUP BY t.typname ORDER BY t.typname
    `;
    return { tables, columns, constraints, indexes, triggers, sequences, functions, policies, enums };
}

export function compareMigrationSchemas(
    actual: Awaited<ReturnType<typeof readMigrationSchema>>,
    expected: Awaited<ReturnType<typeof readMigrationSchema>>,
) {
    const issues: string[] = [];
    const expectedTables = new Set(expected.tables.map((table) => table.table));
    const extraTables = actual.tables
        .filter((table) => !expectedTables.has(table.table))
        .map((table) => table.table);
    const extraColumns: string[] = [];
    for (const group of [
        'tables',
        'columns',
        'constraints',
        'indexes',
        'triggers',
        'sequences',
        'functions',
        'policies',
        'enums',
    ] as const) {
        const actualRows = actual[group].filter((row) =>
            row.table === '' || expectedTables.has(row.table),
        );
        const expectedRows = expected[group];
        for (const row of expectedRows) {
            if (
                !actualRows.some(
                    (candidate) =>
                        JSON.stringify(candidate) === JSON.stringify(row),
                )
            ) {
                issues.push(
                    `Missing or different ${group}: ${JSON.stringify(row)}`,
                );
            }
        }
        for (const row of actualRows) {
            if (
                expectedRows.some(
                    (candidate) =>
                        JSON.stringify(candidate) === JSON.stringify(row),
                )
            )
                continue;
            if (group === 'columns') {
                const column = row as (typeof actual.columns)[number];
                if (
                    !expected.columns.some(
                        (candidate) =>
                            candidate.table === column.table &&
                            candidate.column === column.column,
                    ) &&
                    (!column.notNull ||
                        column.default !== null ||
                        column.identity !== '' ||
                        column.generated !== '')
                ) {
                    extraColumns.push(`${column.table}.${column.column}`);
                    continue;
                }
            }
            // Extra nonunique indexes do not constrain application writes.
            if (
                group === 'indexes' &&
                !(row as (typeof actual.indexes)[number]).unique
            )
                continue;
            issues.push(
                `Unexpected or incompatible ${group}: ${JSON.stringify(row)}`,
            );
        }
    }
    const retainedForeignKeys = actual.constraints.filter((constraint) => !expectedTables.has(constraint.table) &&
        constraint.referencedTable?.startsWith('public.') && expectedTables.has(constraint.referencedTable.slice('public.'.length)));
    return { issues, extraTables, extraColumns, retainedForeignKeys };
}

export const legacyPhoneConstraint =
    "CHECK ((normalized_phone ~ '^[+][1-9][0-9]{7,14}'::text))";
export const intendedPhoneConstraint =
    "CHECK ((normalized_phone ~ '^[+][1-9][0-9]{7,14}$'::text))";

export function planMigrationReconciliation(
    actual: Awaited<ReturnType<typeof readMigrationSchema>>,
    expected: Awaited<ReturnType<typeof readMigrationSchema>>,
) {
    const repairPhoneConstraint =
        actual.constraints.some(
            (constraint) =>
                constraint.table === 'pppoe_service_account' &&
                constraint.definition === legacyPhoneConstraint &&
                constraint.validated,
        ) &&
        expected.constraints.some(
            (constraint) =>
                constraint.table === 'pppoe_service_account' &&
                constraint.definition === intendedPhoneConstraint &&
                constraint.validated,
        );
    const normalized = repairPhoneConstraint
        ? {
              ...actual,
              constraints: actual.constraints.map((constraint) =>
                  constraint.table === 'pppoe_service_account' &&
                  constraint.definition === legacyPhoneConstraint
                      ? { ...constraint, definition: intendedPhoneConstraint }
                      : constraint,
              ),
          }
        : actual;
    return {
        ...compareMigrationSchemas(normalized, expected),
        repairPhoneConstraint,
    };
}

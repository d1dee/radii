import type { SQL } from 'bun';

/** The caller must hold all public-table locks and disable row_security on this connection. */
export async function verifyMigrationRows(db: SQL): Promise<void> {
    const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;
    const table = (name: string) => `"public".${quote(name)}`;
    const issues: string[] = [];
    const check = async (name: string, query: string) => {
        try {
            const [row] = await db.unsafe<{ count: string }[]>(
                `SELECT count(*)::text AS count FROM (${query}) AS migration_invalid_rows`,
            );
            if (!row || !/^\d+$/.test(row.count)) {
                issues.push(`${name}: validation did not return a count`);
            } else if (row.count !== '0') {
                issues.push(`${name}: ${row.count} violating rows/groups`);
            }
        } catch {
            // PostgreSQL errors can include offending values, so never forward their detail.
            throw new Error(`Migration row verification could not evaluate ${name}; recovery refused.`);
        }
    };
    try {
        const [settings] = await db<{ rowSecurity: string }[]>`
            SELECT current_setting('row_security') AS "rowSecurity"
        `;
        if (settings?.rowSecurity !== 'off') {
            throw new Error('row_security');
        }
    } catch {
        throw new Error('Migration row verification requires row_security = off on the caller connection.');
    }

    const tables = await db<{ name: string; kind: string }[]>`
        SELECT c.relname AS name, c.relkind::text AS kind
        FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'f') ORDER BY c.relname
    `;
    for (const row of tables) {
        if (row.kind === 'f') issues.push(`public.${row.name}: unsupported foreign table`);
    }
    const columns = await db<{ table: string; column: string }[]>`
        SELECT c.relname AS "table", a.attname AS "column"
        FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
            AND a.attnum > 0 AND NOT a.attisdropped AND a.attnotnull
        ORDER BY c.relname, a.attnum
    `;
    for (const column of columns) {
        await check(`public.${column.table}.${column.column} NOT NULL`,
            `SELECT 1 FROM ${table(column.table)} WHERE ${quote(column.column)} IS NOT DISTINCT FROM NULL`);
    }
    const domains = await db<{ table: string; column: string }[]>`
        SELECT c.relname AS "table", a.attname AS "column"
        FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        JOIN pg_catalog.pg_type t ON t.oid = a.atttypid
        WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
            AND a.attnum > 0 AND NOT a.attisdropped AND t.typtype = 'd'
        ORDER BY c.relname, a.attnum
    `;
    for (const column of domains) {
        issues.push(`public.${column.table}.${column.column}: unsupported domain constraints`);
    }

    const constraints = await db<{
        table: string; name: string; kind: string; expression: string | null;
        noInherit: boolean; match: string; period: boolean; keyCount: number; referencedSchema: string | null;
        referencedTable: string | null; keys: {
            local: string; foreign: string; operator: string; schema: string;
            leftType: string; rightType: string; pseudo: boolean;
            collationSchema: string | null; collation: string | null;
        }[] | null;
    }[]>`
        SELECT c.relname AS "table", k.conname AS name, k.contype::text AS kind,
            pg_catalog.pg_get_expr(k.conbin, k.conrelid) AS expression,
            k.connoinherit AS "noInherit", k.confmatchtype::text AS match,
            coalesce((to_jsonb(k)->>'conperiod')::boolean, false) AS period,
            cardinality(k.conkey) AS "keyCount",
            rn.nspname AS "referencedSchema", r.relname AS "referencedTable",
            (SELECT jsonb_agg(jsonb_build_object(
                'local', a.attname, 'foreign', b.attname, 'operator', o.oprname, 'schema', ons.nspname,
                'leftType', pg_catalog.format_type(o.oprleft, NULL),
                'rightType', pg_catalog.format_type(o.oprright, NULL),
                'pseudo', lt.typtype = 'p' OR rt.typtype = 'p',
                'collationSchema', cn.nspname, 'collation', col.collname) ORDER BY x.ord)
             FROM unnest(k.conkey, k.confkey, k.conpfeqop) WITH ORDINALITY AS x(l, f, op, ord)
             JOIN pg_catalog.pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = x.l
             JOIN pg_catalog.pg_attribute b ON b.attrelid = k.confrelid AND b.attnum = x.f
             JOIN pg_catalog.pg_operator o ON o.oid = x.op
             JOIN pg_catalog.pg_namespace ons ON ons.oid = o.oprnamespace
             JOIN pg_catalog.pg_type lt ON lt.oid = o.oprleft
             JOIN pg_catalog.pg_type rt ON rt.oid = o.oprright
             LEFT JOIN pg_catalog.pg_collation col ON col.oid = b.attcollation
             LEFT JOIN pg_catalog.pg_namespace cn ON cn.oid = col.collnamespace) AS keys
        FROM pg_catalog.pg_constraint k JOIN pg_catalog.pg_class c ON c.oid = k.conrelid
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        LEFT JOIN pg_catalog.pg_class r ON r.oid = k.confrelid
        LEFT JOIN pg_catalog.pg_namespace rn ON rn.oid = r.relnamespace
        WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
        ORDER BY c.relname, k.conname
    `;
    for (const constraint of constraints) {
        const name = `public.${constraint.table}.${constraint.name}`;
        if (constraint.period) {
            issues.push(`${name}: unsupported temporal constraint`);
        } else if (constraint.kind === 'c' && constraint.expression) {
            // SQL CHECK accepts UNKNOWN, not just TRUE. NO INHERIT applies only to this table.
            await check(name, `SELECT 1 FROM ${constraint.noInherit ? 'ONLY ' : ''}${table(constraint.table)}
                WHERE (${constraint.expression}) IS FALSE`);
        } else if (constraint.kind === 'f') {
            const keys = constraint.keys;
            if (!keys?.length || keys.length !== constraint.keyCount || constraint.period ||
                !constraint.referencedSchema || !constraint.referencedTable ||
                !['s', 'f'].includes(constraint.match) ||
                keys.some((key) => key.pseudo || !/^[+\-*/<>=~!@#%^&|\x60?]+$/.test(key.operator))) {
                issues.push(`${name}: unsupported foreign-key semantics`);
                continue;
            }
            const present = keys.map((key) => `f.${quote(key.local)} IS DISTINCT FROM NULL`);
            const equal = keys.map((key) => {
                const collation = key.collation && key.collationSchema
                    ? ` COLLATE ${quote(key.collationSchema)}.${quote(key.collation)}` : '';
                return `(p.${quote(key.foreign)}::${key.leftType}${collation})
                    OPERATOR(${quote(key.schema)}.${key.operator}) (f.${quote(key.local)}::${key.rightType})`;
            });
            const missing = `NOT EXISTS (SELECT 1 FROM ${quote(constraint.referencedSchema)}.${quote(constraint.referencedTable)} p
                WHERE ${equal.join(' AND ')})`;
            const invalid = constraint.match === 'f'
                ? `(${present.join(' OR ')}) AND (NOT (${present.join(' AND ')}) OR ${missing})`
                : `(${present.join(' AND ')}) AND ${missing}`;
            await check(name, `SELECT 1 FROM ${table(constraint.table)} f WHERE ${invalid}`);
        } else if (constraint.kind === 't' && (
            (constraint.table === 'withdrawal_journals' && constraint.name === 'withdrawal_journal_balanced') ||
            (constraint.table === 'withdrawal_ledger_lines' && constraint.name === 'withdrawal_lines_balanced')
        )) {
            // These two schema-verified trigger constraints are evaluated by the ledger checks below.
            continue;
        } else if (!['p', 'u', 'n'].includes(constraint.kind)) {
            issues.push(`${name}: unsupported constraint type ${constraint.kind}`);
        }
    }

    const indexes = await db<{
        table: string; name: string; valid: boolean; ready: boolean; live: boolean;
        method: string; nullsNotDistinct: boolean; predicate: string | null;
        keys: { expression: string; defaultOpclass: boolean; collationSchema: string | null; collation: string | null }[];
    }[]>`
        SELECT c.relname AS "table", idx.relname AS name, i.indisvalid AS valid,
            i.indisready AS ready, i.indislive AS live, am.amname AS method,
            coalesce((to_jsonb(i)->>'indnullsnotdistinct')::boolean, false) AS "nullsNotDistinct",
            pg_catalog.pg_get_expr(i.indpred, i.indrelid) AS predicate,
            (SELECT jsonb_agg(jsonb_build_object(
                'expression', pg_catalog.pg_get_indexdef(i.indexrelid, x.pos::integer, true),
                'defaultOpclass', op.opcdefault,
                'collationSchema', cn.nspname, 'collation', col.collname) ORDER BY x.pos)
             FROM generate_series(1, i.indnkeyatts) x(pos)
             JOIN pg_catalog.pg_opclass op ON op.oid = i.indclass[x.pos - 1]
             LEFT JOIN pg_catalog.pg_collation col ON col.oid = i.indcollation[x.pos - 1]
             LEFT JOIN pg_catalog.pg_namespace cn ON cn.oid = col.collnamespace) AS keys
        FROM pg_catalog.pg_index i JOIN pg_catalog.pg_class c ON c.oid = i.indrelid
        JOIN pg_catalog.pg_class idx ON idx.oid = i.indexrelid
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        JOIN pg_catalog.pg_am am ON am.oid = idx.relam
        WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND i.indisunique
        ORDER BY c.relname, idx.relname
    `;
    for (const index of indexes) {
        const name = `public.${index.table}.${index.name}`;
        // GROUP BY implements the default btree equality, not arbitrary opclass equality.
        if (!index.valid || !index.ready || !index.live || index.method !== 'btree' ||
            !index.keys?.length || index.keys.some((key) => !key.defaultOpclass || !key.expression)) {
            issues.push(`${name}: unsupported or invalid unique index`);
            continue;
        }
        const expressions = index.keys.map((key) => `(${key.expression})${key.collation && key.collationSchema
            ? ` COLLATE ${quote(key.collationSchema)}.${quote(key.collation)}` : ''}`);
        const where = [`(${index.predicate ?? 'TRUE'}) IS TRUE`];
        if (!index.nullsNotDistinct) where.push(...expressions.map((expression) => `(${expression}) IS DISTINCT FROM NULL`));
        await check(name, `SELECT 1 FROM ${tables.find((row) => row.name === index.table)?.kind === 'p' ? '' : 'ONLY '}${table(index.table)}
            WHERE ${where.join(' AND ')} GROUP BY ${expressions.join(', ')} HAVING count(*) > 1`);
    }

    const sequences = await db<{
        schema: string; name: string; table: string; column: string;
        increment: string; minimum: string; maximum: string; cache: string; cycle: boolean;
        uniqueKey: boolean;
    }[]>`
        SELECT sn.nspname AS schema, s.relname AS name, t.relname AS "table", a.attname AS "column",
            p.seqincrement::text AS increment, p.seqmin::text AS minimum, p.seqmax::text AS maximum,
            p.seqcache::text AS cache, p.seqcycle AS cycle,
            EXISTS (
                SELECT 1 FROM pg_catalog.pg_index i,
                    LATERAL unnest(i.indkey) WITH ORDINALITY AS key(attnum, position)
                WHERE i.indrelid = t.oid AND i.indisunique
                    AND key.position <= i.indnkeyatts AND key.attnum = a.attnum
            ) AS "uniqueKey"
        FROM pg_catalog.pg_sequence p JOIN pg_catalog.pg_class s ON s.oid = p.seqrelid
        JOIN pg_catalog.pg_namespace sn ON sn.oid = s.relnamespace
        JOIN pg_catalog.pg_depend d ON d.classid = 'pg_class'::regclass AND d.objid = s.oid
            AND d.refclassid = 'pg_class'::regclass AND d.deptype IN ('a', 'i')
        JOIN pg_catalog.pg_class t ON t.oid = d.refobjid
        JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace
        JOIN pg_catalog.pg_attribute a ON a.attrelid = t.oid AND a.attnum = d.refobjsubid AND NOT a.attisdropped
        WHERE n.nspname = 'public' AND t.relkind IN ('r', 'p') ORDER BY sn.nspname, s.relname
    `;
    for (const sequence of sequences) {
        const name = `${sequence.schema}.${sequence.name} owned by public.${sequence.table}.${sequence.column}`;
        if (sequence.cycle || sequence.cache !== '1' ||
            ![sequence.increment, sequence.minimum, sequence.maximum].every((value) => /^-?\d+$/.test(value)) ||
            sequence.increment === '0') {
            issues.push(`${name}: unsupported cycling/cached sequence semantics`);
            continue;
        }
        // Explicit IDs on non-unique foreign keys need not advance their unused
        // serial defaults. Only unique-key generators need to exceed stored IDs.
        // A cached sequence's last_value is only a high-water mark, not the next allocated value.
        const ascending = !sequence.increment.startsWith('-');
        await check(name, `SELECT 1 FROM (
                SELECT ${ascending ? 'max' : 'min'}(${quote(sequence.column)}::numeric) AS boundary
                FROM ${table(sequence.table)}
            ) t CROSS JOIN (
                SELECT CASE WHEN is_called THEN last_value::numeric + (${sequence.increment}::numeric)
                    ELSE last_value::numeric END AS candidate
                FROM ${quote(sequence.schema)}.${quote(sequence.name)}
             ) s WHERE (${sequence.uniqueKey ? 'TRUE' : 'FALSE'} AND s.candidate ${ascending ? '<=' : '>='} t.boundary)
                OR s.candidate < (${sequence.minimum}::numeric) OR s.candidate > (${sequence.maximum}::numeric)`);
    }

    const ledgerTables = ['withdrawal_ledger_cutover', 'withdrawal_journals', 'withdrawal_ledger_lines',
        'withdrawal_audit', 'withdrawal_collection_sources', 'withdrawal_ledger_funding', 'transaction'];
    const withdrawalTables = ['withdrawal', 'withdrawal_state', 'withdrawal_destination', 'withdrawal_schedule',
        'withdrawal_schedule_control', 'withdrawal_occurrence', 'withdrawal_archive'];
    const names = new Set(tables.map((row) => row.name));
    const hasLedger = ledgerTables.slice(0, -1).some((name) => names.has(name));
    const hasWithdrawals = withdrawalTables.some((name) => names.has(name));
    const requireTables = (required: string[]) => {
        const missing = required.filter((name) => !names.has(name));
        for (const name of missing) issues.push(`public.${name}: missing financial verification table`);
        return missing.length === 0;
    };
    if (hasLedger && requireTables(ledgerTables)) {
        // This verifies the surviving singleton; it never recreates or resets its historical timestamp.
        await check('public.withdrawal_ledger_cutover singleton', `SELECT 1 WHERE
            (SELECT count(*) FROM public.withdrawal_ledger_cutover) <> 1 OR NOT EXISTS (
                SELECT 1 FROM public.withdrawal_ledger_cutover WHERE id = 1 AND isfinite(created_at))`);
        await check('public.withdrawal_journals balance', `SELECT 1 FROM public.withdrawal_journals j
            LEFT JOIN public.withdrawal_ledger_lines l ON l.journal_id = j.id GROUP BY j.id
            HAVING count(l.id) < 2 OR coalesce(sum(l.amount::numeric), 0) <> 0`);
        await check('public.withdrawal_ledger_lines account membership', `SELECT 1 FROM public.withdrawal_ledger_lines l
            JOIN public.withdrawal_journals j ON j.id = l.journal_id WHERE l.account NOT IN
            ('cash:shared', 'revenue:withdrawal_fees', 'expense:provider_fees', 'accrued:provider_fees',
                'equity:opening', 'payable:' || j.admin_id, 'reserved:' || j.admin_id)`);
        await check('public.withdrawal_collection_sources payment reference', `SELECT 1
            FROM public.withdrawal_collection_sources s LEFT JOIN public."transaction" p ON p.id = s.transaction_id
            WHERE p.id IS NULL OR p.type IS DISTINCT FROM 'income' OR p.provider IS DISTINCT FROM s.provider
                OR p.currency IS DISTINCT FROM 'KES' OR s.admin_id = ''
                OR jsonb_typeof(s.funding_identity) IS DISTINCT FROM 'object'
                OR (s.funding_identity->>'environment' IN ('sandbox', 'production')) IS NOT TRUE
                OR coalesce(s.funding_identity->>'shortcode', '') = ''
                OR coalesce(s.funding_identity->>'sourceAccountId', '') = ''`);
        // Payment metadata can legitimately change after capture; the immutable source owns the tenant identity.
        await check('public.withdrawal_journals collection source and restored payment', `SELECT 1
            FROM public.withdrawal_journals j
            LEFT JOIN public.withdrawal_collection_sources s ON s.transaction_id::text = j.metadata->>'collectionTransactionId'
            LEFT JOIN public."transaction" p ON p.id = s.transaction_id
            WHERE j.kind = 'collection' AND (s.transaction_id IS NULL OR s.admin_id IS DISTINCT FROM j.admin_id
                OR NOT EXISTS (SELECT 1 FROM public.withdrawal_ledger_funding f WHERE f.id = 1 AND f.identity = s.funding_identity)
                OR p.id IS NULL OR p.status IS DISTINCT FROM 'completed' OR p.type IS DISTINCT FROM 'income'
                OR p.currency IS DISTINCT FROM 'KES' OR p.provider IS DISTINCT FROM s.provider
                OR p.provider_transaction_id IS NULL OR p.provider_transaction_id IS DISTINCT FROM j.metadata->>'providerReceipt'
                OR p.amount <= 0 OR p.amount::text IN ('NaN', 'Infinity', '-Infinity')
                OR trunc(p.amount * 100) IS DISTINCT FROM p.amount * 100)`);
        await check('public.withdrawal_journals exact collection lines', `SELECT 1
            FROM public.withdrawal_journals j
            JOIN public.withdrawal_collection_sources s ON s.transaction_id::text = j.metadata->>'collectionTransactionId'
            JOIN public."transaction" p ON p.id = s.transaction_id WHERE j.kind = 'collection' AND (
                (SELECT count(*) FROM public.withdrawal_ledger_lines l WHERE l.journal_id = j.id) <> 2
                OR NOT EXISTS (SELECT 1 FROM public.withdrawal_ledger_lines l WHERE l.journal_id = j.id
                    AND l.account = 'cash:shared' AND l.amount::numeric = p.amount * 100)
                OR NOT EXISTS (SELECT 1 FROM public.withdrawal_ledger_lines l WHERE l.journal_id = j.id
                    AND l.account = 'payable:' || j.admin_id AND l.amount::numeric = -p.amount * 100))`);
        await check('public.withdrawal_audit event hashes', `SELECT 1 FROM public.withdrawal_audit a WHERE
            a.event_hash IS DISTINCT FROM encode(sha256(convert_to(jsonb_build_object(
                'id', a.id, 'adminId', a.admin_id, 'actor', a.actor, 'action', a.action,
                'withdrawalId', a.withdrawal_id, 'data', a.data, 'createdAt', a.created_at)::text, 'UTF8')), 'hex')`);
        await check('public.withdrawal_journals journal_posted audit', `SELECT 1 FROM public.withdrawal_journals j
            WHERE (SELECT count(*) FROM public.withdrawal_audit a WHERE a.action = 'journal_posted'
                AND a.actor = 'System' AND a.admin_id = j.admin_id
                AND a.withdrawal_id IS NOT DISTINCT FROM j.withdrawal_id
                AND a.data = jsonb_build_object('journalId', j.id, 'key', j.key, 'kind', j.kind)) <> 1`);
        await check('public.withdrawal_audit journal_posted reference', `SELECT 1 FROM public.withdrawal_audit a
            WHERE a.action = 'journal_posted' AND NOT EXISTS (SELECT 1 FROM public.withdrawal_journals j
                WHERE a.actor = 'System' AND a.admin_id = j.admin_id
                AND a.withdrawal_id IS NOT DISTINCT FROM j.withdrawal_id
                AND a.data = jsonb_build_object('journalId', j.id, 'key', j.key, 'kind', j.kind))`);
    }
    if (hasWithdrawals && requireTables(withdrawalTables)) {
        await check('public.withdrawal missing state', `SELECT 1 FROM public.withdrawal w
            WHERE NOT EXISTS (SELECT 1 FROM public.withdrawal_state s WHERE s.withdrawal_id = w.id)`);
        await check('public.withdrawal destination/admin', `SELECT 1 FROM public.withdrawal w
            LEFT JOIN public.withdrawal_destination d ON d.id = w.destination_id
            WHERE d.id IS NULL OR d.admin_id IS DISTINCT FROM w.admin_id`);
        await check('public.withdrawal schedule/admin', `SELECT 1 FROM public.withdrawal w
            LEFT JOIN public.withdrawal_schedule s ON s.id = w.schedule_id WHERE w.schedule_id IS NOT NULL
            AND (s.id IS NULL OR s.admin_id IS DISTINCT FROM w.admin_id)`);
        await check('public.withdrawal_schedule destination/admin', `SELECT 1 FROM public.withdrawal_schedule s
            LEFT JOIN public.withdrawal_destination d ON d.id = s.destination_id
            WHERE d.id IS NULL OR d.admin_id IS DISTINCT FROM s.admin_id`);
        await check('public.withdrawal_schedule_control admin', `SELECT 1 FROM public.withdrawal_schedule_control c
            JOIN public.withdrawal_schedule s ON s.id = c.schedule_id WHERE c.admin_id IS DISTINCT FROM s.admin_id`);
        await check('public.withdrawal_occurrence withdrawal/admin', `SELECT 1 FROM public.withdrawal_occurrence o
            JOIN public.withdrawal_schedule s ON s.id = o.schedule_id
            LEFT JOIN public.withdrawal w ON w.id = o.withdrawal_id WHERE o.withdrawal_id IS NOT NULL
                AND (w.id IS NULL OR w.admin_id IS DISTINCT FROM s.admin_id OR w.schedule_id IS DISTINCT FROM o.schedule_id)`);
        if (names.has('withdrawal_audit')) {
            await check('public.withdrawal_archive audit reference', `SELECT 1 FROM public.withdrawal_archive r
                LEFT JOIN public.withdrawal_audit a ON a.id = r.event_id WHERE a.id IS NULL`);
        } else {
            issues.push('public.withdrawal_audit: missing archive-reference verification table');
        }
        for (const name of ['withdrawal_journals', 'withdrawal_audit']) {
            if (names.has(name)) await check(`public.${name} withdrawal/admin reference`, `SELECT 1 FROM ${table(name)} e
                LEFT JOIN public.withdrawal w ON w.id = e.withdrawal_id WHERE e.withdrawal_id IS NOT NULL
                    AND (w.id IS NULL OR w.admin_id IS DISTINCT FROM e.admin_id)`);
        }
    } else if (hasLedger && !hasWithdrawals && names.has('withdrawal_journals') && names.has('withdrawal_audit')) {
        for (const name of ['withdrawal_journals', 'withdrawal_audit']) {
            await check(`public.${name} absent withdrawal reference`,
                `SELECT 1 FROM ${table(name)} WHERE withdrawal_id IS NOT NULL`);
        }
    }
    if (issues.length) throw new Error(`Migration row verification failed:\n${issues.join('\n')}`);
}

import { SQL } from 'bun';
import { createHash, randomUUID } from 'node:crypto';
import {
    closeSync,
    existsSync,
    fsyncSync,
    mkdirSync,
    openSync,
    readFileSync,
    renameSync,
    writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    createMigrationBackup,
    getMigrationBackupDir,
} from './migrationBackup';

type Database = { oid: number; name: string; allowed: boolean };
type Manifest = {
    version: 1;
    endpoint: string;
    cluster: string;
    source: Database;
    stage: { name: string; oid: number | null };
    reference: { name: string; oid: number | null };
    retained: string;
    state:
        | 'prepared'
        | 'gated'
        | 'cloned'
        | 'verified'
        | 'committed'
        | 'complete'
        | 'recovered';
};
const identifier = (value: string) => `"${value.replaceAll('"', '""')}"`;
const literal = (value: string) => `'${value.replaceAll("'", "''")}'`;
const options = {
    max: 1,
    idleTimeout: 0,
    maxLifetime: 0,
    connectionTimeout: 15,
};

// A URL query dbname overrides the path in libpq. Never inherit that override.
function databaseConnection(input: URL, name: string) {
    const url = new URL(input);
    url.pathname = `/${encodeURIComponent(name)}`;
    for (const key of ['dbname', 'database', 'PGDATABASE'])
        url.searchParams.delete(key);
    return url.toString();
}

/** Requires a direct PostgreSQL endpoint and CREATEDB/ownership rights. */
export async function cloneMigrateSwap(
    databaseUrl: string,
    { autoTerminate = false } = {},
): Promise<void> {
    const url = new URL(databaseUrl);
    if (!['postgres:', 'postgresql:'].includes(url.protocol))
        throw new Error('Clone-swap requires a direct PostgreSQL server URL.');
    const sourceName =
        url.searchParams.get('dbname') ??
        url.searchParams.get('database') ??
        decodeURIComponent(url.pathname.slice(1));
    if (!sourceName || sourceName.includes('\0'))
        throw new Error('Clone-swap requires an explicit database name.');
    const adminName =
        process.env.MIGRATION_ADMIN_DATABASE ||
        (sourceName === 'postgres' ? 'template1' : 'postgres');
    if (adminName === sourceName)
        throw new Error(
            'MIGRATION_ADMIN_DATABASE must differ from the source database.',
        );
    const sourceUrl = databaseConnection(url, sourceName);
    const adminUrl = databaseConnection(url, adminName);
    const secrets = [
        databaseUrl,
        sourceUrl,
        adminUrl,
        decodeURIComponent(url.password),
        url.searchParams.get('password'),
        process.env.PGPASSWORD,
    ].filter(Boolean) as string[];
    function redact(value: string) {
        for (const secret of secrets) {
            value = value
                .replaceAll(secret, '[redacted]')
                .replaceAll(encodeURIComponent(secret), '[redacted]');
        }
        return value.replace(
            /postgres(?:ql)?:\/\/[^\s'"<>]+/gi,
            '[redacted database URL]',
        );
    }
    const directory = join(getMigrationBackupDir(), 'swaps');
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    let admin = new SQL(adminUrl, { ...options, database: adminName });
    let source: SQL | undefined;
    let probe: SQL | undefined;
    let manifest: Manifest | undefined;
    let manifestPath = '';
    let child: ReturnType<typeof Bun.spawn> | undefined;
    let interrupted = false;
    let committed = false;
    let cluster = '';
    const stop = () => {
        interrupted = true;
        // SIGKILL stops the migration process immediately; PostgreSQL rolls back its open transaction.
        child?.kill('SIGKILL');
    };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    function checkpoint() {
        if (interrupted)
            throw new Error(
                'Clone-swap cancelled; restoring pre-cutover availability.',
            );
    }
    function save() {
        const temporary = `${manifestPath}.${randomUUID()}.tmp`;
        const fd = openSync(temporary, 'wx', 0o600);
        try {
            writeFileSync(fd, `${JSON.stringify(manifest)}\n`);
            fsyncSync(fd);
        } finally {
            closeSync(fd);
        }
        renameSync(temporary, manifestPath);
        const dir = openSync(directory, 'r');
        try {
            fsyncSync(dir);
        } finally {
            closeSync(dir);
        }
    }
    async function database(oid: number): Promise<Database | undefined> {
        return (
            await admin`SELECT oid::int AS oid, datname AS name, datallowconn AS allowed FROM pg_database WHERE oid = ${oid}`
        )[0];
    }
    async function terminateSessions(oid: number, ownPid?: number) {
        const [prepared] =
            await admin`SELECT count(*)::int AS count FROM pg_prepared_xacts WHERE database = (SELECT datname FROM pg_database WHERE oid = ${oid})`;
        if (prepared.count)
            throw new Error(
                '--auto-terminate cannot resolve prepared transactions. Resolve them manually before clone-swap.',
            );
        const sessions = await admin<{ terminated: boolean }[]>`
            SELECT pg_terminate_backend(pid) AS terminated FROM pg_stat_activity
            WHERE datid = ${oid} AND pid <> ${ownPid ?? -1} AND pid <> pg_backend_pid()
                AND backend_type = 'client backend'
        `;
        const count = sessions.filter((row) => row.terminated).length;
        if (count) {
            const found = await database(oid);
            console.warn(
                `[database-migrations] --auto-terminate disconnected ${count} client session(s) on ${JSON.stringify(found?.name ?? oid)}; their open transactions are rolled back.`,
            );
        }
    }
    async function noSessions(oid: number, ownPid?: number) {
        // Client close/pg_dump exit can precede backend deregistration. Give
        // connections a bounded grace period to exit without killing any session.
        for (let attempt = 0; ; attempt++) {
            const sessions = await admin<{ type: string; count: number }[]>`
                SELECT backend_type AS type, count(*)::int AS count FROM pg_stat_activity
                WHERE datid = ${oid} AND pid <> ${ownPid ?? -1} GROUP BY backend_type
            `;
            const [prepared] =
                await admin`SELECT count(*)::int AS count FROM pg_prepared_xacts WHERE database = (SELECT datname FROM pg_database WHERE oid = ${oid})`;
            if (!sessions.length && !prepared.count) return;
            if (autoTerminate && prepared.count)
                throw new Error(
                    '--auto-terminate cannot resolve prepared transactions. Resolve them manually before clone-swap.',
                );
            if (attempt === 20) {
                const found = await database(oid);
                throw new Error(
                    `Clone-swap refuses other database sessions or prepared transactions in ${JSON.stringify(found?.name ?? oid)} (${sessions.map((row) => `${row.type}: ${row.count}`).join(', ')}; prepared: ${prepared.count}). ${autoTerminate ? 'Session termination did not clear all blockers; check termination privileges and stop remaining writers.' : 'Stop all writers; no sessions were terminated.'}`,
                );
            }
            if (
                autoTerminate &&
                sessions.some((row) => row.type === 'client backend')
            )
                await terminateSessions(oid, ownPid);
            await Bun.sleep(50);
        }
    }
    async function cleanup(item: Manifest['stage']) {
        if (item.oid === null) {
            const rows =
                await admin`SELECT oid FROM pg_database WHERE datname = ${item.name}`;
            if (rows.length)
                console.warn(
                    '[database-migrations] Unrecorded generated database left untouched; inspect the recovery manifest.',
                );
            return;
        }
        const found = await database(item.oid);
        if (!found) return;
        if (found.name !== item.name || item.oid === manifest!.source.oid)
            throw new Error(
                'Generated database identity changed; refusing cleanup.',
            );
        await admin.unsafe(
            `ALTER DATABASE ${identifier(found.name)} ALLOW_CONNECTIONS false`,
        );
        await noSessions(item.oid);
        // Session termination is opt-in and scoped to this verified database OID.
        await admin.unsafe(`DROP DATABASE ${identifier(found.name)}`);
    }
    async function settle(): Promise<boolean> {
        const m = manifest!;
        const original = await database(m.source.oid);
        const staged =
            m.stage.oid === null ? undefined : await database(m.stage.oid);
        if (original?.name === m.retained && staged?.name === m.source.name) {
            // Even if COMMIT's acknowledgement was lost, never roll back an exposed new database.
            committed = true;
            m.state = 'committed';
            save();
            return true;
        }
        if (
            original?.name !== m.source.name ||
            (staged && staged.name !== m.stage.name)
        )
            throw new Error(
                'Recovery found ambiguous database OIDs/names; no database was renamed or dropped. Inspect the durable swap manifest.',
            );
        await admin.unsafe(
            `ALTER DATABASE ${identifier(original.name)} ALLOW_CONNECTIONS ${m.source.allowed ? 'true' : 'false'}`,
        );
        await cleanup(m.stage);
        await cleanup(m.reference);
        m.state = 'recovered';
        save();
        return false;
    }
    async function connectAdmin() {
        const [identity] =
            await admin`SELECT current_database() AS name, pg_backend_pid() AS pid, inet_server_addr()::text AS address, inet_server_port() AS port, extract(epoch FROM pg_postmaster_start_time())::text AS started`;
        if (identity.name !== adminName)
            throw new Error(
                'Maintenance connection reached the wrong database; URL overrides or a pooler are unsupported.',
            );
        const [permission] =
            await admin`SELECT has_function_privilege(current_user, 'pg_catalog.pg_control_system()', 'EXECUTE') AS allowed`;
        if (!permission.allowed)
            throw new Error(
                'Clone-swap requires EXECUTE on pg_catalog.pg_control_system() to verify the PostgreSQL cluster identity before crash recovery. Use an authorized migration role.',
            );
        const [control] =
            await admin`SELECT system_identifier::text AS identifier FROM pg_catalog.pg_control_system()`;
        if (cluster && cluster !== control.identifier)
            throw new Error(
                'Maintenance connection reached a different PostgreSQL cluster; automatic recovery refused.',
            );
        cluster = control.identifier;
        await admin`SELECT pg_advisory_lock(724234, 2)`;
        const [check] =
            await admin`SELECT pg_backend_pid() AS pid, EXISTS (SELECT FROM pg_locks WHERE pid=pg_backend_pid() AND locktype='advisory' AND classid=724234 AND objid=2 AND granted) AS held`;
        if (check.pid !== identity.pid || !check.held)
            throw new Error(
                'A persistent direct PostgreSQL session is required, not a transaction pooler.',
            );
        return identity;
    }
    try {
        const identity = await connectAdmin();
        // The endpoint fingerprint contains no credentials or URL query values.
        // DNS/container interface addresses can change across a server restart.
        // Recovery must use the operator's stable logical endpoint, not its resolved IP.
        const endpoint = createHash('sha256')
            .update(
                JSON.stringify([
                    url.hostname,
                    url.port || '5432',
                    url.searchParams.get('host'),
                    url.searchParams.get('hostaddr'),
                    url.searchParams.get('port'),
                    adminName,
                ]),
            )
            .digest('hex');
        manifestPath = join(
            directory,
            `${createHash('sha256').update(`${endpoint}\0${sourceName}`).digest('hex')}.json`,
        );
        if (existsSync(manifestPath)) {
            const previous = JSON.parse(
                readFileSync(manifestPath, 'utf8'),
            ) as Manifest;
            if (previous.cluster !== cluster)
                throw new Error(
                    'Swap recovery manifest belongs to a different PostgreSQL cluster; no database was changed.',
                );
            if (
                previous.version !== 1 ||
                previous.endpoint !== endpoint ||
                previous.source?.name !== sourceName ||
                !Number.isInteger(previous.source.oid) ||
                previous.source.oid <= 0 ||
                typeof previous.source.allowed !== 'boolean' ||
                ![
                    'prepared',
                    'gated',
                    'cloned',
                    'verified',
                    'committed',
                    'complete',
                    'recovered',
                ].includes(previous.state) ||
                !['stage', 'reference'].every((key) => {
                    const value = previous[key as 'stage'];
                    return (
                        value &&
                        new RegExp(`^radii_swap_${key}_[a-f0-9]{32}$`).test(
                            value.name,
                        ) &&
                        (value.oid === null ||
                            (Number.isInteger(value.oid) &&
                                value.oid > 0 &&
                                value.oid !== previous.source.oid))
                    );
                }) ||
                !/^radii_swap_retained_[a-f0-9]{32}$/.test(previous.retained)
            )
                throw new Error(
                    'Invalid swap recovery manifest; refusing database changes.',
                );
            if (!['complete', 'recovered'].includes(previous.state)) {
                manifest = previous;
                if (await settle()) {
                    try {
                        await cleanup(previous.reference);
                        previous.state = 'complete';
                        save();
                    } catch {
                        console.warn(
                            '[database-migrations] Cutover recovered; reference cleanup needs manual attention.',
                        );
                    }
                    console.log(
                        `[database-migrations] Recovered committed cutover; original retained as ${previous.retained}`,
                    );
                    return;
                }
                manifest = undefined;
            }
        }
        checkpoint();
        source = new SQL(sourceUrl, { ...options, database: sourceName });
        const [actual] =
            await source`SELECT current_database() AS name, pg_backend_pid() AS pid, (SELECT oid::int FROM pg_database WHERE datname=current_database()) AS oid, inet_server_addr()::text AS address, inet_server_port() AS port, extract(epoch FROM pg_postmaster_start_time())::text AS started`;
        if (
            actual.name !== sourceName ||
            actual.address !== identity.address ||
            actual.port !== identity.port ||
            actual.started !== identity.started
        )
            throw new Error(
                'Source and maintenance connections must reach the same direct PostgreSQL server and expected databases.',
            );
        await source`SELECT pg_advisory_lock(724234, 1)`;
        const [locked] =
            await source`SELECT pg_backend_pid() AS pid, EXISTS (SELECT FROM pg_locks WHERE pid=pg_backend_pid() AND locktype='advisory' AND classid=724234 AND objid=1 AND granted) AS held`;
        if (locked.pid !== actual.pid || !locked.held)
            throw new Error(
                'Source is not a persistent direct PostgreSQL session.',
            );
        if (!autoTerminate) await noSessions(actual.oid, actual.pid);
        const [metadata] =
            await admin`SELECT d.oid::int, d.datname, d.datallowconn, d.datistemplate, d.datconnlimit, d.datcollate, d.datctype, pg_encoding_to_char(d.encoding) AS encoding, to_jsonb(d)->>'datlocprovider' AS provider, pg_get_userbyid(d.datdba) AS owner, t.spcname AS tablespace, d.datacl::text AS acl FROM pg_database d JOIN pg_tablespace t ON t.oid=d.dattablespace WHERE d.oid=${actual.oid}`;
        const [role] =
            await admin`SELECT rolsuper, rolcreatedb, pg_has_role(current_user, ${metadata.owner}, 'MEMBER') AS owner FROM pg_roles WHERE rolname=current_user`;
        if (
            !role ||
            (!role.rolsuper && (!role.rolcreatedb || !role.owner)) ||
            metadata.datistemplate ||
            !metadata.datallowconn ||
            metadata.datconnlimit < -1
        )
            throw new Error(
                'Clone-swap requires CREATEDB and source ownership rights, a connectable non-template source, and supported connection limits.',
            );
        if (metadata.provider && metadata.provider !== 'c')
            throw new Error(
                'Non-libc database locale providers require manual migration; clone-swap refused.',
            );
        const unsupported =
            await source`SELECT 1 FROM pg_subscription UNION ALL SELECT 1 FROM pg_shseclabel WHERE classoid='pg_database'::regclass AND objoid=${actual.oid}`;
        const slots =
            await admin`SELECT 1 FROM pg_replication_slots WHERE database=${sourceName}`;
        if (unsupported.length || slots.length)
            throw new Error(
                'Database security labels, subscriptions and replication slots require manual migration; clone-swap refused.',
            );
        const acl =
            await admin`SELECT grantor::int, grantee::int, pg_get_userbyid(grantee) AS role, privilege_type AS privilege, is_grantable AS grantable FROM pg_database d, LATERAL aclexplode(COALESCE(d.datacl, acldefault('d', d.datdba))) WHERE d.oid=${actual.oid}`;
        const [ownerOid] =
            await admin`SELECT oid::int FROM pg_roles WHERE rolname=${metadata.owner}`;
        if (
            acl.some(
                (entry) =>
                    entry.grantor !== ownerOid.oid ||
                    !['CONNECT', 'CREATE', 'TEMPORARY'].includes(
                        entry.privilege,
                    ),
            )
        )
            throw new Error(
                'Database ACLs with non-owner grantors or unsupported privileges require manual migration.',
            );
        const settings =
            await admin`SELECT s.setrole::int AS roleid, r.rolname AS role, unnest(s.setconfig) AS setting FROM pg_db_role_setting s LEFT JOIN pg_roles r ON r.oid=s.setrole WHERE s.setdatabase=${actual.oid}`;
        const token = randomUUID().replaceAll('-', '');
        manifest = {
            version: 1,
            endpoint,
            cluster,
            source: {
                oid: actual.oid,
                name: sourceName,
                allowed: metadata.datallowconn,
            },
            stage: { name: `radii_swap_stage_${token}`, oid: null },
            reference: { name: `radii_swap_reference_${token}`, oid: null },
            retained: `radii_swap_retained_${token}`,
            state: 'prepared',
        };
        const collisions =
            await admin`SELECT 1 FROM pg_database WHERE datname IN (${manifest.stage.name}, ${manifest.reference.name}, ${manifest.retained})`;
        if (collisions.length)
            throw new Error(
                'Generated database name collision; retry clone-swap.',
            );
        // Clear existing locks before pg_dump; the final drain happens after
        // gating new connections so reconnecting applications cannot race cloning.
        if (autoTerminate) {
            checkpoint();
            await terminateSessions(actual.oid, actual.pid);
        }
        await createMigrationBackup(sourceUrl, ['clone-migrate-swap']);
        checkpoint();
        save();
        if (!autoTerminate) await noSessions(actual.oid, actual.pid);
        await admin.unsafe(
            `ALTER DATABASE ${identifier(sourceName)} ALLOW_CONNECTIONS false`,
        );
        manifest.state = 'gated';
        save();
        await noSessions(actual.oid, actual.pid);
        await source.close({ timeout: 5 });
        source = undefined;
        await noSessions(actual.oid);
        checkpoint();
        for (const [item, template] of [
            [manifest.stage, sourceName],
            [manifest.reference, 'template0'],
        ] as const) {
            const locale =
                item === manifest.reference
                    ? ` ENCODING ${literal(metadata.encoding)} LC_COLLATE ${literal(metadata.datcollate)} LC_CTYPE ${literal(metadata.datctype)}`
                    : '';
            await admin.unsafe(
                `CREATE DATABASE ${identifier(item.name)} WITH TEMPLATE ${identifier(template)} OWNER ${identifier(metadata.owner)} TABLESPACE ${identifier(metadata.tablespace)} ALLOW_CONNECTIONS false${locale}`,
            );
            item.oid = (
                await admin`SELECT oid::int FROM pg_database WHERE datname=${item.name}`
            )[0].oid;
            save();
            await admin.unsafe(
                `REVOKE ALL ON DATABASE ${identifier(item.name)} FROM PUBLIC`,
            );
            // Only the runner and the owner can connect during verification.
            await admin.unsafe(
                `GRANT CONNECT ON DATABASE ${identifier(item.name)} TO CURRENT_USER`,
            );
        }
        for (const setting of settings) {
            const split = setting.setting.indexOf('=');
            if (split < 1 || (setting.roleid && !setting.role))
                throw new Error('Unsupported database setting.');
            const prefix = setting.roleid
                ? `ALTER ROLE ${identifier(setting.role)} IN DATABASE`
                : 'ALTER DATABASE';
            // FROM CURRENT preserves PostgreSQL's list-valued GUC semantics. A
            // single quoted SET literal would turn a search_path list into one name.
            await admin.begin(async (tx) => {
                await tx`SELECT pg_catalog.set_config(${setting.setting.slice(0, split)}, ${setting.setting.slice(split + 1)}, true)`;
                await tx.unsafe(
                    `${prefix} ${identifier(manifest!.stage.name)} SET ${identifier(setting.setting.slice(0, split))} FROM CURRENT`,
                );
            });
        }
        manifest.state = 'cloned';
        save();
        for (const item of [manifest.stage, manifest.reference])
            await admin.unsafe(
                `ALTER DATABASE ${identifier(item.name)} ALLOW_CONNECTIONS true`,
            );
        checkpoint();
        const stageUrl = databaseConnection(url, manifest.stage.name);
        const referenceUrl = databaseConnection(url, manifest.reference.name);
        secrets.push(stageUrl, referenceUrl);
        child = Bun.spawn(
            [
                process.execPath,
                'run',
                fileURLToPath(new URL('./migrate.ts', import.meta.url)),
                '--verify-existing',
            ],
            {
                env: {
                    ...process.env,
                    DATABASE_URL: stageUrl,
                    MIGRATION_VERIFY_DATABASE_URL: referenceUrl,
                    PGDATABASE: undefined,
                },
                stdin: 'ignore',
                stdout: 'ignore',
                stderr: 'pipe',
            },
        );
        // Drain the complete pipe but retain only a bounded prefix. Drop the boundary
        // overlap on truncation so even a partially captured password cannot escape.
        const diagnostics = (async () => {
            let text = '';
            let truncated = false;
            const decoder = new TextDecoder();
            for await (const chunk of child!
                .stderr as ReadableStream<Uint8Array>) {
                const decoded = decoder.decode(chunk, { stream: true });
                if (text.length + decoded.length > 32768) truncated = true;
                text = (text + decoded).slice(0, 32768);
            }
            text = (text + decoder.decode()).slice(0, 32768);
            if (truncated)
                text = text.slice(
                    0,
                    Math.max(
                        0,
                        text.length -
                            Math.max(
                                1024,
                                ...secrets.map((secret) =>
                                    Math.max(
                                        secret.length,
                                        encodeURIComponent(secret).length,
                                    ),
                                ),
                            ),
                    ),
                );
            return redact(text).slice(0, 8192);
        })();
        const [exitCode, stderr] = await Promise.all([
            child.exited,
            diagnostics,
        ]);
        child = undefined;
        checkpoint();
        if (exitCode !== 0)
            throw new Error(
                `Staging migration/verification failed (exit ${exitCode}): ${stderr}`,
            );
        probe = new SQL(stageUrl, {
            ...options,
            database: manifest.stage.name,
        });
        const [stageIdentity] =
            await probe`SELECT current_database() AS name, pg_backend_pid() AS pid, (SELECT oid::int FROM pg_database WHERE datname=current_database()) AS oid`;
        if (
            stageIdentity.name !== manifest.stage.name ||
            stageIdentity.oid !== manifest.stage.oid
        )
            throw new Error('Staging probe reached an unexpected database.');
        await noSessions(manifest.stage.oid!, stageIdentity.pid);
        await noSessions(manifest.reference.oid!);
        // Restore exact effective ACLs, including explicit owner and PUBLIC revocations.
        const stageAcl =
            await admin`SELECT DISTINCT grantee::int, pg_get_userbyid(grantee) AS role FROM pg_database d, LATERAL aclexplode(COALESCE(d.datacl, acldefault('d', d.datdba))) WHERE d.oid=${manifest.stage.oid}`;
        await admin.unsafe(
            `ALTER DATABASE ${identifier(manifest.stage.name)} ALLOW_CONNECTIONS false`,
        );
        for (const entry of stageAcl)
            await admin.unsafe(
                `REVOKE ALL ON DATABASE ${identifier(manifest.stage.name)} FROM ${entry.grantee === 0 ? 'PUBLIC' : identifier(entry.role)}`,
            );
        for (const entry of acl)
            await admin.unsafe(
                `GRANT ${entry.privilege} ON DATABASE ${identifier(manifest.stage.name)} TO ${entry.grantee === 0 ? 'PUBLIC' : identifier(entry.role)}${entry.grantable ? ' WITH GRANT OPTION' : ''}`,
            );
        await admin.unsafe(
            `ALTER DATABASE ${identifier(manifest.stage.name)} CONNECTION LIMIT ${Number(metadata.datconnlimit)}`,
        );
        await probe.close({ timeout: 5 });
        probe = undefined;
        await noSessions(manifest.stage.oid!);
        await noSessions(manifest.source.oid);
        const original = await database(manifest.source.oid);
        const staged = await database(manifest.stage.oid!);
        if (
            original?.name !== sourceName ||
            original.allowed ||
            staged?.name !== manifest.stage.name ||
            staged.allowed
        )
            throw new Error(
                'Source or staging gate/identity changed before cutover.',
            );
        manifest.state = 'verified';
        save();
        checkpoint();
        await admin.begin(async (tx) => {
            await tx.unsafe(
                `ALTER DATABASE ${identifier(sourceName)} RENAME TO ${identifier(manifest!.retained)}`,
            );
            await tx.unsafe(
                `ALTER DATABASE ${identifier(manifest!.stage.name)} RENAME TO ${identifier(sourceName)}`,
            );
            await tx.unsafe(
                `ALTER DATABASE ${identifier(sourceName)} ALLOW_CONNECTIONS true`,
            );
        });
        committed = true;
        manifest.state = 'committed';
        save();
        try {
            await cleanup(manifest.reference);
            manifest.state = 'complete';
            save();
        } catch {
            console.warn(
                '[database-migrations] Cutover succeeded; reference cleanup needs manual attention.',
            );
        }
        console.log(
            `[database-migrations] Clone-swap committed; original retained with connections disabled as ${manifest.retained}`,
        );
    } catch (error) {
        child?.kill('SIGKILL');
        await child?.exited;
        await probe?.close({ timeout: 5 }).catch(() => {});
        probe = undefined;
        await source?.close({ timeout: 5 }).catch(() => {});
        source = undefined;
        if (manifest && !committed && existsSync(manifestPath)) {
            try {
                // A failed COMMIT may have committed server-side. Reconnect and inspect OIDs first.
                await admin.close({ timeout: 5 }).catch(() => {});
                admin = new SQL(adminUrl, { ...options, database: adminName });
                await connectAdmin();
                if (await settle()) {
                    console.warn(
                        '[database-migrations] Cutover committed despite lost acknowledgement; original retained.',
                    );
                    try {
                        await cleanup(manifest.reference);
                        manifest.state = 'complete';
                        save();
                    } catch {
                        console.warn(
                            '[database-migrations] Reference cleanup needs manual attention.',
                        );
                    }
                    return;
                }
            } catch (recoveryError) {
                throw new Error(
                    `Clone-swap failed; automatic recovery incomplete. Keep writers stopped and rerun using the same backup storage (${JSON.stringify(directory)}). ${redact(String(recoveryError))}; initial error: ${redact(String(error))}`,
                );
            }
        }
        if (committed) {
            console.warn(
                '[database-migrations] Cutover succeeded; manifest/cleanup follow-up required. Never swap back automatically.',
            );
            return;
        }
        throw new Error(
            redact(error instanceof Error ? error.message : String(error)),
        );
    } finally {
        child?.kill('SIGKILL');
        if (child) await child.exited;
        await probe?.close({ timeout: 5 }).catch(() => {});
        await source?.close({ timeout: 5 }).catch(() => {});
        await admin.close({ timeout: 5 }).catch(() => {});
        process.off('SIGINT', stop);
        process.off('SIGTERM', stop);
    }
}

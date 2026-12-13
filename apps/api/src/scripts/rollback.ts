import { SQL } from 'bun';
import { createHash } from 'node:crypto';
import { closeSync, createReadStream, fstatSync, openSync, readdirSync, readSync, type Dirent } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { parseArgs } from 'node:util';
import { createMigrationBackup, getMigrationBackupDir } from './migrationBackup';

// parseArgs otherwise treats a separate negative value as an ambiguous option.
const args = process.argv.slice(2);
for (let index = 0; index < args.length - 1; index++) {
    if (args[index] === '--backup' && /^-\d+$/.test(args[index + 1])) {
        args.splice(index, 2, `--backup=${args[index + 1]}`);
    }
}

const { values } = parseArgs({
    args,
    options: {
        backup: { type: 'string' },
        list: { type: 'boolean', default: false },
        apply: { type: 'boolean', default: false },
        'confirm-database': { type: 'string' },
        'expected-sha256': { type: 'string' },
        help: { type: 'boolean', default: false },
    },
    strict: true,
    allowPositionals: false,
});

if (values.help) {
    console.log(`Usage:
  bun run db:rollback --list
  bun run db:rollback --backup /absolute/path/to/backup.dump
  bun run db:rollback --backup -1
  bun run db:rollback --backup /absolute/path/to/backup.dump --apply --confirm-database NAME --expected-sha256 HASH

Use -1 for the latest backup, -2 for the previous backup, and so on, ordered by
the timestamp in the backup filename. Searches MIGRATION_BACKUP_DIR (or the same
default directory as db:migrate). New rollback safety backups are stored separately
in rollbacks/ so they do not shift these positions. Partial files and directories
are excluded. The resolved path is shown in preview. Safety backups can be restored
by passing their absolute path to --backup.
--list shows available selectors and paths without connecting to the database.
DATABASE_URL selects the target. Without --apply, only inspect the backup and target.
Copy NAME and HASH from the preview. Stop all applications, workers, and other
database writers before applying. A safety backup is required before restoration.
Restores archived objects, data, and migration history in one transaction using
pg_restore --clean --if-exists. Objects absent from the archive are NOT removed;
use a separate empty database for an exact full-database replacement.
All changes to archived data since the backup will be lost. Deploy matching
application code before restarting, or db:migrate will reapply newer migrations.`);
    process.exit(0);
}

if (values.list && (values.backup !== undefined || values.apply ||
    values['confirm-database'] !== undefined || values['expected-sha256'] !== undefined))
    throw new Error('--list cannot be combined with backup or restore options');

let backupPath = values.backup;
if (values.list || (backupPath && /^-[1-9]\d*$/.test(backupPath))) {
    const backupDir = getMigrationBackupDir();
    let entries: Dirent[];
    try {
        entries = readdirSync(backupDir, { withFileTypes: true });
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        entries = [];
    }
    const backups = entries
        .filter((entry) => entry.isFile() &&
            /^radii-before-migration-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-[\da-f-]+\.dump$/.test(entry.name))
        .map((entry) => entry.name)
        .sort()
        .reverse();
    if (values.list) {
        console.log(`[database-rollback] Available backups in ${JSON.stringify(backupDir)} (newest first):`);
        if (backups.length === 0) console.log('No backups found.');
        for (const [index, name] of backups.entries())
            console.log(`-${index + 1}\t${JSON.stringify(join(backupDir, name))}`);
        process.exit(0);
    }
    const position = Number(backupPath!.slice(1));
    if (!Number.isSafeInteger(position) || position > backups.length)
        throw new Error(`Backup ${backupPath} is unavailable: found ${backups.length} backups in ${JSON.stringify(backupDir)}; nothing was restored`);
    backupPath = join(backupDir, backups[position - 1]);
}
const databaseUrl = process.env.DATABASE_URL || '';
if (!databaseUrl) throw new Error('DATABASE_URL is required to restore a backup');
if (!backupPath || !isAbsolute(backupPath))
    throw new Error('--backup must be an absolute path or a negative backup position (-1, -2, -3, ...)');

// Hold the selected file open so a renamed/replaced path cannot change the source.
const fd = openSync(backupPath, 'r');
let client: SQL | undefined;
try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size === 0)
        throw new Error('The backup must be a nonempty regular file');
    const hash = createHash('sha256');
    for await (const chunk of createReadStream('', {
        fd, autoClose: false, start: 0,
    }))
        hash.update(chunk);
    const sha256 = hash.digest('hex');
    const connection = new URL(databaseUrl);
    const password =
        connection.searchParams.get('password') ??
        decodeURIComponent(connection.password);
    connection.password = '';
    connection.searchParams.delete('password');
    const env = {
        ...process.env,
        DATABASE_URL: undefined,
        PGPASSWORD: password || process.env.PGPASSWORD,
        PGCONNECT_TIMEOUT: '15',
    };
    async function restore(args: string[]) {
        let position = 0;
        const child = Bun.spawn(['pg_restore', ...args], {
            env,
            // --list exits early. Stream cancellation must not close our pinned fd.
            stdin: new ReadableStream<Uint8Array>({
                pull(controller) {
                    const chunk = new Uint8Array(64 * 1024);
                    const bytesRead = readSync(fd, chunk, 0, chunk.length, position);
                    if (bytesRead === 0) {
                        controller.close();
                        return;
                    }
                    position += bytesRead;
                    controller.enqueue(chunk.subarray(0, bytesRead));
                },
            }),
            stdout: 'ignore',
            stderr: 'pipe',
        });
        const [stderr, code] = await Promise.all([
            new Response(child.stderr).text(),
            child.exited,
        ]);
        if (code !== 0) {
            let detail = stderr.replaceAll(databaseUrl, '[redacted database URL]');
            if (password)
                detail = detail
                    .replaceAll(password, '[redacted]')
                    .replaceAll(encodeURIComponent(password), '[redacted]');
            throw new Error(`pg_restore failed (exit ${code}): ${detail.trim()}`);
        }
    }
    await restore(['--list']);
    client = new SQL(databaseUrl, {
        max: 1, idleTimeout: 0, maxLifetime: 0, connectionTimeout: 15,
    });
    await client`SELECT pg_advisory_lock(724234, 1)`;
    const [target] = await client`SELECT current_database() AS name, inet_server_addr()::text AS host, inet_server_port() AS port`;
    console.log(`[database-rollback] ${JSON.stringify({ mode: values.apply ? 'apply' : 'preview', backup: backupPath, bytes: stat.size, sha256, target })}`);
    console.warn('[database-rollback] Stop all database writers. Archived data will be replaced; objects absent from the backup are not removed. Use an empty target database for an exact replacement. Restart only with matching application code.');
    if (values.apply) {
        if (values['confirm-database'] !== target.name)
            throw new Error('--confirm-database must match the database name shown in the preview; nothing was restored');
        if (values['expected-sha256'] !== sha256)
            throw new Error('--expected-sha256 must match the backup hash shown in the preview; nothing was restored');
        const safetyBackup = await createMigrationBackup(databaseUrl, ['manual-rollback'], 'rollback');
        const currentStat = fstatSync(fd);
        if (currentStat.dev !== stat.dev || currentStat.ino !== stat.ino ||
            currentStat.mtimeMs !== stat.mtimeMs || currentStat.size !== stat.size)
            throw new Error('Backup changed during inspection; nothing was restored');
        console.log(`[database-rollback] Safety backup retained at ${JSON.stringify(safetyBackup.path)}`);
        await restore([
            '--dbname', connection.toString(), '--no-password',
            '--clean', '--if-exists', '--single-transaction', '--exit-on-error',
        ]);
        console.log('[database-rollback] Restore committed, including archived migration history. No migrations were run.');
    } else {
        console.log('[database-rollback] Preview only; no database changes or safety backups were made. Use --help for apply instructions.');
    }
} finally {
    closeSync(fd);
    await client?.close({ timeout: 5 });
}

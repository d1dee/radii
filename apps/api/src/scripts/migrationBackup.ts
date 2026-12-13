import { createHash, randomUUID } from 'node:crypto';
import {
    closeSync,
    createReadStream,
    fsyncSync,
    mkdirSync,
    openSync,
    renameSync,
    statSync,
    unlinkSync,
} from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export function getMigrationBackupDir() {
    const backupDir =
        process.env.MIGRATION_BACKUP_DIR ||
        fileURLToPath(new URL('../../../../.backup/migrations/', import.meta.url));
    if (!isAbsolute(backupDir)) {
        throw new Error(
            'MIGRATION_BACKUP_DIR must be an absolute path on persistent storage. A verified backup is required before applying pending migrations; no migrations were applied.',
        );
    }
    return backupDir;
}

export async function createMigrationBackup(
    databaseUrl: string,
    pending: string[],
    purpose: 'migration' | 'rollback' = 'migration',
) {
    // Safety backups must not shift the numbered migration backup selectors.
    const backupDir = purpose === 'rollback'
        ? join(getMigrationBackupDir(), 'rollbacks')
        : getMigrationBackupDir();
    const startedAt = new Date();
    const backupName = `radii-before-${purpose}-${startedAt.toISOString().replace(/[:.]/g, '-')}-${randomUUID()}.dump`;
    const backupPath = join(backupDir, backupName);
    const partialPath = `${backupPath}.partial`;
    // Keep the database password out of command-line arguments and backup logs.
    const connection = new URL(databaseUrl);
    const password =
        connection.searchParams.get('password') ??
        decodeURIComponent(connection.password);
    connection.password = '';
    connection.searchParams.delete('password');
    const backupEnv = {
        ...process.env,
        DATABASE_URL: undefined,
        PGPASSWORD: password || process.env.PGPASSWORD,
        PGCONNECT_TIMEOUT: '15',
    };
    async function runBackupCommand(
        command: string[],
        stdout: number | 'ignore',
    ) {
        const child = Bun.spawn(command, {
            env: backupEnv,
            stdin: 'ignore',
            stdout,
            stderr: 'pipe',
        });
        const [stderr, exitCode] = await Promise.all([
            new Response(child.stderr).text(),
            child.exited,
        ]);
        if (exitCode !== 0) {
            let detail = stderr.replaceAll(
                databaseUrl,
                '[redacted database URL]',
            );
            if (password)
                detail = detail
                    .replaceAll(password, '[redacted]')
                    .replaceAll(encodeURIComponent(password), '[redacted]');
            throw new Error(
                `${command[0]} failed (exit ${exitCode}): ${detail.trim()}`,
            );
        }
    }
    console.log(
        `[database-migrations] Creating required backup: ${JSON.stringify(backupPath)}; format=PostgreSQL custom; pending=${pending.join(', ')}`,
    );
    let partialCreated = false;
    try {
        mkdirSync(backupDir, { recursive: true, mode: 0o700 });
        const fd = openSync(partialPath, 'wx', 0o600);
        partialCreated = true;
        try {
            await runBackupCommand(
                [
                    'pg_dump',
                    '--dbname',
                    connection.toString(),
                    '--no-password',
                    '--format=custom',
                ],
                fd,
            );
            fsyncSync(fd);
        } finally {
            closeSync(fd);
        }
        if (statSync(partialPath).size === 0)
            throw new Error('pg_dump produced an empty backup');
        await runBackupCommand(['pg_restore', '--list', partialPath], 'ignore');
        const hash = createHash('sha256');
        for await (const chunk of createReadStream(partialPath))
            hash.update(chunk);
        renameSync(partialPath, backupPath);
        partialCreated = false;
        const backup = {
            name: backupName,
            path: backupPath,
            bytes: statSync(backupPath).size,
            sha256: hash.digest('hex'),
            startedAt: startedAt.toISOString(),
            completedAt: new Date().toISOString(),
            durationMs: Date.now() - startedAt.getTime(),
            format: 'PostgreSQL custom',
            verification: 'pg_restore --list passed (not a test restore)',
        };
        console.log(
            `[database-migrations] Backup ready: ${JSON.stringify(backup)}`,
        );
        return backup;
    } catch (error) {
        if (partialCreated) {
            try {
                unlinkSync(partialPath);
            } catch {
                /* Preserve the original backup failure. */
            }
        }
        throw new Error(
            `Required migration backup failed at ${JSON.stringify(backupPath)}; no migrations were applied. Check storage permissions/free space, PostgreSQL client versions and backup privileges. ${error instanceof Error ? error.message : 'Unknown backup error'}`,
        );
    }
}

import {
    Alert,
    Badge,
    Button,
    Container,
    Grid,
    Group,
    Loader,
    Modal,
    Paper,
    PasswordInput,
    Stack,
    Table,
    Text,
    Title,
} from '@mantine/core';
import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { authClient } from './auth';
import { PageTableScrollContainer } from './components/PageTableScrollContainer';
import { ExpandableTableRow, RecordFields } from './RecordDetails';

type Session = NonNullable<
    Awaited<ReturnType<typeof authClient.listSessions>>['data']
>[number];

function securityError(
    error: { status?: number; code?: string },
    fallback: string,
) {
    if (error.status === 401 || error.code === 'SESSION_EXPIRED') {
        return 'Your session has expired. Sign in again to manage account security.';
    }
    if (error.status === 429)
        return 'Too many requests. Wait a moment before trying again.';
    if (error.code === 'INVALID_PASSWORD')
        return 'Your current password is incorrect.';
    if (error.code === 'SESSION_NOT_FRESH')
        return 'Sign in again before making this security change.';
    return fallback;
}

function sessionDate(value: Date | string) {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? 'Unavailable' : date.toLocaleString('en-GB', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23',
    });
}

function sessionUpdatedTime(value: Date | string) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return 'Unavailable';
    const time = date.toLocaleTimeString('en-GB', {
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
    });
    const day = date.toLocaleDateString('en-GB', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
    });
    return `${time} ${day} (last updated)`;
}

export function AccountSecurity() {
    const [currentPassword, setCurrentPassword] = useState('');
    const [newPassword, setNewPassword] = useState('');
    const [confirmation, setConfirmation] = useState('');
    const [sessions, setSessions] = useState<Session[]>([]);
    const [currentId, setCurrentId] = useState<string | null>(null);
    const [loading, setLoading] = useState(true);
    const [busy, setBusy] = useState<string | null>(null);
    const [passwordError, setPasswordError] = useState('');
    const [sessionError, setSessionError] = useState('');
    const [message, setMessage] = useState('');
    const [revokeTarget, setRevokeTarget] = useState<Session | 'others' | null>(null);
    const [revokePassword, setRevokePassword] = useState('');
    const [revokeError, setRevokeError] = useState('');
    const requestVersion = useRef(0);
    const actionPending = useRef(false);

    async function refresh() {
        const version = ++requestVersion.current;
        setLoading(true);
        setSessionError('');
        try {
            const [current, listed] = await Promise.all([
                authClient.getSession({
                    query: { disableCookieCache: true },
                    fetchOptions: { cache: 'no-store' },
                }),
                authClient.listSessions({
                    fetchOptions: { cache: 'no-store' },
                }),
            ]);
            if (version !== requestVersion.current) return;
            if (current.error || listed.error) {
                setSessions([]);
                setCurrentId(null);
                setSessionError(
                    securityError(
                        current.error || listed.error || {},
                        'Sessions could not be loaded. We will retry automatically.',
                    ),
                );
            } else if (!current.data) {
                setSessions([]);
                setCurrentId(null);
                setSessionError(
                    'Your session has expired. Sign in again to manage account security.',
                );
            } else {
                setCurrentId(current.data.session.id);
                setSessions(
                    (listed.data || []).filter(
                        (session) =>
                            new Date(session.expiresAt).getTime() > Date.now(),
                    ),
                );
            }
        } catch {
            if (version === requestVersion.current) {
                setSessions([]);
                setCurrentId(null);
                setSessionError(
                    'Cannot reach the authentication service. Check your connection. We will retry automatically.',
                );
            }
        } finally {
            if (version === requestVersion.current) setLoading(false);
        }
    }

    useEffect(() => {
        void refresh();
        return () => {
            requestVersion.current++;
        };
    }, []);

    useEffect(() => {
        if (loading || busy !== null || revokeTarget !== null) return;
        const timeout = window.setTimeout(() => {
            if (!actionPending.current) void refresh();
        }, 30000);
        return () => window.clearTimeout(timeout);
    }, [loading, busy, revokeTarget]);

    async function changePassword(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (actionPending.current) return;
        setPasswordError('');
        setMessage('');
        if (!currentPassword) {
            setPasswordError('Enter your current password.');
            return;
        }
        if (newPassword.length < 12 || newPassword.length > 128) {
            setPasswordError(
                'Your new password must contain 12 to 128 characters.',
            );
            return;
        }
        if (newPassword !== confirmation) {
            setPasswordError('The new passwords do not match.');
            return;
        }
        actionPending.current = true;
        setBusy('password');
        try {
            const result = await authClient.changePassword({
                currentPassword,
                newPassword,
                revokeOtherSessions: true,
            });
            if (result.error) {
                setPasswordError(
                    securityError(
                        result.error,
                        'Password could not be changed. Check your current password and try again.',
                    ),
                );
                return;
            }
            setCurrentPassword('');
            setNewPassword('');
            setConfirmation('');
            setMessage(
                'Password changed. Other sessions have been signed out.',
            );
            // Better Auth can rotate the current session during a password change.
            await refresh();
        } catch {
            setPasswordError(
                'The password change could not be confirmed. Check your connection and sign in again if needed.',
            );
        } finally {
            actionPending.current = false;
            setBusy(null);
        }
    }

    async function revoke(session?: Session) {
        if (
            actionPending.current ||
            loading ||
            !currentId ||
            (session && session.id === currentId)
        )
            return;
        actionPending.current = true;
        setBusy(session?.id || 'others');
        setSessionError('');
        setMessage('');
        setRevokeError('');
        try {
            // Tokens are used only for Better Auth revocation, never rendered or logged.
            const result = await authClient.$fetch(
                session ? '/revoke-session' : '/revoke-other-sessions',
                {
                    method: 'POST',
                    body: session
                        ? { token: session.token, password: revokePassword }
                        : { password: revokePassword },
                },
            );
            if (!result.error) {
                setRevokeTarget(null);
                setMessage(
                    session
                        ? 'Session signed out.'
                        : 'All other sessions have been signed out.',
                );
            }
            await refresh();
            if (result.error)
                setRevokeError(
                    securityError(
                        result.error,
                        'Sessions could not be signed out. Try again.',
                    ),
                );
        } catch {
            await refresh();
            setRevokeError(
                'Sign-out could not be confirmed. Check your connection before retrying.',
            );
        } finally {
            setRevokePassword('');
            actionPending.current = false;
            setBusy(null);
        }
    }

    const otherSessions = sessions.filter(
        (session) => session.id !== currentId,
    );
    return (
        <Container size='md' maw={{ sm: 'none' }} mx={0} px={0} w='100%'>
        <Modal
            opened={revokeTarget !== null}
            onClose={() => {
                if (busy !== null) return;
                setRevokeTarget(null);
                setRevokePassword('');
                setRevokeError('');
            }}
            title='Confirm session sign-out'
            closeOnClickOutside={busy === null}
            closeOnEscape={busy === null}
            withCloseButton={busy === null}
        >
            <form onSubmit={(event) => {
                event.preventDefault();
                if (revokeTarget !== null && revokePassword) {
                    void revoke(revokeTarget === 'others' ? undefined : revokeTarget);
                }
            }}>
                <Stack>
                    <Text size='sm'>
                        Enter your current password to sign out {revokeTarget === 'others' ? 'all other sessions' : 'this session'}.
                        Your current session will stay signed in.
                    </Text>
                    {revokeError && <Alert color='red' role='alert'>{revokeError}</Alert>}
                    <PasswordInput
                        label='Current password'
                        autoComplete='current-password'
                        data-autofocus
                        required
                        maxLength={128}
                        value={revokePassword}
                        onChange={(event) => setRevokePassword(event.currentTarget.value)}
                        disabled={busy !== null}
                    />
                    <Button type='submit' color='red' loading={busy !== null} disabled={loading || !revokePassword}>
                        {revokeTarget === 'others' ? 'Sign out all other sessions' : 'Sign out session'}
                    </Button>
                </Stack>
            </form>
        </Modal>
        <Stack gap='lg' miw={0}>
            <div>
                <Title order={2} size='h3'>
                    Account security
                </Title>
                <Text size='sm' c='dimmed'>
                    Manage your password and signed-in devices.
                </Text>
            </div>
            {message && (
                <Alert color='green' role='status'>
                    {message}
                </Alert>
            )}
            <Grid gap='lg'>
            <Grid.Col span={{ base: 12, sm: 6 }} order={{ base: 2, sm: 1 }}>
            <Paper withBorder p={{ base: 'sm', sm: 'md' }}>
                <Stack gap='sm'>
                    <Title order={3} size='h4'>
                        Change password
                    </Title>
                    <Text size='sm' c='dimmed'>
                        Changing your password signs out every other session.
                        This device stays signed in.
                    </Text>
                    {passwordError && (
                        <Alert color='red' role='alert'>
                            {passwordError}
                        </Alert>
                    )}
                    <form onSubmit={changePassword}>
                        <Stack gap='xs' maw={520}>
                            <PasswordInput
                                pb='xs'
                                label='Current password'
                                autoComplete='current-password'
                                required
                                maxLength={128}
                                value={currentPassword}
                                disabled={busy !== null}
                                onChange={(event) =>
                                    setCurrentPassword(
                                        event.currentTarget.value,
                                    )
                                }
                            />
                            <PasswordInput
                                pb='xs'
                                label='New password'
                                autoComplete='new-password'
                                description='Use 12 to 128 characters and a password you do not use elsewhere.'
                                inputWrapperOrder={[
                                    'label',
                                    'input',
                                    'description',
                                    'error',
                                ]}
                                descriptionProps={{ pb: 'xs', mt: 'xs' }}
                                required
                                minLength={12}
                                maxLength={128}
                                value={newPassword}
                                disabled={busy !== null}
                                onChange={(event) =>
                                    setNewPassword(event.currentTarget.value)
                                }
                            />
                            <PasswordInput
                                pb='xs'
                                label='Confirm new password'
                                autoComplete='new-password'
                                required
                                minLength={12}
                                maxLength={128}
                                value={confirmation}
                                disabled={busy !== null}
                                onChange={(event) =>
                                    setConfirmation(event.currentTarget.value)
                                }
                            />
                            <Group>
                                <Button
                                    type='submit'
                                    loading={busy === 'password'}
                                    disabled={busy !== null}
                                >
                                    Change password
                                </Button>
                            </Group>
                        </Stack>
                    </form>
                </Stack>
            </Paper>
            </Grid.Col>
            <Grid.Col span={{ base: 12, sm: 6 }} order={{ base: 1, sm: 2 }} miw={0}>
            <Paper withBorder p={{ base: 'sm', sm: 'md' }} miw={0}>
                <Stack gap='sm' miw={0}>
                    <Group justify='space-between' wrap='wrap'>
                        <Title order={3} size='h4'>
                            Active sessions
                        </Title>
                        <Group gap='xs' wrap='wrap'>
                            <Button
                                color='red'
                                variant='light'
                                size='xs'
                                loading={busy === 'others'}
                                disabled={
                                    busy !== null ||
                                    loading ||
                                    !currentId ||
                                    !otherSessions.length
                                }
                                onClick={() => setRevokeTarget('others')}
                            >
                                Sign out all other sessions
                            </Button>
                        </Group>
                    </Group>
                    <Text size='sm' c='dimmed'>
                        Review devices you recognize and sign out any others.
                        Device and IP details are reported by the connection and
                        may be unavailable. Updated time is not a complete
                        activity history. Sessions refresh automatically every 30 seconds.
                    </Text>
                    {sessionError && (
                        <Alert color='red' role='alert'>
                            {sessionError}
                        </Alert>
                    )}
                    {loading && !sessions.length ? (
                        <Group role='status'>
                            <Loader size='sm' />
                            <Text size='sm'>Loading sessions...</Text>
                        </Group>
                    ) : sessions.length ? (
                        <PageTableScrollContainer
                            minWidth={0}
                            w='100%'
                            role='region'
                            aria-label='Active sessions'
                            tabIndex={0}
                        >
                            <Table
                                withRowBorders
                                highlightOnHover
                                layout='fixed'
                                styles={{
                                    th: { whiteSpace: 'normal', overflowWrap: 'anywhere' },
                                    td: { whiteSpace: 'normal', overflowWrap: 'anywhere' },
                                }}
                            >
                                <Table.Thead>
                                    <Table.Tr>
                                        <Table.Th w='30%'>Device / browser</Table.Th>
                                        <Table.Th w='22%'>IP address</Table.Th>
                                        <Table.Th w='28%'>Session details</Table.Th>
                                        <Table.Th w='20%'>Action</Table.Th>
                                    </Table.Tr>
                                </Table.Thead>
                                <Table.Tbody>
                                    {sessions.map((session) => (
                                        <ExpandableTableRow
                                            key={session.id}
                                            id={`session-${session.id}`}
                                            title='Session details'
                                            colSpan={4}
                                            showDetailsControl={false}
                                            details={
                                                <RecordFields
                                                    columns={2}
                                                    fields={[
                                                        [
                                                            'Device / browser',
                                                            session.userAgent,
                                                        ],
                                                        [
                                                            'IP address',
                                                            session.ipAddress,
                                                        ],
                                                        [
                                                            'Signed in',
                                                            sessionDate(
                                                                session.createdAt,
                                                            ),
                                                        ],
                                                        [
                                                            'Expires',
                                                            sessionDate(
                                                                session.expiresAt,
                                                            ),
                                                        ],
                                                        [
                                                            'Session',
                                                            session.id ===
                                                            currentId
                                                                ? 'Current session'
                                                                : 'Other signed-in session',
                                                        ],
                                                    ]}
                                                />
                                            }
                                            actions={
                                                <Table.Td
                                                    onClick={(event) =>
                                                        event.stopPropagation()
                                                    }
                                                >
                                                    {session.id === currentId ? (
                                                        <Text size='sm' c='dimmed'>
                                                            This device
                                                        </Text>
                                                    ) : (
                                                        <Button
                                                            size='xs'
                                                            color='red'
                                                            variant='light'
                                                            maw='100%'
                                                            h='auto'
                                                            py={6}
                                                            px={6}
                                                            styles={{ label: { whiteSpace: 'normal' } }}
                                                            loading={
                                                                busy === session.id
                                                            }
                                                            disabled={
                                                                busy !== null ||
                                                                !currentId
                                                            }
                                                            onClick={() =>
                                                                setRevokeTarget(session)
                                                            }
                                                            aria-label={`Sign out session from ${session.ipAddress || 'unknown IP address'}`}
                                                        >
                                                            Sign out
                                                        </Button>
                                                    )}
                                                </Table.Td>
                                            }
                                        >
                                            <Table.Td maw={320}>
                                                <Text
                                                    size='sm'
                                                    maw='100%'
                                                    truncate='end'
                                                    title={session.userAgent || 'Unknown device / browser'}
                                                >
                                                    {session.userAgent ||
                                                        'Unknown device / browser'}
                                                </Text>
                                            </Table.Td>
                                            <Table.Td>
                                                <Text size='sm'>
                                                    {session.ipAddress ||
                                                        'Unavailable'}
                                                </Text>
                                            </Table.Td>
                                            <Table.Td>
                                                {session.id === currentId ? (
                                                    <Badge color='green' size='sm' maw='100%'>
                                                        Current session
                                                    </Badge>
                                                ) : (
                                                    <Text size='xs'>
                                                        {sessionUpdatedTime(
                                                            session.updatedAt,
                                                        )}
                                                    </Text>
                                                )}
                                            </Table.Td>
                                        </ExpandableTableRow>
                                    ))}
                                </Table.Tbody>
                            </Table>
                        </PageTableScrollContainer>
                    ) : !sessionError ? (
                        <Text size='sm' c='dimmed'>
                            No active sessions to show. Sessions refresh automatically.
                        </Text>
                    ) : null}
                </Stack>
            </Paper>
            </Grid.Col>
            </Grid>
        </Stack>
        </Container>
    );
}

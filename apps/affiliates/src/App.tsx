import {
    Alert,
    Anchor,
    Button,
    Group,
    Loader,
    Paper,
    Select,
    Stack,
    Text,
    ThemeIcon,
    Title,
} from '@mantine/core';
import { lazy, Suspense, useEffect, useState } from 'react';
import { MdLockOutline, MdRefresh, MdWifiOff } from 'react-icons/md';
import {
    canManageAffiliate,
    PortalError,
    request,
    type Membership,
} from './api';
import { authClient } from './auth';
import { AuthPage } from './AuthPage';
import { PageLayout } from './components/PageLayout';
import {
    accountViews,
    PortalLayout,
    type AccountView,
} from './components/PortalLayout';
const AccountSecurity = lazy(() =>
    import('./AccountSecurity').then((module) => ({
        default: module.AccountSecurity,
    })),
);
const Dashboard = lazy(() =>
    import('./Dashboard').then((module) => ({ default: module.Dashboard })),
);

export default function App() {
    const {
        data: session,
        isPending,
        isRefetching,
        error: sessionError,
        refetch: refetchSession,
    } = authClient.useSession();
    const [logoutError, setLogoutError] = useState('');
    const [loggingOut, setLoggingOut] = useState(false);
    const [hasAccount, setHasAccount] = useState(false);
    const [view, setView] = useState<AccountView>(
        () =>
            accountViews.find(
                (item) => `#${item.value}` === window.location.hash,
            )?.value || 'overview',
    );
    useEffect(() => {
        const updateView = () =>
            setView(
                accountViews.find(
                    (item) => `#${item.value}` === window.location.hash,
                )?.value || 'overview',
            );
        window.addEventListener('hashchange', updateView);
        return () => window.removeEventListener('hashchange', updateView);
    }, []);
    const path = window.location.pathname.replace(/\/$/, '') || '/';
    const authMode = [
        'login',
        'register',
        'verify-email',
        'forgot-password',
        'reset-password',
    ].find((mode) => path === `/${mode}`) as
        | 'login'
        | 'register'
        | 'verify-email'
        | 'forgot-password'
        | 'reset-password'
        | undefined;
    const sessionMissing =
        !session && (!sessionError || sessionError.status === 401);
    useEffect(() => {
        if (!isPending && sessionMissing && !authMode) {
            window.location.replace('/login');
        }
    }, [isPending, sessionMissing, authMode]);
    useEffect(() => {
        if (
            !sessionError ||
            sessionMissing ||
            isPending ||
            isRefetching ||
            authMode
        ) return;
        const timeout = window.setTimeout(() => {
            void refetchSession();
        }, 5000);
        return () => window.clearTimeout(timeout);
    }, [
        sessionError,
        sessionMissing,
        isPending,
        isRefetching,
        authMode,
        refetchSession,
    ]);
    async function logout() {
        setLoggingOut(true);
        setLogoutError('');
        try {
            const result = await authClient.signOut();
            if (result.error) throw new Error('Sign out failed. Please retry.');
            window.location.assign('/login');
        } catch {
            setLogoutError(
                'Could not sign out. Check your connection and retry.',
            );
        } finally {
            setLoggingOut(false);
        }
    }
    return (
        <PortalLayout
            user={session?.user}
            hasAccount={
                hasAccount &&
                !!session?.user.emailVerified &&
                !authMode &&
                !sessionError
            }
            view={view}
            onView={setView}
            onLogout={() => void logout()}
            loggingOut={loggingOut}
            standalone={
                !!session?.user.emailVerified &&
                !authMode &&
                !hasAccount &&
                !sessionError
            }
        >
            {logoutError && (
                <Alert mb='md' color='red' role='alert'>
                    {logoutError}
                </Alert>
            )}
            {authMode ? (
                <AuthPage
                    key={authMode}
                    mode={authMode}
                    initialEmail={
                        session?.user.email ||
                        new URLSearchParams(window.location.search).get(
                            'email',
                        ) ||
                        ''
                    }
                />
            ) : isPending ? (
                <Stack align='center' py='xl'>
                    <Loader aria-label='Checking affiliate session' />
                    <Text>Checking your affiliate session...</Text>
                </Stack>
            ) : sessionMissing ? (
                <Loader aria-label='Redirecting to sign in' />
            ) : sessionError ? (
                <section
                    className='portal-access-stage'
                    aria-labelledby='session-error-title'
                >
                    <Stack
                        className='portal-access-panel'
                        gap='xl'
                        align='flex-start'
                    >
                        <ThemeIcon
                            size={64}
                            radius='xl'
                            color='red'
                            variant='light'
                        >
                            <MdWifiOff size={30} aria-hidden />
                        </ThemeIcon>
                        <Stack gap='sm' role='alert'>
                            <Title order={1} id='session-error-title' c='red'>
                                Unable to check your session
                            </Title>
                            <Text c='dimmed' size='sm'>
                                Your account information has not been loaded. We
                                will automatically retry in a few seconds. Check
                                your connection, or sign in to continue.
                            </Text>
                        </Stack>
                        <Group gap='sm' grow wrap='nowrap' w='100%'>
                            <Button
                                size='md'
                                color='red'
                                leftSection={
                                    <MdRefresh size={18} aria-hidden />
                                }
                                loading={isRefetching}
                                onClick={() => void refetchSession()}
                            >
                                {isRefetching ? 'Retrying...' : 'Retry'}
                            </Button>
                            <Button
                                component='a'
                                href='/login'
                                size='md'
                                variant='outline'
                                color='gray'
                            >
                                Sign in
                            </Button>
                        </Group>
                    </Stack>
                </section>
            ) : !session ? (
                <Loader aria-label='Redirecting to sign in' />
            ) : !session.user.emailVerified ? (
                <Paper p='xl' withBorder>
                    <Stack>
                        <Title order={2}>Verify your email first</Title>
                        <Text>
                            Commission access requires a verified email and a
                            membership approved by your operator.
                        </Text>
                        <Anchor href='/verify-email'>Verify email</Anchor>
                    </Stack>
                </Paper>
            ) : (
                <Memberships
                    key={session.user.id}
                    userId={session.user.id}
                    email={session.user.email}
                    view={view}
                    onReady={setHasAccount}
                    onLogout={() => void logout()}
                    loggingOut={loggingOut}
                />
            )}
        </PortalLayout>
    );
}

function Memberships({
    userId,
    email,
    view,
    onReady,
    onLogout,
    loggingOut,
}: {
    userId: string;
    email: string;
    view: AccountView;
    onReady: (ready: boolean) => void;
    onLogout: () => void;
    loggingOut: boolean;
}) {
    const [memberships, setMemberships] = useState<Membership[] | null>(null);
    const [selected, setSelected] = useState<string | null>(null);
    const [error, setError] = useState<PortalError | null>(null);
    const [checking, setChecking] = useState(true);
    const [revision, setRevision] = useState(0);
    useEffect(() => {
        const controller = new AbortController();
        setChecking(true);
        request<{ items: Membership[] }>(
            '/memberships',
            undefined,
            controller.signal,
        )
            .then((data) => {
                if (controller.signal.aborted) return;
                setError(null);
                setMemberships(data.items);
                onReady(data.items.length > 0);
                setSelected((current) =>
                    data.items.some((item) => item.affiliateId === current)
                        ? current
                        : data.items[0]?.affiliateId || null,
                );
            })
            .catch((err) => {
                if (!controller.signal.aborted) {
                    onReady(false);
                    setError(
                        err instanceof PortalError
                            ? err
                            : new PortalError(
                                  'Cannot check your access. Please try again.',
                              ),
                    );
                }
            })
            .finally(() => {
                if (!controller.signal.aborted) setChecking(false);
            });
        return () => controller.abort();
    }, [revision, onReady]);
    useEffect(() => {
        if (checking || loggingOut) return;
        const timeout = window.setTimeout(() => {
            setRevision((value) => value + 1);
        }, 10000);
        return () => window.clearTimeout(timeout);
    }, [checking, loggingOut, error, memberships]);
    useEffect(() => {
        const refresh = () => {
            if (!document.hidden) setRevision((value) => value + 1);
        };
        window.addEventListener('focus', refresh);
        window.addEventListener('affiliate-access-changed', refresh);
        document.addEventListener('visibilitychange', refresh);
        return () => {
            window.removeEventListener('focus', refresh);
            window.removeEventListener('affiliate-access-changed', refresh);
            document.removeEventListener('visibilitychange', refresh);
        };
    }, []);
    if (error || memberships?.length === 0) {
        const accessRestricted =
            !error || error.status === 403 || error.status === 404;
        return (
            <section
                className='portal-access-stage'
                aria-labelledby='access-title'
            >
                <Stack
                    className='portal-access-panel'
                    gap='xl'
                    align='flex-start'
                >
                    <ThemeIcon
                        size={64}
                        radius='xl'
                        color={accessRestricted ? 'orange' : 'gray'}
                        variant='light'
                    >
                        {accessRestricted ? (
                            <MdLockOutline size={30} aria-hidden />
                        ) : (
                            <MdWifiOff size={30} aria-hidden />
                        )}
                    </ThemeIcon>
                    <Stack gap='sm' role='status' aria-live='polite'>
                        <Title order={1} id='access-title'>
                            {accessRestricted
                                ? 'Admin authorization required'
                                : 'Unable to check your access'}
                        </Title>
                        <Text c='dimmed' size='sm'>
                            {accessRestricted
                                ? 'Your affiliate portal is not available yet. Contact your admin to authorize access for your account.'
                                : error?.message}
                        </Text>
                    </Stack>
                    <div className='portal-access-details'>
                        <Text size='sm' c='dimmed'>
                            Signed in as
                        </Text>
                        <Text fw={600} className='portal-access-email'>
                            {email}
                        </Text>
                        <Text size='sm' c='dimmed' mt='sm'>
                            {accessRestricted
                                ? 'Share this email with your admin. If you previously had access, ask them to review your affiliate account and restore access.'
                                : 'Your account information has not been loaded. Check your connection and try again.'}
                        </Text>
                    </div>
                    <Group gap='sm' grow wrap='nowrap' w='100%'>
                        <Button
                            size='md'
                            loading={checking}
                            leftSection={<MdRefresh size={18} aria-hidden />}
                            onClick={() => setRevision((value) => value + 1)}
                        >
                            {checking
                                ? 'Checking access...'
                                : accessRestricted
                                  ? 'Check status'
                                  : 'Try again'}
                        </Button>
                        <Button
                            size='md'
                            variant='outline'
                            color='gray'
                            onClick={onLogout}
                            loading={loggingOut}
                        >
                            Sign out
                        </Button>
                    </Group>
                    {accessRestricted && (
                        <Text size='sm' c='dimmed'>
                            Once your admin authorizes access, your dashboard
                            will open. Authorization is checked automatically
                            every 10 seconds.
                        </Text>
                    )}
                </Stack>
            </section>
        );
    }
    if (!memberships)
        return (
            <div className='portal-access-stage'>
                <Loader aria-label='Checking approved memberships' />
            </div>
        );
    const membership = memberships.find(
        (item) => item.affiliateId === selected,
    );
    const restricted = (
        view === 'security' ? memberships : membership ? [membership] : []
    ).filter((item) => !canManageAffiliate(item));
    return (
        <Stack gap='md' className='portal-memberships'>
            {restricted.map((item) => (
                <Alert
                    key={item.affiliateId}
                    color='orange'
                    role='alert'
                    title='Affiliate portal is read-only'
                >
                    {item.name} ({item.tenantName}):{' '}
                    {item.membershipStatus === 'revoked'
                        ? 'Your admin has revoked action access.'
                        : 'Your admin has archived this affiliate account.'}{' '}
                    You can still view your records, but payout changes and all
                    withdrawal actions are disabled. Contact your admin to
                    restore access.
                </Alert>
            ))}
            {view === 'security' ? (
                <PageLayout header={null}>
                    <Suspense
                        fallback={
                            <Loader aria-label='Loading account security' />
                        }
                    >
                        <AccountSecurity />
                    </Suspense>
                </PageLayout>
            ) : (
                <>
                    {memberships.length > 1 && (
                        <Select
                            pb='xs'
                            label='Affiliate membership'
                            data={memberships.map((item) => ({
                                value: item.affiliateId,
                                label: `${item.name} (${item.tenantName})`,
                            }))}
                            value={selected}
                            allowDeselect={false}
                            onChange={setSelected}
                        />
                    )}
                    {membership && (
                        <Suspense
                            fallback={
                                <Loader aria-label='Loading accounting views' />
                            }
                        >
                            <Dashboard
                                key={`${membership.affiliateId}:${view}:${membership.membershipStatus}:${membership.affiliateStatus}`}
                                userId={userId}
                                membership={membership}
                                tab={view}
                            />
                        </Suspense>
                    )}
                </>
            )}
        </Stack>
    );
}

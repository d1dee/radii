import {
    ActionIcon,
    Alert,
    Badge,
    Box,
    Button,
    Collapse,
    CopyButton,
    Group,
    Input,
    Modal,
    Paper,
    PinInput,
    Select,
    Stack,
    Text,
    TextInput,
    Tooltip,
    UnstyledButton,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import type { PppoeClient, PppoeServiceConfig } from '@radii/shared';
import { useEffect, useRef, useState } from 'react';
import {
    AiOutlineCheck,
    AiOutlineCopy,
    AiOutlineDown,
    AiOutlineEye,
    AiOutlineEyeInvisible,
    AiOutlineInfoCircle,
    AiOutlineReload,
    AiOutlineUp,
} from 'react-icons/ai';
import { MdSettingsEthernet } from 'react-icons/md';
import {
    claimAccount,
    deauthDevice,
    rotateClientPassword,
} from '../../lib/api.ts';
import { useSession } from '../../lib/auth.ts';
import { mutationLogger } from '../../lib/logging.ts';
import {
    refreshPppoeAccounts,
    refreshPppoeQuota,
    selectPppoeAccount,
    useNasScope,
    usePppoeAccounts,
} from '../../lib/store.ts';
import { ResourceLoader } from '../LoadingDialog.tsx';
import { CurrentPackage } from '../Packages/CurrentPackage.tsx';
import classes from './PppoeAccountCard.module.css';
import { SignupRequestStatus } from './SignupRequestStatus';

// Keep line status and package details visible; router setup expands on demand.
export function PppoeAccountCard() {
    const { data: session } = useSession();
    const {
        clients,
        config,
        loading,
        selectedAccountId,
        error: accountsError,
        signupRequests,
    } = usePppoeAccounts();
    const { nasDeviceId } = useNasScope();
    const hasCurrentAccount = clients.some(
        (client) =>
            client.nasDeviceId === nasDeviceId && client.status !== 'closed',
    );
    const awaitingApproval =
        signupRequests?.some(
            (request) =>
                request.status === 'pending' &&
                request.nasDeviceId === nasDeviceId,
        ) &&
        !hasCurrentAccount;
    const [showClaim, setShowClaim] = useState(false);
    const [rotating, setRotating] = useState<string | null>(null);
    const [disconnecting, setDisconnecting] = useState<string | null>(null);
    const [expanded, setExpanded] = useState(false);
    const [chooserOpened, setChooserOpened] = useState(false);
    const [claimCode, setClaimCode] = useState('');
    const [claiming, setClaiming] = useState(false);
    const [claimError, setClaimError] = useState<string | null>(null);
    const prompted = useRef(false);

    // Approval or a network change ends the previous onboarding claim attempt.
    useEffect(() => {
        setShowClaim(false);
        setClaimCode('');
        setClaimError(null);
    }, [nasDeviceId, hasCurrentAccount]);

    // First-visit chooser when the customer has multiple service accounts.
    useEffect(() => {
        if (!loading && clients.length > 1 && !prompted.current) {
            prompted.current = true;
            setChooserOpened(true);
        }
    }, [clients.length, loading]);

    if (!session?.session) return null;

    const selected = clients.find(
        (client) => client.accountId === selectedAccountId,
    );
    const accountOptions = clients.map((client) => ({
        value: client.accountId,
        label: `${accountName(client)} · ${client.nasName || client.tenantName}`,
    }));

    const rotate = async (id: string) => {
        setRotating(id);
        try {
            const res = await rotateClientPassword(id);
            if (res.success) {
                notifications.show({
                    color: 'green',
                    title: 'Password rotated',
                    message:
                        'Sessions disconnected. Update your router with the new password.',
                });
                await refreshPppoeAccounts();
            } else {
                notifications.show({
                    color: 'red',
                    title: 'Could not rotate password',
                    message: res.message || 'Try again.',
                });
            }
        } catch (error) {
            mutationLogger.warning('Unexpected password rotation failure.', {
                operation: 'rotate-password',
                errorName: error instanceof Error ? error.name : 'UnknownError',
            });
            notifications.show({
                color: 'red',
                title: 'Could not rotate password',
                message: 'Something went wrong. Try again.',
            });
        } finally {
            setRotating(null);
        }
    };

    const disconnect = async (id: string) => {
        setDisconnecting(id);
        try {
            const client = clients.find((value) => value.accountId === id);
            const activationId = client?.activeActivation?.activationId;
            if (!activationId) return;
            const res = await deauthDevice(activationId, id);
            if (res.success) {
                notifications.show({
                    color: 'green',
                    title: 'Disconnected',
                    message: 'The session was disconnected.',
                });
                await Promise.all([
                    refreshPppoeAccounts(),
                    refreshPppoeQuota(),
                ]);
            } else {
                notifications.show({
                    color: 'red',
                    title: 'Disconnect failed',
                    message: res.message || 'Try again.',
                });
            }
        } catch (error) {
            mutationLogger.warning('Unexpected session disconnect failure.', {
                operation: 'disconnect-session',
                errorName: error instanceof Error ? error.name : 'UnknownError',
            });
            notifications.show({
                color: 'red',
                title: 'Disconnect failed',
                message: 'Could not disconnect the session. Try again.',
            });
        } finally {
            setDisconnecting(null);
        }
    };

    async function submitClaim(event: React.FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (claiming || !/^[A-Z0-9]{8}$/.test(claimCode)) return;
        setClaiming(true);
        setClaimError(null);
        try {
            const result = await claimAccount(claimCode);
            if (!result.success || !result.data) {
                setClaimError(
                    result.success
                        ? 'Could not claim the account.'
                        : result.message,
                );
                return;
            }
            setClaimCode('');
            await refreshPppoeAccounts();
            selectPppoeAccount(result.data.accountId);
            setShowClaim(false);
        } catch {
            setClaimError('Could not claim the account. Try again.');
        } finally {
            setClaiming(false);
        }
    }

    return (
        <Paper radius='lg' withBorder className={classes.card}>
            <Stack gap='md' p={{ base: 'md', sm: 'lg' }}>
                <Group justify='space-between' align='center' wrap='nowrap'>
                    <Box>
                        <Text fw={650} size='lg'>
                            Service account
                        </Text>
                        <Text size='xs' c='dimmed'>
                            Your connection, package, and router settings
                        </Text>
                    </Box>
                    <Tooltip label='Refresh service accounts'>
                        <ActionIcon
                            variant='subtle'
                            color='gray'
                            size='lg'
                            aria-label='Refresh service accounts'
                            loading={loading}
                            onClick={() => {
                                void refreshPppoeAccounts();
                                void refreshPppoeQuota();
                            }}
                        >
                            <AiOutlineReload size={18} />
                        </ActionIcon>
                    </Tooltip>
                </Group>

                {loading ? (
                    <Group justify='center' py='md'>
                        <ResourceLoader label='Loading service accounts...' />
                    </Group>
                ) : clients.length === 0 ? (
                    accountsError ? (
                        <Alert
                            color='red'
                            variant='light'
                            title='Could not load service accounts'
                        >
                            <Stack gap='sm'>
                                <Text size='sm'>{accountsError}</Text>
                                <Button
                                    size='xs'
                                    variant='light'
                                    color='red'
                                    onClick={() => void refreshPppoeAccounts()}
                                >
                                    Try again
                                </Button>
                            </Stack>
                        </Alert>
                    ) : (
                        <SignupRequestStatus
                            onUseClaim={
                                awaitingApproval && !showClaim
                                    ? () => setShowClaim(true)
                                    : undefined
                            }
                        />
                    )
                ) : (
                    <>
                        {accountsError ? (
                            <Alert
                                color='orange'
                                title='Showing saved accounts'
                            >
                                <Group justify='space-between' align='center'>
                                    <Text size='sm'>{accountsError}</Text>
                                    <Button
                                        size='xs'
                                        variant='light'
                                        color='orange'
                                        onClick={() =>
                                            void refreshPppoeAccounts()
                                        }
                                    >
                                        Retry
                                    </Button>
                                </Group>
                            </Alert>
                        ) : null}
                        {selected ? (
                            <Box
                                className={classes.connection}
                                data-status-color={accountState(selected).color}
                            >
                                <Group justify='space-between' gap='sm'>
                                    <Group
                                        wrap='nowrap'
                                        gap='sm'
                                        style={{ minWidth: 0 }}
                                    >
                                        <Box className={classes.connectionIcon}>
                                            <MdSettingsEthernet
                                                size={25}
                                                aria-hidden='true'
                                            />
                                        </Box>
                                        <Box style={{ minWidth: 0 }}>
                                            <Text
                                                fw={650}
                                                size='lg'
                                                className={classes.accountName}
                                            >
                                                {accountName(selected)}
                                            </Text>
                                            <Group gap='xs' mt={4}>
                                                <Text
                                                    size='sm'
                                                    c='dimmed'
                                                    className={
                                                        classes.accountName
                                                    }
                                                >
                                                    {selected.nasName ||
                                                        selected.tenantName}
                                                </Text>
                                                <AccountStatus
                                                    client={selected}
                                                />
                                            </Group>
                                        </Box>
                                    </Group>
                                    {selected.online &&
                                    selected.activeActivation ? (
                                        <Tooltip label='Disconnecting will interrupt internet access.'>
                                            <Button
                                                size='xs'
                                                variant='light'
                                                color='red'
                                                bd='2'
                                                loading={
                                                    disconnecting ===
                                                    selected.accountId
                                                }
                                                onClick={() =>
                                                    void disconnect(
                                                        selected.accountId,
                                                    )
                                                }
                                            >
                                                Disconnect session
                                            </Button>
                                        </Tooltip>
                                    ) : null}
                                </Group>
                            </Box>
                        ) : null}
                        {clients.length > 1 || !selected ? (
                            <Select
                                label='Switch service line'
                                pb='xs'
                                aria-label='Select PPPoE service account'
                                value={selectedAccountId}
                                onChange={(value) =>
                                    value && selectPppoeAccount(value)
                                }
                                allowDeselect={false}
                                data={accountOptions}
                                leftSection={<MdSettingsEthernet size={20} />}
                                leftSectionPointerEvents='none'
                                leftSectionWidth={40}
                                maxDropdownHeight={360}
                                renderOption={({ option, checked }) => {
                                    const client = clients.find(
                                        (value) =>
                                            value.accountId === option.value,
                                    );
                                    return client ? (
                                        <AccountOption
                                            client={client}
                                            selected={Boolean(checked)}
                                        />
                                    ) : (
                                        option.label
                                    );
                                }}
                                styles={{
                                    input: {
                                        minHeight: 44,
                                        paddingInlineStart: 40,
                                        fontWeight: 600,
                                    },
                                }}
                            />
                        ) : null}

                        {selected ? (
                            <>
                                <CurrentPackage key={selected.accountId} />
                                <UnstyledButton
                                    className={classes.detailsToggle}
                                    onClick={() => setExpanded((v) => !v)}
                                    aria-expanded={expanded}
                                    aria-controls='pppoe-account-details'
                                >
                                    <Group
                                        justify='space-between'
                                        wrap='nowrap'
                                        gap='xs'
                                    >
                                        <Box>
                                            <Text size='sm' fw={600}>
                                                Router setup
                                            </Text>
                                            <Text size='xs' c='dimmed'>
                                                Credentials and connection
                                                settings
                                            </Text>
                                        </Box>
                                        {expanded ? (
                                            <AiOutlineUp size={16} />
                                        ) : (
                                            <AiOutlineDown size={16} />
                                        )}
                                    </Group>
                                </UnstyledButton>

                                <Collapse
                                    expanded={expanded}
                                    id='pppoe-account-details'
                                >
                                    <Stack gap='md' pt='sm'>
                                        <CredentialsCard
                                            key={selected.accountId}
                                            username={selected.username}
                                            password={selected.password}
                                            passwordVisible={
                                                selected.passwordVisible
                                            }
                                            config={config}
                                        />

                                        {selected.passwordVisible ? (
                                            <Button
                                                size='xs'
                                                variant='light'
                                                color='orange'
                                                style={{
                                                    alignSelf: 'flex-start',
                                                }}
                                                loading={
                                                    rotating ===
                                                    selected.accountId
                                                }
                                                disabled={
                                                    selected.status !==
                                                        'active' ||
                                                    !selected.activeActivation
                                                }
                                                onClick={() =>
                                                    rotate(selected.accountId)
                                                }
                                            >
                                                Rotate password
                                            </Button>
                                        ) : null}
                                    </Stack>
                                </Collapse>
                            </>
                        ) : null}
                    </>
                )}
                {clients.length > 0 && awaitingApproval ? (
                    <SignupRequestStatus
                        onUseClaim={
                            !showClaim ? () => setShowClaim(true) : undefined
                        }
                    />
                ) : null}
                {!loading && !hasCurrentAccount && clients.length > 0 && !awaitingApproval ? (
                    <Button
                        variant='subtle'
                        color='gray'
                        onClick={() => setShowClaim((value) => !value)}
                        aria-expanded={showClaim}
                        aria-controls='pppoe-claim-form'
                    >
                        {showClaim
                            ? 'Cancel adding account'
                            : 'Add a service account'}
                    </Button>
                ) : null}
                {!loading &&
                !hasCurrentAccount &&
                signupRequests !== null &&
                (showClaim || (clients.length === 0 && !awaitingApproval)) ? (
                    <form
                        id='pppoe-claim-form'
                        onSubmit={submitClaim}
                        className={classes.claimForm}
                    >
                        <Stack gap='md'>
                            <Box>
                                <Text fw={600} size='sm'>
                                    {awaitingApproval
                                        ? 'Already have a claim code?'
                                        : 'Add a service account'}
                                </Text>
                                <Text size='sm' c='dimmed' mt={4}>
                                    Enter the eight-character code from your
                                    network admin.
                                </Text>
                            </Box>
                            <Input.Wrapper
                                id='admin-claim-code'
                                label='Admin claim code'
                                error={claimError}
                                classNames={{ label: classes.claimLabel }}
                                required
                            >
                                <PinInput
                                    id='admin-claim-code'
                                    ariaLabel='Admin claim code'
                                    autoFocus={showClaim}
                                    length={8}
                                    type='alphanumeric'
                                    inputMode='text'
                                    mask={false}
                                    value={claimCode}
                                    onChange={(value) => {
                                        setClaimCode(value.toUpperCase());
                                        setClaimError(null);
                                    }}
                                    error={Boolean(claimError)}
                                    gap={4}
                                    size='lg'
                                    classNames={{
                                        root: classes.claimCode,
                                        pinInput: classes.claimCell,
                                        input: classes.claimCharacter,
                                    }}
                                    getInputProps={(index) => ({
                                        'aria-label': `Claim code character ${index + 1}`,
                                    })}
                                />
                            </Input.Wrapper>
                            <Button
                                type='submit'
                                loading={claiming}
                                disabled={!/^[A-Z0-9]{8}$/.test(claimCode)}
                                className={classes.claimSubmit}
                            >
                                Claim service account
                            </Button>
                        </Stack>
                    </form>
                ) : null}
            </Stack>

            <Modal
                opened={chooserOpened}
                onClose={() => setChooserOpened(false)}
                title='Choose a service line'
                size='lg'
                centered
                radius='lg'
            >
                <Stack gap='md'>
                    <Text size='sm' c='dimmed'>
                        View packages, credentials, and sessions for this line.
                        Switch anytime.
                    </Text>
                    {clients.map((client) => (
                        <UnstyledButton
                            key={client.accountId}
                            p='sm'
                            style={(theme) => ({
                                border: `1px solid ${
                                    client.accountId === selectedAccountId
                                        ? theme.colors.grape[6]
                                        : 'var(--mantine-color-default-border)'
                                }`,
                                borderRadius: theme.radius.md,
                                background:
                                    client.accountId === selectedAccountId
                                        ? 'var(--mantine-color-grape-light)'
                                        : 'var(--mantine-color-body)',
                            })}
                            onClick={() => {
                                selectPppoeAccount(client.accountId);
                                setChooserOpened(false);
                            }}
                        >
                            <AccountOption
                                client={client}
                                selected={
                                    client.accountId === selectedAccountId
                                }
                            />
                        </UnstyledButton>
                    ))}
                </Stack>
            </Modal>
        </Paper>
    );
}

function accountName(client: PppoeClient) {
    return client.label?.trim() || client.username;
}

function accountState(client: PppoeClient) {
    if (client.online) return { color: 'green', label: 'Online' };
    if (client.status === 'suspended') {
        return { color: 'orange', label: 'Suspended' };
    }
    if (client.status === 'closed') return { color: 'red', label: 'Closed' };
    if (client.activeActivation) return { color: 'red', label: 'Offline' };
    return { color: 'orange', label: 'No package' };
}

function AccountStatus({ client }: { client: PppoeClient }) {
    const state = accountState(client);
    return (
        <Badge
            color={state.color}
            variant='light'
            size='md'
            tt='none'
            style={{ flexShrink: 0 }}
            leftSection={
                client.online ? (
                    <span className={classes.statusDot} />
                ) : undefined
            }
        >
            {state.label}
        </Badge>
    );
}

function AccountOption({
    client,
    selected,
}: {
    client: PppoeClient;
    selected: boolean;
}) {
    const packageName = client.activeActivation
        ? `${client.activeActivation.packageCategory ? `${client.activeActivation.packageCategory} · ` : ''}${client.activeActivation.packageTitle}`
        : 'No active package';

    return (
        <Group wrap='nowrap' gap='sm' w='100%' miw={0}>
            <Box
                c={client.online ? 'green.7' : 'gray.6'}
                bg={
                    client.online
                        ? 'var(--mantine-color-green-light)'
                        : 'var(--mantine-color-default-hover)'
                }
                p={8}
                style={{ borderRadius: '50%', lineHeight: 0, flexShrink: 0 }}
            >
                <MdSettingsEthernet size={18} />
            </Box>
            <Stack gap={1} style={{ flex: 1, minWidth: 0 }}>
                <Group gap={6} wrap='nowrap'>
                    <Text size='sm' fw={650} truncate>
                        {accountName(client)}
                    </Text>
                    {selected ? (
                        <AiOutlineCheck
                            size={14}
                            color='var(--mantine-color-grape-6)'
                            aria-label='Selected'
                        />
                    ) : null}
                </Group>
                <Text size='xs' c='dimmed' truncate>
                    {client.nasName || client.tenantName} · {client.username}
                </Text>
                <Text size='xs' c='dimmed' truncate title={packageName}>
                    {packageName}
                </Text>
            </Stack>
            <AccountStatus client={client} />
        </Group>
    );
}

// Dialer credentials with copy/reveal controls — the PPPoE equivalent of the
// hotspot servlet redirect hop: these values are what the customer enters
// into their router/phone PPPoE dialer.
export function CredentialsCard({
    username,
    password,
    passwordVisible,
    config,
    packageTitle,
}: {
    username: string;
    password: string | null;
    passwordVisible: boolean;
    config?: PppoeServiceConfig | null;
    packageTitle?: string;
}) {
    const [revealed, setRevealed] = useState(false);

    return (
        <Stack gap='sm' w='100%'>
            {packageTitle ? (
                <Text size='sm' fw={600}>
                    {packageTitle}
                </Text>
            ) : null}

            <TextInput
                label='PPPoE username'
                description='Identifies your service line.'
                inputWrapperOrder={['label', 'input', 'description', 'error']}
                classNames={{ input: classes.credentialInput }}
                size='md'
                pb='xs'
                value={username}
                readOnly
                rightSection={<CopyControl value={username} />}
            />

            {passwordVisible ? (
                <TextInput
                    label='PPPoE password'
                    size='md'
                    pb='xs'
                    classNames={{ input: classes.credentialInput }}
                    rightSectionWidth={76}
                    type={revealed ? 'text' : 'password'}
                    value={password ?? 'Not provisioned'}
                    readOnly
                    rightSection={
                        password ? (
                            <Group gap={4} wrap='nowrap'>
                                <Tooltip
                                    label={
                                        revealed
                                            ? 'Hide password'
                                            : 'Show password'
                                    }
                                >
                                    <ActionIcon
                                        variant='subtle'
                                        color='gray'
                                        aria-label={
                                            revealed
                                                ? 'Hide password'
                                                : 'Show password'
                                        }
                                        aria-pressed={revealed}
                                        onClick={() => setRevealed((v) => !v)}
                                    >
                                        {revealed ? (
                                            <AiOutlineEyeInvisible size={16} />
                                        ) : (
                                            <AiOutlineEye size={16} />
                                        )}
                                    </ActionIcon>
                                </Tooltip>
                                <CopyControl value={password} />
                            </Group>
                        ) : null
                    }
                />
            ) : (
                <Alert
                    color='blue'
                    variant='light'
                    icon={<AiOutlineInfoCircle size={19} />}
                    title='Password managed by your provider'
                    radius='md'
                >
                    Contact support to set up your router or change your PPPoE
                    password.
                </Alert>
            )}

            {config ? (
                <Box mt='xs'>
                    <Text size='sm' fw={600}>
                        Connection settings
                    </Text>
                    <dl className={classes.settings}>
                        <div>
                            <dt>Service name</dt>
                            <dd>{config.serviceName || 'Any service'}</dd>
                        </div>
                        <div>
                            <dt>MTU / MRU</dt>
                            <dd>
                                {config.mtu} / {config.mru}
                            </dd>
                        </div>
                        <div>
                            <dt>DNS servers</dt>
                            <dd>{config.dns.join(', ') || 'Automatic'}</dd>
                        </div>
                    </dl>
                </Box>
            ) : null}

            {passwordVisible ? (
                <Text size='xs' c='dimmed'>
                    Choose PPPoE in your router's internet settings and enter
                    these credentials to connect.
                </Text>
            ) : null}
        </Stack>
    );
}

function CopyControl({ value }: { value: string }) {
    return (
        <CopyButton value={value} timeout={2000}>
            {({ copied, copy }) => (
                <Tooltip label={copied ? 'Copied' : 'Copy'}>
                    <ActionIcon
                        variant='subtle'
                        color={copied ? 'teal' : 'gray'}
                        aria-label={copied ? 'Copied' : 'Copy to clipboard'}
                        onClick={copy}
                    >
                        {copied ? (
                            <AiOutlineCheck size={16} />
                        ) : (
                            <AiOutlineCopy size={16} />
                        )}
                    </ActionIcon>
                </Tooltip>
            )}
        </CopyButton>
    );
}

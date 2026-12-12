import {
    getAffiliatePortalAccess,
    linkAffiliatePortalAccess,
    revokeAffiliatePortalAccess,
    verifyAffiliatePayoutProfile,
    type Affiliate,
    type AffiliatePayoutProfile,
    type AffiliatePortalAccess as PortalAccess,
} from '@/lib/accountingApi';
import { formatDateTime } from '@/lib/format';
import {
    Alert,
    Badge,
    Box,
    Button,
    Card,
    Center,
    Checkbox,
    Collapse,
    Divider,
    Group,
    Loader,
    Modal,
    SimpleGrid,
    Stack,
    Text,
    Textarea,
    TextInput,
    ThemeIcon,
    Title,
    UnstyledButton,
} from '@mantine/core';
import { useEffect, useId, useState } from 'react';
import { notifications } from '@mantine/notifications';
import {
    MdAccountBalance,
    MdBlock,
    MdCheckCircle,
    MdExpandMore,
    MdManageAccounts,
    MdPhoneAndroid,
    MdSchedule,
    MdWallet,
} from 'react-icons/md';
import classes from './Accounting.module.css';

type Action =
    | { kind: 'link' }
    | { kind: 'revoke' }
    | { kind: 'verify'; profile: AffiliatePayoutProfile };

export function AffiliatePortalAccess({
    affiliate,
    section = 'portal',
    linkRequest = 0,
    onLinkRequestHandled,
    onDialogChange,
}: {
    affiliate: Affiliate;
    section?: 'portal' | 'payout';
    linkRequest?: number;
    onLinkRequestHandled?: () => void;
    onDialogChange?: (opened: boolean) => void;
}) {
    const [data, setData] = useState<PortalAccess | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [revision, setRevision] = useState(0);
    const [action, setAction] = useState<Action | null>(null);
    const [email, setEmail] = useState('');
    const [evidence, setEvidence] = useState('');
    const [confirmed, setConfirmed] = useState(false);
    const [busy, setBusy] = useState(false);
    const [actionError, setActionError] = useState('');
    const [destinationExpanded, setDestinationExpanded] = useState(false);
    const destinationDetailsId = useId();
    const dialogOpen = !!action;
    useEffect(() => {
        onDialogChange?.(dialogOpen);
        return () => onDialogChange?.(false);
    }, [dialogOpen, onDialogChange]);
    useEffect(() => {
        let cancelled = false;
        setLoading(true);
        setError('');
        let refreshing = false;
        const load = async () => {
            if (refreshing) return;
            refreshing = true;
            const result = await getAffiliatePortalAccess(affiliate.id);
            refreshing = false;
            if (cancelled) return;
            setLoading(false);
            if (!result.success || !result.data) {
                setData(null);
                setError(
                    result.success
                        ? 'The server returned no portal access details.'
                        : result.message,
                );
                return;
            }
            setError('');
            setData(result.data);
        };
        void load();
        const timer = setInterval(() => void load(), 10_000);
        return () => {
            cancelled = true;
            clearInterval(timer);
        };
    }, [affiliate.id, revision]);
    const membership = data?.membership;
    const profile = data?.payoutProfile;
    useEffect(() => {
        if (!linkRequest || loading || !data) return;
        onLinkRequestHandled?.();
        if (membership || affiliate.status !== 'active') return;
        setEmail('');
        setEvidence('');
        setConfirmed(false);
        setActionError('');
        setAction({ kind: 'link' });
    }, [
        linkRequest,
        loading,
        data,
        membership,
        affiliate.status,
        onLinkRequestHandled,
    ]);
    function open(next: Action) {
        setEmail(membership?.email ?? '');
        setEvidence('');
        setConfirmed(false);
        setActionError('');
        setAction(next);
    }
    async function submit(event: React.FormEvent) {
        event.preventDefault();
        if (!action || busy || !confirmed) return;
        setBusy(true);
        setActionError('');
        const result =
            action.kind === 'link'
                ? await linkAffiliatePortalAccess(
                      affiliate.id,
                      membership?.email ?? email.trim(),
                  )
                : action.kind === 'revoke'
                  ? await revokeAffiliatePortalAccess(affiliate.id)
                  : await verifyAffiliatePayoutProfile(
                        affiliate.id,
                        action.profile.id,
                        evidence.trim(),
                    );
        setBusy(false);
        if (!result.success || !result.data) {
            setActionError(
                result.success
                    ? 'No confirmation returned. Portal access refreshes automatically; check the current state before retrying.'
                    : result.message,
            );
            return;
        }
        notifications.show({
            color: 'green',
            message:
                action.kind === 'verify'
                    ? 'Payout destination approved. No money was transferred.'
                    : action.kind === 'revoke'
                      ? 'Portal access revoked. Financial records are retained.'
                      : membership
                        ? 'Portal access reactivated for the linked identity.'
                        : 'Registered identity linked. Portal access is active.',
        });
        setAction(null);
        setRevision((value) => value + 1);
    }
    const title =
        action?.kind === 'verify'
            ? 'Approve payout destination'
            : action?.kind === 'revoke'
              ? 'Revoke portal access'
              : membership
                ? 'Reactivate portal access'
                : 'Link registered affiliate';
    return (
        <Stack>
            {loading ? (
                <Center py='lg'>
                    <Loader aria-label='Loading portal access' />
                </Center>
            ) : error ? (
                <Alert color='red' role='alert'>
                    {error}
                    <Button
                        variant='subtle'
                        onClick={() => setRevision((value) => value + 1)}
                    >
                        Retry portal access
                    </Button>
                </Alert>
            ) : data ? (
                <>
                    {section === 'portal' && (
                        <Card withBorder padding={0}>
                            <Box p={{ base: 'md', sm: 'lg' }} w='100%'>
                                <Group
                                    justify='space-between'
                                    gap='md'
                                    align='flex-start'
                                >
                                    <Group
                                        gap='sm'
                                        wrap='nowrap'
                                        miw={0}
                                        style={{ flex: '1 1 240px' }}
                                    >
                                        <ThemeIcon
                                            size={44}
                                            radius='md'
                                            variant='light'
                                            color='blue'
                                        >
                                            <MdManageAccounts
                                                size={24}
                                                aria-hidden
                                            />
                                        </ThemeIcon>
                                        <Stack gap={2} miw={0}>
                                            <Text fw={600}>Portal access</Text>
                                            <Text
                                                size='sm'
                                                c='dimmed'
                                                style={{
                                                    overflowWrap: 'anywhere',
                                                }}
                                            >
                                                {membership
                                                    ? `${membership.name}, ${membership.email}`
                                                    : 'No registered identity linked'}
                                            </Text>
                                        </Stack>
                                    </Group>
                                    <Group gap='xs' wrap='nowrap'>
                                        <Badge
                                            variant='light'
                                            color={
                                                membership?.status === 'active'
                                                    ? 'green'
                                                    : 'orange'
                                            }
                                        >
                                            {membership?.status ?? 'Not linked'}
                                        </Badge>
                                    </Group>
                                </Group>
                            </Box>
                            <Divider />
                            <Box p={{ base: 'md', sm: 'lg' }}>
                                {membership ? (
                                    <SimpleGrid
                                        component='dl'
                                        m={0}
                                        cols={{ base: 1, sm: 2 }}
                                        spacing='lg'
                                        verticalSpacing='lg'
                                    >
                                        {[
                                            [
                                                'Registered name',
                                                membership.name,
                                            ],
                                            ['Email address', membership.email],
                                            [
                                                'Auth identity',
                                                membership.userId,
                                            ],
                                            [
                                                'Updated',
                                                formatDateTime(
                                                    membership.updatedAt,
                                                ),
                                            ],
                                        ].map(([label, value]) => (
                                            <Box key={label} miw={0}>
                                                <Text
                                                    component='dt'
                                                    size='xs'
                                                    c='dimmed'
                                                    mb={4}
                                                >
                                                    {label}
                                                </Text>
                                                <Text
                                                    component='dd'
                                                    m={0}
                                                    size='sm'
                                                    fw={500}
                                                    style={{
                                                        overflowWrap:
                                                            'anywhere',
                                                    }}
                                                >
                                                    {value}
                                                </Text>
                                            </Box>
                                        ))}
                                    </SimpleGrid>
                                ) : (
                                    <Text size='sm' c='dimmed'>
                                        No external login can access this
                                        affiliate's accounting records. Link a
                                        registered, email-verified identity to
                                        grant access.
                                    </Text>
                                )}
                                {affiliate.status === 'archived' && (
                                    <Alert color='orange' mt='md'>
                                        Archived affiliates cannot use the
                                        portal. Reactivating the accounting
                                        affiliate does not undo a separate
                                        access revocation.
                                    </Alert>
                                )}
                            </Box>
                            <Divider />
                            <Group
                                p={{ base: 'md', sm: 'lg' }}
                                justify='space-between'
                                gap='md'
                                align='center'
                            >
                                <Text
                                    size='xs'
                                    c='dimmed'
                                    style={{ flex: '1 1 260px' }}
                                >
                                    Access is permanently linked to this login.
                                    Revoking access keeps financial records and
                                    does not allow transfer to another identity.
                                </Text>
                                {membership?.status === 'active' ? (
                                    <Button
                                        color='red'
                                        variant='light'
                                        onClick={() => open({ kind: 'revoke' })}
                                    >
                                        Revoke portal access
                                    </Button>
                                ) : membership ? (
                                    <Button
                                        disabled={affiliate.status !== 'active'}
                                        onClick={() => open({ kind: 'link' })}
                                    >
                                        Reactivate portal access
                                    </Button>
                                ) : (
                                    <Button
                                        disabled={affiliate.status !== 'active'}
                                        onClick={() => open({ kind: 'link' })}
                                    >
                                        Link registered affiliate
                                    </Button>
                                )}
                            </Group>
                        </Card>
                    )}
                    {section === 'payout' && (
                        <Card withBorder padding={0}>
                            {profile ? (
                                <>
                                    <UnstyledButton
                                        p={{ base: 'md', sm: 'lg' }}
                                        w='100%'
                                        aria-expanded={destinationExpanded}
                                        aria-controls={destinationDetailsId}
                                        onClick={() =>
                                            setDestinationExpanded(
                                                (value) => !value,
                                            )
                                        }
                                    >
                                        <Group
                                            justify='space-between'
                                            gap='md'
                                            align='flex-start'
                                        >
                                            <Group
                                                gap='sm'
                                                wrap='nowrap'
                                                miw={0}
                                                style={{ flex: '1 1 240px' }}
                                            >
                                                <ThemeIcon
                                                    size={44}
                                                    radius='md'
                                                    variant='light'
                                                    color='blue'
                                                >
                                                    {profile.method ===
                                                    'mpesa' ? (
                                                        <MdPhoneAndroid
                                                            size={24}
                                                            aria-hidden
                                                        />
                                                    ) : (
                                                        <MdAccountBalance
                                                            size={24}
                                                            aria-hidden
                                                        />
                                                    )}
                                                </ThemeIcon>
                                                <Stack gap={2} miw={0}>
                                                    <Text fw={600}>
                                                        {profile.method ===
                                                        'mpesa'
                                                            ? 'M-Pesa'
                                                            : 'Bank transfer'}
                                                    </Text>
                                                    <Text
                                                        size='sm'
                                                        c='dimmed'
                                                        style={{
                                                            overflowWrap:
                                                                'anywhere',
                                                        }}
                                                    >
                                                        {profile.accountName},{' '}
                                                        {profile.destination}
                                                    </Text>
                                                </Stack>
                                            </Group>
                                            <Group gap='xs' wrap='nowrap'>
                                                <Badge
                                                    variant='light'
                                                    color={
                                                        profile.verifiedAt
                                                            ? 'green'
                                                            : 'orange'
                                                    }
                                                    leftSection={
                                                        profile.verifiedAt ? (
                                                            <MdCheckCircle
                                                                size={14}
                                                                aria-hidden
                                                            />
                                                        ) : (
                                                            <MdSchedule
                                                                size={14}
                                                                aria-hidden
                                                            />
                                                        )
                                                    }
                                                >
                                                    {profile.verifiedAt
                                                        ? 'Verified by operator'
                                                        : 'Awaiting verification'}
                                                </Badge>
                                                <MdExpandMore
                                                    size={22}
                                                    aria-hidden
                                                    style={{
                                                        transform:
                                                            destinationExpanded
                                                                ? 'rotate(180deg)'
                                                                : undefined,
                                                        flexShrink: 0,
                                                    }}
                                                />
                                            </Group>
                                        </Group>
                                    </UnstyledButton>
                                    <Collapse
                                        expanded={destinationExpanded}
                                        id={destinationDetailsId}
                                    >
                                        <Divider />
                                        <Box p={{ base: 'md', sm: 'lg' }}>
                                            <SimpleGrid
                                                component='dl'
                                                m={0}
                                                cols={{ base: 1, sm: 2 }}
                                                spacing='lg'
                                                verticalSpacing='lg'
                                            >
                                                {[
                                                    [
                                                        'Account holder',
                                                        profile.accountName,
                                                    ],
                                                    [
                                                        profile.method ===
                                                        'mpesa'
                                                            ? 'Phone number'
                                                            : 'Bank account',
                                                        profile.destination,
                                                    ],
                                                    [
                                                        'Submitted',
                                                        formatDateTime(
                                                            profile.createdAt,
                                                        ),
                                                    ],
                                                    [
                                                        'Verification',
                                                        profile.verifiedAt
                                                            ? `Verified ${formatDateTime(profile.verifiedAt)} by ${profile.verifiedByName?.trim() || 'Administrator no longer available'}`
                                                            : 'Waiting for operator approval',
                                                    ],
                                                    ['Version', profile.id],
                                                    ...(profile.verifiedAt
                                                        ? [
                                                              [
                                                                  'Verification evidence',
                                                                  profile.verificationEvidence,
                                                              ],
                                                          ]
                                                        : []),
                                                ].map(([label, value]) => (
                                                    <Box key={label} miw={0}>
                                                        <Text
                                                            component='dt'
                                                            size='xs'
                                                            c='dimmed'
                                                            mb={4}
                                                        >
                                                            {label}
                                                        </Text>
                                                        <Text
                                                            component='dd'
                                                            m={0}
                                                            size='sm'
                                                            fw={500}
                                                            style={{
                                                                overflowWrap:
                                                                    'anywhere',
                                                                whiteSpace:
                                                                    'pre-wrap',
                                                            }}
                                                        >
                                                            {value}
                                                        </Text>
                                                    </Box>
                                                ))}
                                            </SimpleGrid>
                                        </Box>
                                    </Collapse>
                                </>
                            ) : (
                                <Stack
                                    align='center'
                                    gap='sm'
                                    py='xl'
                                    px='lg'
                                    ta='center'
                                >
                                    <ThemeIcon
                                        size={56}
                                        radius='md'
                                        variant='light'
                                        color='blue'
                                    >
                                        <MdWallet size={28} aria-hidden />
                                    </ThemeIcon>
                                    <Title order={4}>
                                        No payout destination submitted
                                    </Title>
                                    <Text size='sm' c='dimmed' maw={360}>
                                        The linked affiliate must submit an
                                        M-Pesa number or bank account in the
                                        portal before it can be approved.
                                    </Text>
                                </Stack>
                            )}
                            <Collapse
                                expanded={!profile || destinationExpanded}
                            >
                                <Divider />
                                <Group
                                    p={{ base: 'md', sm: 'lg' }}
                                    justify='space-between'
                                    gap='md'
                                    align='center'
                                >
                                    <Text
                                        size='xs'
                                        c='dimmed'
                                        style={{ flex: '1 1 260px' }}
                                    >
                                        Verification applies only to this exact
                                        version. Changes require fresh
                                        verification. Existing withdrawals keep
                                        their original destination. Approval
                                        never transfers funds.
                                    </Text>
                                    {profile && !profile.verifiedAt && (
                                        <Button
                                            disabled={
                                                membership?.status !==
                                                    'active' ||
                                                affiliate.status !== 'active'
                                            }
                                            onClick={() =>
                                                open({
                                                    kind: 'verify',
                                                    profile,
                                                })
                                            }
                                        >
                                            Approve destination
                                        </Button>
                                    )}
                                </Group>
                            </Collapse>
                        </Card>
                    )}
                </>
            ) : null}
            <Modal
                opened={!!action}
                onClose={() => !busy && setAction(null)}
                title={
                    action?.kind === 'verify' ? (
                        <Stack gap={2}>
                            <Text fw={600}>{title}</Text>
                            <Text size='xs' c='dimmed'>
                                Review the account before enabling withdrawals
                            </Text>
                        </Stack>
                    ) : action?.kind === 'revoke' ? (
                        <Group gap='sm' wrap='nowrap'>
                            <ThemeIcon
                                size={38}
                                radius='md'
                                variant='light'
                                color='red'
                            >
                                <MdBlock size={22} aria-hidden />
                            </ThemeIcon>
                            <Stack gap={2}>
                                <Text fw={600}>{title}</Text>
                                <Text size='xs' c='dimmed'>
                                    Remove access, not financial records
                                </Text>
                            </Stack>
                        </Group>
                    ) : (
                        <Group gap='sm' wrap='nowrap'>
                            <ThemeIcon
                                size={38}
                                radius='md'
                                variant='light'
                                color='blue'
                            >
                                <MdManageAccounts size={22} aria-hidden />
                            </ThemeIcon>
                            <Stack gap={2}>
                                <Text fw={600}>{title}</Text>
                                <Text size='xs' c='dimmed'>
                                    {membership
                                        ? 'Restore access for the linked identity'
                                        : 'Grant access to a registered identity'}
                                </Text>
                            </Stack>
                        </Group>
                    )
                }
                size='lg'
                closeOnClickOutside={!busy}
                closeOnEscape={!busy}
            >
                <form onSubmit={submit}>
                    <Stack>
                        {actionError && (
                            <Alert color='red' role='alert'>
                                {actionError}
                            </Alert>
                        )}
                        {action?.kind === 'link' ? (
                            <>
                                {membership ? (
                                    <Card withBorder radius='md' padding='md'>
                                        <Group
                                            gap='sm'
                                            wrap='nowrap'
                                            align='flex-start'
                                        >
                                            <ThemeIcon
                                                size={40}
                                                radius='md'
                                                variant='light'
                                                color='gray'
                                            >
                                                <MdManageAccounts
                                                    size={24}
                                                    aria-hidden
                                                />
                                            </ThemeIcon>
                                            <Stack gap={3} miw={0}>
                                                <Text
                                                    fw={600}
                                                    style={{
                                                        overflowWrap:
                                                            'anywhere',
                                                    }}
                                                >
                                                    {membership.name}
                                                </Text>
                                                <Text
                                                    size='sm'
                                                    style={{
                                                        overflowWrap:
                                                            'anywhere',
                                                    }}
                                                >
                                                    {membership.email}
                                                </Text>
                                                <Text
                                                    size='xs'
                                                    c='dimmed'
                                                    style={{
                                                        overflowWrap:
                                                            'anywhere',
                                                    }}
                                                >
                                                    Access to {affiliate.name}
                                                </Text>
                                            </Stack>
                                        </Group>
                                    </Card>
                                ) : (
                                    <TextInput
                                        pb='xs'
                                        label='Verified registered email'
                                        description='Confirm the email directly with the intended affiliate before granting access.'
                                        descriptionProps={{ mb: 'xs' }}
                                        type='email'
                                        required
                                        maxLength={254}
                                        value={email}
                                        disabled={busy || !!membership}
                                        onChange={(event) =>
                                            setEmail(event.currentTarget.value)
                                        }
                                    />
                                )}
                                <SimpleGrid
                                    cols={{ base: 1, sm: 2 }}
                                    spacing='lg'
                                    py='xs'
                                >
                                    <Stack gap='xs'>
                                        <Group gap='xs' wrap='nowrap'>
                                            <MdCheckCircle
                                                size={18}
                                                aria-hidden
                                            />
                                            <Text size='sm' fw={600}>
                                                {membership
                                                    ? 'Portal access resumes'
                                                    : 'Portal access begins'}
                                            </Text>
                                        </Group>
                                        <Text size='sm' c='dimmed'>
                                            This identity can view statements
                                            and submit withdrawal requests for
                                            this affiliate. Payments still
                                            require separate processing.
                                        </Text>
                                    </Stack>
                                    <Stack gap='xs'>
                                        <Group gap='xs' wrap='nowrap'>
                                            <MdManageAccounts
                                                size={18}
                                                aria-hidden
                                            />
                                            <Text size='sm' fw={600}>
                                                Linked to one identity
                                            </Text>
                                        </Group>
                                        <Text size='sm' c='dimmed'>
                                            The login must be registered and
                                            email-verified. Access cannot be
                                            transferred to a different identity.
                                        </Text>
                                    </Stack>
                                </SimpleGrid>
                                <Text size='xs' c='dimmed'>
                                    Confirm this identity belongs to the
                                    intended affiliate before granting access.
                                    Existing financial records remain unchanged.
                                </Text>
                            </>
                        ) : action?.kind === 'revoke' ? (
                            <>
                                <Card withBorder radius='md' padding='md'>
                                    <Group
                                        gap='sm'
                                        wrap='nowrap'
                                        align='flex-start'
                                    >
                                        <ThemeIcon
                                            size={40}
                                            radius='md'
                                            variant='light'
                                            color='gray'
                                        >
                                            <MdManageAccounts
                                                size={24}
                                                aria-hidden
                                            />
                                        </ThemeIcon>
                                        <Stack gap={3} miw={0}>
                                            <Text
                                                fw={600}
                                                style={{
                                                    overflowWrap: 'anywhere',
                                                }}
                                            >
                                                {membership?.name}
                                            </Text>
                                            <Text
                                                size='sm'
                                                style={{
                                                    overflowWrap: 'anywhere',
                                                }}
                                            >
                                                {membership?.email}
                                            </Text>
                                            <Text
                                                size='xs'
                                                c='dimmed'
                                                style={{
                                                    overflowWrap: 'anywhere',
                                                }}
                                            >
                                                Access to {affiliate.name}
                                            </Text>
                                        </Stack>
                                    </Group>
                                </Card>
                                <SimpleGrid
                                    cols={{ base: 1, sm: 2 }}
                                    spacing='lg'
                                    py='xs'
                                >
                                    <Stack gap='xs'>
                                        <Group gap='xs' wrap='nowrap'>
                                            <MdBlock size={18} aria-hidden />
                                            <Text size='sm' fw={600}>
                                                Portal access stops
                                            </Text>
                                        </Group>
                                        <Text size='sm' c='dimmed'>
                                            This identity will no longer be able
                                            to view statements or submit
                                            withdrawal requests for this
                                            affiliate.
                                        </Text>
                                    </Stack>
                                    <Stack gap='xs'>
                                        <Group gap='xs' wrap='nowrap'>
                                            <MdCheckCircle
                                                size={18}
                                                aria-hidden
                                            />
                                            <Text size='sm' fw={600}>
                                                Financial records stay
                                            </Text>
                                        </Group>
                                        <Text size='sm' c='dimmed'>
                                            Earnings, balances, agreements,
                                            reservations and audit history are
                                            retained. Admins can still process
                                            withdrawals.
                                        </Text>
                                    </Stack>
                                </SimpleGrid>
                                <Text size='xs' c='dimmed'>
                                    Access can be reactivated for this same
                                    identity later. Revocation does not allow
                                    linking a different login.
                                </Text>
                            </>
                        ) : action?.kind === 'verify' ? (
                            <>
                                <Card withBorder padding={0} radius='md'>
                                    <Stack
                                        p={{ base: 'md', sm: 'lg' }}
                                        gap='md'
                                    >
                                        <Group
                                            justify='space-between'
                                            align='flex-start'
                                        >
                                            <Group gap='xs'>
                                                <ThemeIcon
                                                    variant='transparent'
                                                    color='dimmed'
                                                    size={22}
                                                >
                                                    {action.profile.method ===
                                                    'mpesa' ? (
                                                        <MdPhoneAndroid
                                                            size={22}
                                                            aria-hidden
                                                        />
                                                    ) : (
                                                        <MdAccountBalance
                                                            size={22}
                                                            aria-hidden
                                                        />
                                                    )}
                                                </ThemeIcon>
                                                <Text size='sm' fw={500}>
                                                    {action.profile.method ===
                                                    'mpesa'
                                                        ? 'M-Pesa'
                                                        : 'Bank transfer'}
                                                </Text>
                                            </Group>
                                            <Badge
                                                variant='light'
                                                color='orange'
                                            >
                                                Awaiting verification
                                            </Badge>
                                        </Group>
                                        <Box>
                                            <Text size='xs' c='dimmed' mb={4}>
                                                {action.profile.method ===
                                                'mpesa'
                                                    ? 'Phone number'
                                                    : 'Bank account'}
                                            </Text>
                                            <Text
                                                className={
                                                    classes.approvalDestination
                                                }
                                            >
                                                {action.profile.destination}
                                            </Text>
                                        </Box>
                                        <SimpleGrid
                                            cols={{ base: 1, xs: 2 }}
                                            component='dl'
                                            m={0}
                                            spacing='md'
                                        >
                                            <Box miw={0}>
                                                <Text
                                                    component='dt'
                                                    size='xs'
                                                    c='dimmed'
                                                    mb={4}
                                                >
                                                    Account holder
                                                </Text>
                                                <Text
                                                    component='dd'
                                                    m={0}
                                                    fw={500}
                                                    size='sm'
                                                    style={{
                                                        overflowWrap:
                                                            'anywhere',
                                                    }}
                                                >
                                                    {action.profile.accountName}
                                                </Text>
                                            </Box>
                                            <Box>
                                                <Text
                                                    component='dt'
                                                    size='xs'
                                                    c='dimmed'
                                                    mb={4}
                                                >
                                                    Submitted
                                                </Text>
                                                <Text
                                                    component='dd'
                                                    m={0}
                                                    size='sm'
                                                >
                                                    {formatDateTime(
                                                        action.profile
                                                            .createdAt,
                                                    )}
                                                </Text>
                                            </Box>
                                        </SimpleGrid>
                                    </Stack>
                                    <Divider />
                                    <Box px={{ base: 'md', sm: 'lg' }} py='sm'>
                                        <Text
                                            size='xs'
                                            c='dimmed'
                                            style={{ overflowWrap: 'anywhere' }}
                                        >
                                            Destination version:{' '}
                                            {action.profile.id}
                                        </Text>
                                    </Box>
                                </Card>

                                <Textarea
                                    label='Verification evidence (optional)'
                                    description='Note how you confirmed account ownership. Never include passwords, PINs or OTPs.'
                                    descriptionProps={{ mb: 'xs' }}
                                    placeholder='Describe the verification method and supporting reference'
                                    maxLength={2000}
                                    minRows={4}
                                    value={evidence}
                                    disabled={busy}
                                    onChange={(event) =>
                                        setEvidence(event.currentTarget.value)
                                    }
                                />
                            </>
                        ) : null}
                        <Checkbox
                            className={classes.approvalConfirmation}
                            pb='xs'
                            label={
                                action?.kind === 'verify'
                                    ? 'I independently verified this exact payout destination.'
                                    : action?.kind === 'revoke'
                                      ? 'I confirm revoking portal access for this identity.'
                                      : 'I confirmed this registered identity belongs to the intended affiliate.'
                            }
                            checked={confirmed}
                            disabled={busy}
                            onChange={(event) =>
                                setConfirmed(event.currentTarget.checked)
                            }
                        />
                        <Divider />
                        <Group
                            justify='flex-end'
                            className={classes.approvalActions}
                        >
                            <Button
                                variant='default'
                                disabled={busy}
                                onClick={() => setAction(null)}
                            >
                                Cancel
                            </Button>
                            <Button
                                type='submit'
                                color={
                                    action?.kind === 'revoke'
                                        ? 'red'
                                        : undefined
                                }
                                loading={busy}
                                disabled={!confirmed}
                            >
                                {title}
                            </Button>
                        </Group>
                    </Stack>
                </form>
            </Modal>
        </Stack>
    );
}

import {
    ActionIcon,
    Alert,
    Badge,
    Button,
    Card,
    Center,
    Checkbox,
    CopyButton,
    Flex,
    FocusTrap,
    Group,
    Modal,
    SegmentedControl,
    Select,
    SimpleGrid,
    Stack,
    Table,
    Text,
    Textarea,
    TextInput,
    Title,
    UnstyledButton,
    VisuallyHidden,
} from '@mantine/core';
import { useDebouncedValue } from '@mantine/hooks';
import { notifications } from '@mantine/notifications';
import { PhoneNumberInput } from '@radii/ui';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
    MdAdd,
    MdBlock,
    MdCheck,
    MdCheckCircle,
    MdContentCopy,
    MdEdit,
    MdFlag,
    MdPeople,
    MdSearch,
    MdSpeed,
} from 'react-icons/md';

import { AccountingEmptyState } from '@/components/Accounting/AccountingTable';
import { PageLayout } from '@/components/Layout/PageLayout';
import { ResourceLoader } from '@/components/Layout/LoadingContent';
import { PageTableScrollContainer } from '@/components/PageTableScrollContainer';
import { SessionAdjustmentControls } from '@/components/Sessions/SessionAdjustmentControls';
import {
    SortableTableHeader,
    type SortDirection,
} from '@/components/SortableTableHeader';
import { TableFilters } from '@/components/TableFilters';
import { TablePagination } from '@/components/TablePagination';
import { UserDetailsDrawer } from '@/components/Users/UserDetailsDrawer';
import {
    addUserFlag,
    banUser,
    getAdminUsers,
    getAdminSession,
    getUserActivations,
    getAllNasDevices,
    getPppoeAccount,
    getPendingPppoeSignups,
    migratePppoeAccountNas,
    provisionPppoeAccount,
    setUserTag,
    unbanUser,
    type AdminUserList,
    type AdminSessionDetail,
    type SessionInfo,
    type AdminUserRow,
    type AdminUserSortKey,
    type NasDeviceRow,
    type PackageType,
    type PppoeAccountDetail,
    type ProvisionedPppoeAccount,
    type PendingPppoeSignup,
} from '@/lib/api';
import { useAutoRefresh } from '@/lib/autoRefresh';
import { warnBackgroundFailure } from '@/lib/clientError';
import { dayjs } from '@/lib/dayjs';
import { useDrawerHistory } from '@/lib/drawerHistory';
import { formatDate, formatMoney } from '@/lib/format';
import { fuseOptionsFilter } from '@/lib/fuseOptionsFilter';
import { notifyResult } from '@/lib/notify';
import { tableRowNumber, useTablePageSize } from '@/lib/pagination';
import { useAdminSettings } from '@/lib/settings';
import { useRememberedState } from '@/lib/tableState';
import { TableRowActions } from '../components/TableRowActions';
import classes from './UsersPage.module.css';

type TypeFilter = 'all' | PackageType;

function SummaryCard({ label, value }: { label: string; value: string }) {
    return (
        <Card withBorder padding='md' radius='md'>
            <Text size='xs' c='dimmed'>
                {label}
            </Text>
            <Text
                size='lg'
                fw={700}
                mt={2}
                style={{ overflowWrap: 'anywhere' }}
            >
                {value}
            </Text>
        </Card>
    );
}

function CredentialField({
    label,
    description,
    value,
}: {
    label: string;
    description: string;
    value: string;
}) {
    return (
        <TextInput
            label={label}
            description={description}
            value={value}
            readOnly
            spellCheck={false}
            autoComplete='off'
            className={classes.credentials}
            rightSectionWidth={48}
            rightSectionPointerEvents='all'
            rightSection={
                <CopyButton value={value} timeout={1500}>
                    {({ copied, copy }) => (
                        <>
                            <ActionIcon
                                variant='subtle'
                                color={copied ? 'green' : 'gray'}
                                size={44}
                                onClick={copy}
                                aria-label={
                                    copied
                                        ? `${label} copied`
                                        : `Copy ${label.toLowerCase()}`
                                }
                            >
                                {copied ? (
                                    <MdCheck aria-hidden />
                                ) : (
                                    <MdContentCopy aria-hidden />
                                )}
                            </ActionIcon>
                            <VisuallyHidden role='status'>
                                {copied ? `${label} copied` : ''}
                            </VisuallyHidden>
                        </>
                    )}
                </CopyButton>
            }
        />
    );
}

export default function UsersPage() {
    const [searchParams, setSearchParams] = useSearchParams();
    const [signupRequests, setSignupRequests] = useState<PendingPppoeSignup[]>([]);
    const [signupError, setSignupError] = useState<string | null>(null);
    const refreshSignups = useCallback(async () => {
        const result = await getPendingPppoeSignups();
        if (result.success && result.data) {
            setSignupRequests(result.data);
            setSignupError(null);
        } else {
            setSignupError(result.success ? 'Could not load signup requests' : result.message);
        }
    }, []);
    useEffect(() => { void refreshSignups(); }, [refreshSignups]);
    useAutoRefresh(() => void refreshSignups());
    const { settings, loaded } = useAdminSettings();
    const [perPage, setPerPage] = useTablePageSize(
        settings.dashboard.perPage,
        loaded,
    );
    const [data, setData] = useState<AdminUserList | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);

    const [search, setSearch] = useRememberedState('users.search', '');
    const [debouncedSearch] = useDebouncedValue(search, 300);
    const [typeFilter, setTypeFilter] = useRememberedState<TypeFilter>(
        'users.type', 'all',
    );
    const [flaggedOnly, setFlaggedOnly] = useRememberedState(
        'users.flaggedOnly', false,
    );
    const [sortBy, setSortBy] = useRememberedState<AdminUserSortKey>(
        'users.sortBy', 'createdAt',
    );
    const [sortDirection, setSortDirection] = useRememberedState<SortDirection>(
        'users.sortDirection', 'desc',
    );
    const [page, setPage] = useState(1);
    const loadRequest = useRef(0);
    const [detailsId, setDetailsId] = useDrawerHistory();
    const [nasDevices, setNasDevices] = useState<NasDeviceRow[]>([]);
    const [provisionOpened, setProvisionOpened] = useState(false);
    const [provisionPhone, setProvisionPhone] = useState('');
    const [provisionNas, setProvisionNas] = useState<string | null>(null);
    const [provisionName, setProvisionName] = useState('');
    const [provisionLocation, setProvisionLocation] = useState('');
    const [provisionLabel, setProvisionLabel] = useState('');
    const [provisioning, setProvisioning] = useState(false);
    const [provisionError, setProvisionError] = useState<string | null>(null);
    const provisionErrorRef = useRef<HTMLDivElement>(null);
    const reviewingSignup = signupRequests.some(
        (request) =>
            request.phoneNumber === provisionPhone &&
            request.nasDeviceId === provisionNas,
    );
    const [provisioned, setProvisioned] =
        useState<ProvisionedPppoeAccount | null>(null);
    const [migrateNas, setMigrateNas] = useState<string | null>(null);
    const [migrating, setMigrating] = useState(false);
    const [detailsAccountId, setDetailsAccountId] = useState<string | null>(
        null,
    );
    const [accountDetails, setAccountDetails] =
        useState<PppoeAccountDetail | null>(null);
    const [accountDetailsLoading, setAccountDetailsLoading] = useState(false);
    const [regenerated, setRegenerated] =
        useState<ProvisionedPppoeAccount | null>(null);
    const [regenerating, setRegenerating] = useState(false);
    const [quickUser, setQuickUser] = useState<AdminUserRow | null>(null);
    const [quickModal, setQuickModal] = useState<
        'edit' | 'flag' | 'ban' | null
    >(null);
    const [quickBusy, setQuickBusy] = useState(false);
    const [tagName, setTagName] = useState('');
    const [tagLocation, setTagLocation] = useState('');
    const [flagReason, setFlagReason] = useState('');
    const [flagNote, setFlagNote] = useState('');
    const [banReason, setBanReason] = useState('');
    const [bandwidthUser, setBandwidthUser] = useState<AdminUserRow | null>(null);
    const [bandwidthSessions, setBandwidthSessions] = useState<SessionInfo[]>([]);
    const [bandwidthSessionId, setBandwidthSessionId] = useState<string | null>(
        null,
    );
    const [bandwidthDetail, setBandwidthDetail] =
        useState<AdminSessionDetail | null>(null);
    const [bandwidthError, setBandwidthError] = useState<string | null>(null);
    const [bandwidthLoading, setBandwidthLoading] = useState(false);
    const [bandwidthRevision, setBandwidthRevision] = useState(0);

    useEffect(() => {
        if (provisionError) provisionErrorRef.current?.focus();
    }, [provisionError]);

    useEffect(() => {
        if (!bandwidthUser) return;
        let ignore = false;
        setBandwidthLoading(true);
        setBandwidthSessions([]);
        setBandwidthSessionId(null);
        setBandwidthDetail(null);
        setBandwidthError(null);
        void getUserActivations(bandwidthUser.id, { perPage: 'all' }).then(
            (result) => {
                if (ignore) return;
                setBandwidthLoading(false);
                if (!result.success || !result.data) {
                    setBandwidthError(
                        result.success
                            ? 'Failed to load live sessions'
                            : result.message,
                    );
                    return;
                }
                const sessions = result.data.activations.flatMap(
                    (activation) => activation.liveSessions,
                );
                setBandwidthSessions(sessions);
                setBandwidthSessionId(sessions[0]?.radacctId ?? null);
            },
        );
        return () => {
            ignore = true;
        };
    }, [bandwidthUser]);

    useEffect(() => {
        if (!bandwidthUser || !bandwidthSessionId) return;
        let ignore = false;
        setBandwidthDetail(null);
        setBandwidthError(null);
        void getAdminSession(bandwidthSessionId).then((result) => {
            if (ignore) return;
            if (!result.success || !result.data) {
                setBandwidthError(
                    result.success
                        ? 'Failed to load session details'
                        : result.message,
                );
                return;
            }
            setBandwidthDetail(result.data);
        });
        return () => {
            ignore = true;
        };
    }, [bandwidthUser, bandwidthSessionId, bandwidthRevision]);

    useEffect(() => {
        void (async () => {
            const res = await getAllNasDevices();
            if (res.success && res.data) setNasDevices(res.data);
            else warnBackgroundFailure('load user NAS options', res);
        })();
    }, []);

    const nasOptions = nasDevices.map((device) => ({
        value: device.id,
        label: device.location
            ? `${device.name} · ${device.location}`
            : device.name,
    }));

    useEffect(() => {
        if (!detailsAccountId) {
            setAccountDetails(null);
            setRegenerated(null);
            setMigrateNas(null);
            return;
        }
        let cancelled = false;
        setAccountDetailsLoading(true);
        void (async () => {
            const res = await getPppoeAccount(detailsAccountId);
            if (cancelled) return;
            setAccountDetailsLoading(false);
            if (!res.success) {
                notifications.show({
                    color: 'red',
                    title: 'Could not load account',
                    message: res.message || 'PPPoE account not found',
                });
                setDetailsAccountId(null);
                return;
            }
            if (!res.data) {
                notifications.show({
                    color: 'red',
                    title: 'Could not load account',
                    message: 'PPPoE account not found',
                });
                setDetailsAccountId(null);
                return;
            }
            setAccountDetails(res.data);
            setMigrateNas(res.data.nasDeviceId);
        })();
        return () => {
            cancelled = true;
        };
    }, [detailsAccountId]);

    async function regenerateClaim() {
        if (!accountDetails) return;
        if (!accountDetails.nasDeviceId) {
            notifications.show({
                color: 'red',
                title: 'No network assigned',
                message:
                    'This account has no NAS device yet; migrate it to one first.',
            });
            return;
        }
        setRegenerating(true);
        const result = await provisionPppoeAccount({
            phoneNumber: accountDetails.phoneNumber,
            nasDeviceId: accountDetails.nasDeviceId,
            label: accountDetails.label ?? undefined,
        });
        setRegenerating(false);
        if (!result.success) {
            notifications.show({
                color: 'red',
                title: 'Could not regenerate credentials',
                message: result.message || 'Please try again',
            });
            return;
        }
        if (!result.data) {
            notifications.show({
                color: 'red',
                title: 'Could not regenerate credentials',
                message: 'Please try again',
            });
            return;
        }
        setRegenerated(result.data);
        notifications.show({
            color: 'green',
            title: 'Credentials regenerated',
            message: result.data.linked
                ? 'Customer linked. No claim code needed.'
                : 'Share the new credentials and claim code with the customer.',
        });
        void load(page, true);
    }

    async function submitMigrate() {
        if (!accountDetails || !migrateNas) return;
        if (migrateNas === accountDetails.nasDeviceId) return;
        setMigrating(true);
        const result = await migratePppoeAccountNas(
            accountDetails.id,
            migrateNas,
        );
        setMigrating(false);
        if (!result.success) {
            notifications.show({
                color: 'red',
                title: 'Could not migrate account',
                message: result.message || 'Please try again',
            });
            return;
        }
        notifications.show({
            color: 'green',
            title: 'Account migrated',
            message: 'The account now belongs to the selected network.',
        });
        setRegenerated(null);
        const refreshed = await getPppoeAccount(accountDetails.id);
        if (refreshed.success && refreshed.data) {
            setAccountDetails(refreshed.data);
        } else {
            warnBackgroundFailure('refresh migrated PPPoE account', refreshed);
        }
        void load(page, true);
    }

    const load = useCallback(
        async (pageToLoad: number, silent = false) => {
            const requestId = ++loadRequest.current;
            if (!silent) {
                setLoading(true);
                setError(null);
            }
            const res = await getAdminUsers({
                q: debouncedSearch.trim() || undefined,
                type: typeFilter === 'all' ? undefined : typeFilter,
                flagged: flaggedOnly || undefined,
                sortBy,
                sortDirection,
                page: pageToLoad,
                perPage,
            });
            if (requestId !== loadRequest.current) return;
            if (!silent) setLoading(false);
            if (!res.success) {
                if (silent) warnBackgroundFailure('refresh users', res);
                else setError(res.message || 'Failed to load users');
                return;
            }
            if (!res.data) {
                if (silent) warnBackgroundFailure('refresh users', res);
                else setError('Failed to load users');
                return;
            }
            setError(null);
            setData(res.data);
        },
        [
            debouncedSearch,
            typeFilter,
            flaggedOnly,
            sortBy,
            sortDirection,
            perPage,
        ],
    );

    useEffect(() => {
        setPage(1);
    }, [
        debouncedSearch,
        typeFilter,
        flaggedOnly,
        sortBy,
        sortDirection,
        perPage,
    ]);

    const handleSort = (key: AdminUserSortKey, direction: SortDirection) => {
        setSortBy(key);
        setSortDirection(direction);
    };

    useEffect(() => {
        if (!loaded) return;
        void load(page);
    }, [loaded, load, page]);

    useAutoRefresh(() => void load(page, true), loaded);

    const summary = useMemo(() => {
        const users = data?.users ?? [];
        const online = users.filter((user) => user.online).length;
        const flagged = users.filter((user) => user.flags > 0).length;
        const revenue = users.reduce(
            (sum, user) => sum + Number(user.payments.revenue),
            0,
        );

        return { online, flagged, revenue };
    }, [data]);

    function openProvision(request?: PendingPppoeSignup) {
        setProvisionPhone(request?.phoneNumber ?? '');
        setProvisionNas(
            request?.nasDeviceId ?? (nasDevices.length === 1 ? nasDevices[0]!.id : provisionNas),
        );
        setProvisionName('');
        setProvisionLocation('');
        setProvisionLabel('');
        setProvisionError(null);
        setProvisioned(null);
        setProvisionOpened(true);
        notifications.hide('pppoe-provision-guidance');
        notifications.show({
            id: 'pppoe-provision-guidance',
            color: 'blue',
            title: request
                ? 'Approval links this customer'
                : 'Set up a customer connection',
            message: request
                ? 'Approve this signup and link the customer. No claim code needed. PINs stay private.'
                : 'Provisioning approves matching signups. Otherwise, share a claim code. Existing links stay unchanged.',
        });
    }

    useEffect(() => {
        const requestId = searchParams.get('signup');
        const request = signupRequests.find((item) => item.id === requestId);
        if (!request) return;
        openProvision(request);
        const next = new URLSearchParams(searchParams);
        next.delete('signup');
        setSearchParams(next, { replace: true });
    }, [searchParams, signupRequests]);

    function openQuickAction(
        user: AdminUserRow,
        modal: 'edit' | 'flag' | 'ban',
    ) {
        setQuickUser(user);
        setQuickModal(modal);
        setTagName(user.tag?.name ?? '');
        setTagLocation(user.tag?.location ?? '');
        setFlagReason('');
        setFlagNote('');
        setBanReason('');
    }

    function closeQuickAction() {
        setQuickModal(null);
        setQuickUser(null);
    }

    async function submitQuickTag() {
        if (!quickUser) return;
        setQuickBusy(true);
        const res = await setUserTag(quickUser.id, {
            name: tagName.trim() || null,
            location: tagLocation.trim() || null,
        });
        setQuickBusy(false);
        notifyResult(res, 'Customer tag saved');
        if (!res.success) return;
        closeQuickAction();
        void load(page, true);
    }

    async function submitQuickFlag() {
        if (!quickUser || !flagReason.trim()) return;
        setQuickBusy(true);
        const res = await addUserFlag(quickUser.id, {
            reason: flagReason.trim(),
            note: flagNote.trim() || undefined,
        });
        setQuickBusy(false);
        notifyResult(res, 'Flag added');
        if (!res.success) return;
        closeQuickAction();
        void load(page, true);
    }

    async function submitQuickBan() {
        if (!quickUser) return;
        setQuickBusy(true);
        const res = await banUser(quickUser.id, {
            reason: banReason.trim() || undefined,
        });
        setQuickBusy(false);
        notifyResult(res, 'User banned');
        if (!res.success) return;
        closeQuickAction();
        void load(page, true);
    }

    async function submitQuickUnban(user: AdminUserRow) {
        setQuickBusy(true);
        const res = await unbanUser(user.id);
        setQuickBusy(false);
        notifyResult(res, 'User unbanned');
        if (!res.success) return;
        void load(page, true);
    }

    async function submitProvision(event: React.FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (
            !provisionName.trim() ||
            !provisionPhone.trim() ||
            !provisionLocation.trim() ||
            !provisionLabel.trim()
        ) {
            setProvisionError(
                'Enter the customer name, phone number, location and account tag',
            );
            return;
        }
        if (!provisionNas) {
            setProvisionError('Select the NAS device for this account');
            return;
        }
        setProvisionError(null);
        setProvisioning(true);
        const result = await provisionPppoeAccount({
            phoneNumber: provisionPhone,
            nasDeviceId: provisionNas,
            name: provisionName.trim(),
            location: provisionLocation.trim(),
            label: provisionLabel.trim(),
        });
        setProvisioning(false);
        if (!result.success) {
            setProvisionError(
                result.message || 'Could not provision PPPoE credentials',
            );
            return;
        }
        if (!result.data) {
            setProvisionError('Could not provision PPPoE credentials');
            return;
        }
        setProvisioned(result.data);
        void refreshSignups();
        window.dispatchEvent(new Event('pppoe-signups-changed'));
        notifications.hide('pppoe-provision-guidance');
        notifications.show({
            color: 'green',
            title: 'PPPoE credentials provisioned',
            message: result.data.linked
                ? `Linked to ${result.data.phoneNumber}. No claim code needed.`
                : `Share credentials and claim code with ${result.data.phoneNumber}. Sign in, then claim under Service account.`,
        });
        void load(page, true);
    }

    return (
        <PageLayout
            label='Users page content'
            header={
                <Group justify='space-between' wrap='nowrap'>
                    <Stack gap={4}>
                        <Title order={3}>Users</Title>
                        <Text size='sm' c='dimmed'>
                            Customers registered through your portals, with
                            spend and activation history.
                        </Text>
                    </Stack>
                    <Button
                        leftSection={<MdAdd />}
                        onClick={() => openProvision()}
                        visibleFrom='md'
                    >
                        Provision PPPoE
                    </Button>
                    <Button
                        leftSection={<MdAdd />}
                        onClick={() => openProvision()}
                        hiddenFrom='md'
                        size='xs'
                        w='150'
                    >
                        PPPoE
                    </Button>
                </Group>
            }
        >
            {signupError ? <Text c='red' role='alert'>{signupError}</Text> : null}
            {signupRequests.length > 0 ? (
                <Card withBorder padding='md' radius='md'>
                    <Stack gap='sm'>
                        <Title order={4}>Pending PPPoE signups ({signupRequests.length})</Title>
                        <Text size='sm' c='dimmed'>Provision to approve signup and link the customer. No claim code needed. PINs stay private.</Text>
                        {signupRequests.map((request) => (
                            <Group key={request.id} justify='space-between'>
                                <Stack gap={0}>
                                    <Text size='sm' fw={500}>{request.phoneNumber}</Text>
                                    <Text size='xs' c='dimmed'>{request.nasName} · {formatDate(request.createdAt)}</Text>
                                </Stack>
                                <Button size='xs' variant='light' onClick={() => openProvision(request)}>Review and provision</Button>
                            </Group>
                        ))}
                    </Stack>
                </Card>
            ) : null}
            {!loading && !error && data && (
                <SimpleGrid cols={{ base: 2, lg: 4 }}>
                    <SummaryCard
                        label='Customers (filtered)'
                        value={String(data.total)}
                    />
                    <SummaryCard
                        label='Online on page'
                        value={String(summary.online)}
                    />
                    <SummaryCard
                        label='Flagged on page'
                        value={String(summary.flagged)}
                    />
                    <SummaryCard
                        label='Lifetime spend on page'
                        value={formatMoney(summary.revenue)}
                    />
                </SimpleGrid>
            )}

            <TableFilters
                search={
                    <TextInput
                        aria-label='Search users'
                        description='Find customers by name, phone or email.'
                        placeholder='Search name, phone or email'
                        leftSection={<MdSearch />}
                        value={search}
                        onChange={(e) => setSearch(e.currentTarget.value)}
                        w={{ base: '100%', sm: 'auto' }}
                        style={{ flex: '1 1 220px', minWidth: 0 }}
                    />
                }
            >
                <SegmentedControl
                    aria-label='Filter users by service type'
                    value={typeFilter}
                    onChange={(v) => setTypeFilter(v as TypeFilter)}
                    data={[
                        { value: 'all', label: 'All' },
                        { value: 'hotspot', label: 'Hotspot' },
                        { value: 'pppoe', label: 'PPPoE' },
                    ]}
                />
                <Checkbox
                    label='Flagged only'
                    checked={flaggedOnly}
                    onChange={(e) => setFlaggedOnly(e.currentTarget.checked)}
                />
            </TableFilters>

            {loading ? (
                <Center py='xl'>
                    <ResourceLoader label='Loading users' />
                </Center>
            ) : error ? (
                <Text c='red'>{error}</Text>
            ) : !data || data.users.length === 0 ? (
                <AccountingEmptyState
                    icon={<MdPeople size={28} aria-hidden />}
                    title='No users match'
                    description='Try adjusting your search or filters to find users.'
                />
            ) : (
                <>
                    <PageTableScrollContainer
                        minWidth={900}
                        aria-label='Users table'
                    >
                        <Table striped highlightOnHover stickyHeader>
                            <Table.Thead>
                                <Table.Tr>
                                    <Table.Th>#</Table.Th>
                                    <SortableTableHeader
                                        label='User'
                                        width={240}
                                        sortKey='name'
                                        sortBy={sortBy}
                                        sortDirection={sortDirection}
                                        onSort={handleSort}
                                    />
                                    <Table.Th miw={120}>Status</Table.Th>
                                    <SortableTableHeader
                                        label='Lifetime spend'
                                        sortKey='revenue'
                                        sortBy={sortBy}
                                        sortDirection={sortDirection}
                                        onSort={handleSort}
                                        initialDirection='desc'
                                    />
                                    <SortableTableHeader
                                        label='Payments'
                                        sortKey='payments'
                                        sortBy={sortBy}
                                        sortDirection={sortDirection}
                                        onSort={handleSort}
                                        initialDirection='desc'
                                    />
                                    <SortableTableHeader
                                        label='Activations'
                                        sortKey='activations'
                                        sortBy={sortBy}
                                        sortDirection={sortDirection}
                                        onSort={handleSort}
                                        initialDirection='desc'
                                    />
                                    <SortableTableHeader
                                        label='Last payment'
                                        sortKey='lastPaymentAt'
                                        sortBy={sortBy}
                                        sortDirection={sortDirection}
                                        onSort={handleSort}
                                        initialDirection='desc'
                                    />
                                    <SortableTableHeader
                                        label='Registered'
                                        sortKey='createdAt'
                                        sortBy={sortBy}
                                        sortDirection={sortDirection}
                                        onSort={handleSort}
                                        initialDirection='desc'
                                    />
                                    <Table.Th
                                        ta='right'
                                        className='admin-table-actions'
                                    >
                                        Actions
                                    </Table.Th>
                                </Table.Tr>
                            </Table.Thead>
                            <Table.Tbody>
                                {data.users.map((u, i) => (
                                    <Table.Tr
                                        key={u.id}
                                        onClick={
                                            u.pendingClaim
                                                ? () =>
                                                      setDetailsAccountId(u.id)
                                                : () => setDetailsId(u.id)
                                        }
                                        style={{ cursor: 'pointer' }}
                                    >
                                        <Table.Td>
                                            {tableRowNumber(page, perPage, i)}
                                        </Table.Td>
                                        <Table.Td className='admin-table-identity'>
                                            <UnstyledButton
                                                fw={500}
                                                fz='sm'
                                                aria-label={`View details for ${u.tag?.name || u.name}`}
                                            >
                                                {u.tag?.name || u.name}
                                            </UnstyledButton>
                                            <Text size='xs' c='dimmed'>
                                                {u.phoneNumber}
                                                {u.tag?.location
                                                    ? ` · ${u.tag.location}`
                                                    : ''}
                                            </Text>
                                            {u.pendingClaim && u.pppoe ? (
                                                <Text size='xs' c='dimmed'>
                                                    {u.pppoe.username}
                                                </Text>
                                            ) : null}
                                            {u.pendingClaim &&
                                            u.pppoe?.nasName ? (
                                                <Text size='xs' c='dimmed'>
                                                    {u.pppoe.nasName}
                                                </Text>
                                            ) : null}
                                        </Table.Td>
                                        <Table.Td>
                                            <Group gap={4}>
                                                {u.pendingClaim ? (
                                                    <Badge
                                                        color='violet'
                                                        variant='light'
                                                        size='sm'
                                                    >
                                                        Pending claim
                                                    </Badge>
                                                ) : null}
                                                {u.online ? (
                                                    <Badge
                                                        color='green'
                                                        variant='light'
                                                        size='sm'
                                                    >
                                                        Online
                                                    </Badge>
                                                ) : null}
                                                {u.banned ? (
                                                    <Badge
                                                        color='red'
                                                        variant='light'
                                                        size='sm'
                                                    >
                                                        Banned
                                                    </Badge>
                                                ) : null}
                                                {u.flags > 0 ? (
                                                    <Badge
                                                        color='orange'
                                                        variant='light'
                                                        size='sm'
                                                    >
                                                        {u.flags} flag
                                                        {u.flags > 1 ? 's' : ''}
                                                    </Badge>
                                                ) : null}
                                                {u.activations.underFup > 0 ? (
                                                    <Badge
                                                        color='orange'
                                                        variant='filled'
                                                        size='sm'
                                                    >
                                                        Under FUP
                                                        {u.activations
                                                            .underFup > 1
                                                            ? ` (${u.activations.underFup})`
                                                            : ''}
                                                    </Badge>
                                                ) : null}
                                            </Group>
                                        </Table.Td>
                                        <Table.Td className='admin-table-value'>
                                            {formatMoney(u.payments.revenue)}
                                        </Table.Td>
                                        <Table.Td>
                                            <Text size='sm'>
                                                {u.payments.paid} paid
                                            </Text>
                                            <Text size='xs' c='dimmed'>
                                                {u.payments.pending} pending ·{' '}
                                                {u.payments.failed} failed
                                            </Text>
                                        </Table.Td>
                                        <Table.Td>
                                            <Text size='sm'>
                                                {u.activations.active} active
                                            </Text>
                                            <Text size='xs' c='dimmed'>
                                                {u.activations.hotspot} hs ·{' '}
                                                {u.activations.pppoe} pppoe
                                            </Text>
                                        </Table.Td>
                                        <Table.Td>
                                            <Text size='sm'>
                                                {u.lastPaymentAt
                                                    ? dayjs(
                                                          u.lastPaymentAt,
                                                      ).fromNow()
                                                    : '—'}
                                            </Text>
                                        </Table.Td>
                                        <Table.Td>
                                            <Text size='sm'>
                                                {formatDate(u.createdAt)}
                                            </Text>
                                        </Table.Td>
                                        <Table.Td className='admin-table-actions'>
                                            {!u.pendingClaim ? (
                                                <TableRowActions
                                                    actions={[
                                                        {
                                                            label: 'Adjust bandwidth / session',
                                                            ariaLabel: `Adjust bandwidth for ${u.tag?.name || u.name}`,
                                                            icon: <MdSpeed size={16} />,
                                                            disabled: !u.online,
                                                            onClick: () => setBandwidthUser(u),
                                                        },
                                                        {
                                                            label: 'Edit name / location',
                                                            ariaLabel: `Edit ${u.tag?.name || u.name}`,
                                                            icon: (
                                                                <MdEdit
                                                                    size={16}
                                                                />
                                                            ),
                                                            color: 'gray',
                                                            onClick: () =>
                                                                openQuickAction(
                                                                    u,
                                                                    'edit',
                                                                ),
                                                        },
                                                        {
                                                            label: 'Flag user',
                                                            ariaLabel: `Flag ${u.tag?.name || u.name}`,
                                                            icon: (
                                                                <MdFlag
                                                                    size={16}
                                                                />
                                                            ),
                                                            color: 'orange',
                                                            onClick: () =>
                                                                openQuickAction(
                                                                    u,
                                                                    'flag',
                                                                ),
                                                        },
                                                        u.banned
                                                            ? {
                                                                  label: 'Unban user',
                                                                  ariaLabel: `Unban ${u.tag?.name || u.name}`,
                                                                  icon: (
                                                                      <MdCheckCircle
                                                                          size={
                                                                              16
                                                                          }
                                                                      />
                                                                  ),
                                                                  color: 'green',
                                                                  disabled:
                                                                      quickBusy,
                                                                  onClick:
                                                                      () => {
                                                                          void submitQuickUnban(
                                                                              u,
                                                                          );
                                                                      },
                                                              }
                                                            : {
                                                                  label: 'Ban user',
                                                                  ariaLabel: `Ban ${u.tag?.name || u.name}`,
                                                                  icon: (
                                                                      <MdBlock
                                                                          size={
                                                                              16
                                                                          }
                                                                      />
                                                                  ),
                                                                  color: 'red',
                                                                  onClick: () =>
                                                                      openQuickAction(
                                                                          u,
                                                                          'ban',
                                                                      ),
                                                              },
                                                    ]}
                                                />
                                            ) : null}
                                        </Table.Td>
                                    </Table.Tr>
                                ))}
                            </Table.Tbody>
                        </Table>
                    </PageTableScrollContainer>
                    <TablePagination
                        page={page}
                        perPage={perPage}
                        total={data.total}
                        onChange={setPage}
                        onPerPageChange={(value) => {
                            setPerPage(value);
                            setPage(1);
                        }}
                        loading={loading}
                    />
                </>
            )}

            <UserDetailsDrawer
                userId={detailsId}
                onClose={() => setDetailsId(null)}
            />

            <Modal
                opened={bandwidthUser !== null}
                onClose={() => setBandwidthUser(null)}
                title={`Adjust session: ${bandwidthUser?.tag?.name || bandwidthUser?.name || ''}`}
                centered
            >
                <Stack>
                    {bandwidthSessions.length > 1 ? (
                        <Select
                            label='Live session'
                            description='Choose the connection to adjust. Other sessions are unchanged.'
                            data={bandwidthSessions.map((session) => ({
                                value: session.radacctId,
                                label: `${session.username} · ${session.framedIpAddress || session.callingStationId || session.acctSessionId} · ${session.nasIpAddress}`,
                            }))}
                            value={bandwidthSessionId}
                            onChange={setBandwidthSessionId}
                            allowDeselect={false}
                        />
                    ) : null}
                    {bandwidthError ? (
                        <Text c='red'>{bandwidthError}</Text>
                    ) : bandwidthLoading ? (
                        <Center py='xl'>
                            <ResourceLoader label='Loading bandwidth session details' />
                        </Center>
                    ) : !bandwidthSessionId ? (
                        <AccountingEmptyState
                            icon={<MdSpeed size={28} aria-hidden />}
                            title='No live sessions'
                            description='This customer has no live sessions to adjust.'
                        />
                    ) : bandwidthDetail?.session.radacctId === bandwidthSessionId ? (
                        <SessionAdjustmentControls
                            key={bandwidthDetail.session.radacctId}
                            detail={bandwidthDetail}
                            onAdjusted={() => {
                                setBandwidthRevision((revision) => revision + 1);
                                void load(page, true);
                            }}
                        />
                    ) : (
                        <Center py='xl'>
                            <ResourceLoader label='Loading selected bandwidth session' />
                        </Center>
                    )}
                </Stack>
            </Modal>

            <Modal
                opened={provisionOpened}
                onClose={() => {
                    if (!provisioning) setProvisionOpened(false);
                }}
                title={
                    provisioned
                        ? 'PPPoE credentials ready'
                        : reviewingSignup
                          ? 'Review PPPoE signup'
                          : 'Provision PPPoE account'
                }
                classNames={{
                    content: classes.content,
                    header: classes.header,
                    body: classes.body,
                }}
                closeButtonProps={{
                    'aria-label': 'Close provisioning',
                    size: 44,
                    disabled: provisioning,
                }}
                closeOnClickOutside={false}
                closeOnEscape={!provisioning}
                transitionProps={{ duration: 0 }}
                size={640}
                centered
            >
                {provisioned ? (
                    <Stack gap='lg'>
                        <FocusTrap.InitialFocus />
                        <SimpleGrid
                            cols={{ base: 1, xs: 2 }}
                            className={classes.summary}
                        >
                            <Stack gap={2}>
                                <Text size='xs' c='dimmed'>
                                    Service network
                                </Text>
                                <Text size='sm' fw={600}>
                                    {provisioned.nasName ?? 'Unassigned'}
                                </Text>
                            </Stack>
                            <Stack gap={2}>
                                <Text size='xs' c='dimmed'>
                                    Account tag
                                </Text>
                                <Text size='sm' fw={600}>
                                    {provisioned.label || 'Not set'}
                                </Text>
                            </Stack>
                        </SimpleGrid>
                        <Stack gap='md'>
                            <Text fw={600}>Router credentials</Text>
                            <CredentialField
                                label='PPPoE username'
                                value={provisioned.username}
                                description='Router sign-in username.'
                            />
                            <CredentialField
                                label='PPPoE password'
                                value={provisioned.password}
                                description='Router sign-in password.'
                            />
                        </Stack>
                        {provisioned.claimCode ? (
                            <Stack gap='xs' className={classes.claim}>
                                <CredentialField
                                    label='One-time claim code'
                                    value={provisioned.claimCode}
                                    description='Customer: sign in, then enter under Service account.'
                                />
                            </Stack>
                        ) : null}
                        <div className={classes.actions}>
                            <Button
                                variant='default'
                                onClick={() => openProvision()}
                            >
                                Provision another
                            </Button>
                            <Button onClick={() => setProvisionOpened(false)}>
                                Done
                            </Button>
                        </div>
                    </Stack>
                ) : (
                    <form onSubmit={submitProvision} aria-busy={provisioning}>
                        <FocusTrap.InitialFocus />
                        <Stack gap='lg'>
                            <fieldset
                                className={classes.section}
                                disabled={provisioning}
                            >
                                <legend className={classes.legend}>
                                    Customer details
                                </legend>
                                <SimpleGrid
                                    cols={{ base: 1, xs: 2 }}
                                    spacing='md'
                                >
                                    <TextInput
                                        label='Customer name'
                                        description='Private CRM name.'
                                        placeholder='e.g. Jane Mwangi'
                                        name='customerName'
                                        autoComplete='name'
                                        value={provisionName}
                                        onChange={(event) =>
                                            setProvisionName(
                                                event.currentTarget.value,
                                            )
                                        }
                                        maxLength={80}
                                        required
                                    />
                                    <PhoneNumberInput
                                        label='Customer phone number'
                                        description='Used to register and claim the account.'
                                        name='phoneNumber'
                                        autoComplete='tel'
                                        value={provisionPhone}
                                        onChange={(value) =>
                                            setProvisionPhone(value ?? '')
                                        }
                                        required
                                    />
                                </SimpleGrid>
                                <TextInput
                                    mt='md'
                                    label='Customer location'
                                    description='Private address or location.'
                                    placeholder='e.g. Riverside Apartments, House 4B'
                                    name='customerLocation'
                                    autoComplete='off'
                                    value={provisionLocation}
                                    onChange={(event) =>
                                        setProvisionLocation(
                                            event.currentTarget.value,
                                        )
                                    }
                                    maxLength={120}
                                    required
                                />
                            </fieldset>
                            <div className={classes.service}>
                                <fieldset
                                    className={classes.section}
                                    disabled={provisioning}
                                >
                                    <legend className={classes.legend}>
                                        Service setup
                                    </legend>
                                    <Stack gap='md'>
                                        <Select
                                            label='Service network'
                                            description='NAS device for this PPPoE connection.'
                                            placeholder='Select a NAS device'
                                            name='nasDeviceId'
                                            data={nasOptions}
                                            value={provisionNas}
                                            onChange={setProvisionNas}
                                            searchable
                                            filter={fuseOptionsFilter}
                                            clearable={false}
                                            allowDeselect={false}
                                            disabled={provisioning}
                                            nothingFoundMessage='No NAS devices available. Add one in NAS devices first.'
                                            required
                                        />
                                        <TextInput
                                            label='PPPoE account tag'
                                            description='Account name shown to the customer.'
                                            placeholder='e.g. Shop 1, Home router'
                                            name='accountTag'
                                            autoComplete='off'
                                            value={provisionLabel}
                                            onChange={(event) =>
                                                setProvisionLabel(
                                                    event.currentTarget.value,
                                                )
                                            }
                                            maxLength={80}
                                            required
                                        />
                                    </Stack>
                                </fieldset>
                            </div>
                            {provisionError ? (
                                <div ref={provisionErrorRef} tabIndex={-1}>
                                    <Alert
                                        color='red'
                                        title='Could not provision account'
                                        role='alert'
                                    >
                                        {provisionError}
                                    </Alert>
                                </div>
                            ) : null}
                            <div className={classes.actions}>
                                <Button
                                    variant='default'
                                    disabled={provisioning}
                                    onClick={() => setProvisionOpened(false)}
                                >
                                    Cancel
                                </Button>
                                <Button type='submit' loading={provisioning}>
                                    {reviewingSignup
                                        ? 'Approve and provision'
                                        : 'Provision account'}
                                </Button>
                            </div>
                        </Stack>
                    </form>
                )}
            </Modal>

            <Modal
                opened={detailsAccountId !== null}
                onClose={() => {
                    if (!migrating && !regenerating) setDetailsAccountId(null);
                }}
                title='PPPoE account details'
                classNames={{
                    content: classes.content,
                    header: classes.header,
                    body: classes.body,
                }}
                closeButtonProps={{
                    'aria-label': 'Close account details',
                    size: 44,
                    disabled: migrating || regenerating,
                }}
                closeOnClickOutside={false}
                closeOnEscape={!migrating && !regenerating}
                transitionProps={{ duration: 0 }}
                centered
                size={640}
            >
                {accountDetailsLoading ? (
                    <Center py='xl'>
                        <ResourceLoader label='Loading PPPoE account details' />
                    </Center>
                ) : accountDetails ? (
                    <Stack gap='lg'>
                        <FocusTrap.InitialFocus />
                        <Stack gap='sm' className={classes.summary}>
                            <Group justify='space-between'>
                                <Text fw={600}>
                                    {accountDetails.phoneNumber}
                                </Text>
                                <Badge
                                    color={
                                        accountDetails.status === 'active'
                                            ? 'green'
                                            : accountDetails.status ===
                                                'suspended'
                                              ? 'orange'
                                              : 'red'
                                    }
                                    variant='light'
                                >
                                    {accountDetails.status}
                                </Badge>
                            </Group>
                            <Text size='sm' c='dimmed'>
                                {accountDetails.customer
                                    ? `Linked to ${accountDetails.customer.name}.`
                                    : regenerated?.linked
                                      ? 'Customer linked. No claim code needed.'
                                      : accountDetails.awaitingClaim
                                        ? 'Awaiting customer claim. Share a one-time code to link this account.'
                                        : 'No customer linked.'}
                            </Text>
                            <Text size='xs' c='dimmed'>
                                Provisioned{' '}
                                {formatDate(accountDetails.createdAt)}.{' '}
                                {accountDetails.lastUsedAt
                                    ? `Last used ${dayjs(accountDetails.lastUsedAt).fromNow()}.`
                                    : 'Never used.'}
                            </Text>
                        </Stack>
                        <Stack gap='md'>
                            <Text fw={600}>Router credentials</Text>
                            <CredentialField
                                label='PPPoE username'
                                value={
                                    regenerated?.username ??
                                    accountDetails.username
                                }
                                description='Router sign-in username.'
                            />
                            {(regenerated?.password ??
                            accountDetails.password) ? (
                                <CredentialField
                                    label='PPPoE password'
                                    value={
                                        regenerated?.password ??
                                        accountDetails.password ?? ''
                                    }
                                    description='Router sign-in password.'
                                />
                            ) : null}
                        </Stack>
                        {regenerated?.claimCode ? (
                            <Stack gap='sm' className={classes.claim}>
                                <CredentialField
                                    label='One-time claim code'
                                    value={regenerated.claimCode}
                                    description='Customer: sign in, then enter under Service account.'
                                />
                            </Stack>
                        ) : null}

                        <Stack gap='sm' className={classes.service}>
                            <Text fw={600}>Service network</Text>
                            <Flex
                                gap='xs'
                                align='flex-end'
                                direction={{ base: 'column', xs: 'row' }}
                            >
                                <Select
                                    label='Assigned NAS device'
                                    placeholder='Select a NAS device'
                                    data={nasOptions}
                                    value={migrateNas}
                                    onChange={setMigrateNas}
                                    searchable
                                    disabled={migrating || regenerating}
                                    filter={fuseOptionsFilter}
                                    nothingFoundMessage='No NAS devices — create one first'
                                    aria-describedby='pppoe-migration-description'
                                    flex={1}
                                    w='100%'
                                    miw={0}
                                />
                                <Button
                                    variant='light'
                                    color='orange'
                                    loading={migrating}
                                    disabled={
                                        regenerating ||
                                        !migrateNas ||
                                        migrateNas ===
                                            accountDetails.nasDeviceId
                                    }
                                    onClick={submitMigrate}
                                    w={{ base: '100%', xs: 'auto' }}
                                    style={{ flexShrink: 0 }}
                                >
                                    Move account
                                </Button>
                            </Flex>
                            <Text
                                id='pppoe-migration-description'
                                size='xs'
                                c='dimmed'
                            >
                                Changing networks disconnects current sessions.
                            </Text>
                        </Stack>
                        <div className={classes.actions}>
                            {accountDetails.awaitingClaim && !regenerated?.linked ? (
                                <Button
                                    variant='light'
                                    onClick={regenerateClaim}
                                    loading={regenerating}
                                    disabled={migrating}
                                >
                                    Regenerate credentials
                                </Button>
                            ) : null}
                            <Button
                                disabled={migrating || regenerating}
                                onClick={() => setDetailsAccountId(null)}
                            >
                                Close
                            </Button>
                        </div>
                    </Stack>
                ) : (
                    <Center py='xl'>
                        <ResourceLoader label='Loading PPPoE account details' />
                    </Center>
                )}
            </Modal>

            <Modal
                opened={quickModal === 'edit'}
                onClose={closeQuickAction}
                title='Customer name / location'
                centered
            >
                <Stack>
                    <Text size='sm' c='dimmed'>
                        Private labels only visible to you. The customer's
                        phone-number identity is unchanged; both fields are
                        optional and can be updated later.
                    </Text>
                    <TextInput
                        label='Name'
                        placeholder='e.g. Jane Mwangi'
                        value={tagName}
                        description='Private customer name for your CRM records.'
                        onChange={(e) => setTagName(e.currentTarget.value)}
                        maxLength={80}
                    />
                    <TextInput
                        label='Location'
                        placeholder='e.g. Riverside Apartments, House 4B'
                        value={tagLocation}
                        description='Private customer address or location.'
                        onChange={(e) => setTagLocation(e.currentTarget.value)}
                        maxLength={120}
                    />
                    <Button
                        onClick={() => void submitQuickTag()}
                        loading={quickBusy}
                    >
                        Save tag
                    </Button>
                </Stack>
            </Modal>

            <Modal
                opened={quickModal === 'flag'}
                onClose={closeQuickAction}
                title='Flag user'
                centered
            >
                <Stack>
                    <TextInput
                        label='Reason'
                        placeholder='e.g. payment dispute, abuse, suspicious activity'
                        value={flagReason}
                        description='Briefly explain why this customer is flagged.'
                        onChange={(e) => setFlagReason(e.currentTarget.value)}
                        required
                    />
                    <Textarea
                        label='Note (optional)'
                        placeholder='Extra context for other admins'
                        value={flagNote}
                        description='Additional context for other admins.'
                        onChange={(e) => setFlagNote(e.currentTarget.value)}
                        rows={3}
                    />
                    <Button
                        onClick={() => void submitQuickFlag()}
                        disabled={!flagReason.trim()}
                        loading={quickBusy}
                    >
                        Add flag
                    </Button>
                </Stack>
            </Modal>

            <Modal
                opened={quickModal === 'ban'}
                onClose={closeQuickAction}
                title='Ban user'
                centered
            >
                <Stack>
                    <Text size='sm'>
                        Ban{' '}
                        <Text span fw={600}>
                            {quickUser?.tag?.name || quickUser?.name}
                        </Text>
                        ?
                    </Text>
                    <Text size='sm' c='dimmed'>
                        Banned users cannot log in to the portals until
                        unbanned.
                    </Text>
                    <Textarea
                        label='Reason (optional)'
                        value={banReason}
                        description='Optional explanation for blocking portal access.'
                        onChange={(e) => setBanReason(e.currentTarget.value)}
                        rows={2}
                    />
                    <Button
                        color='red'
                        onClick={() => void submitQuickBan()}
                        loading={quickBusy}
                    >
                        Ban user
                    </Button>
                </Stack>
            </Modal>
        </PageLayout>
    );
}

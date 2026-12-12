import {
    Badge,
    Button,
    Card,
    Center,
    Divider,
    Drawer,
    Grid,
    Group,
    Stack,
    Table,
    Text,
    Title,
} from '@mantine/core';
import type { ReactNode } from 'react';
import { useEffect, useRef, useState } from 'react';
import {
    MdArchive,
    MdEdit,
    MdPayments,
    MdRestore,
} from 'react-icons/md';

import { TablePagination } from '@/components/TablePagination';
import { AccountingEmptyState } from '@/components/Accounting/AccountingTable';
import { ResourceLoader } from '@/components/Layout/LoadingContent';
import {
    getAdminPackage,
    getAllNasDevices,
    getPackageAnalytics,
    type PackageAnalytics,
    type PackagePaymentStatus,
    type PackageRow,
} from '@/lib/api';
import { warnBackgroundFailure } from '@/lib/clientError';
import {
    formatDate,
    formatDateTime,
    formatPackagePrice,
    formatPackageQuota,
    formatPackageRate,
    formatPaymentAmount,
    formatSeconds,
} from '@/lib/format';
import { tableRowNumber, useTablePageSize } from '@/lib/pagination';
import { useAdminSettings } from '@/lib/settings';

const STATUS_BADGE: Record<
    PackagePaymentStatus,
    { color: string; label: string }
> = {
    paid: { color: 'green', label: 'Paid' },
    pending: { color: 'orange', label: 'Pending' },
    failed: { color: 'red', label: 'Failed' },
};

function StatCard({
    label,
    value,
    sub,
}: {
    label: string;
    value: ReactNode;
    sub?: string;
}) {
    return (
        <Card withBorder padding='md' radius='md' h='100%'>
            <Text size='xs' c='dimmed'>
                {label}
            </Text>
            <Text size='xl' fw={700} mt={2}>
                {value}
            </Text>
            {sub ? (
                <Text size='xs' c='dimmed' mt={2}>
                    {sub}
                </Text>
            ) : null}
        </Card>
    );
}

function DetailItem({ label, value }: { label: string; value: ReactNode }) {
    return (
        <Stack gap={2}>
            <Text size='xs' c='dimmed'>
                {label}
            </Text>
            <Text size='sm' fw={500}>
                {value}
            </Text>
        </Stack>
    );
}

export function PackageDetailsDrawer({
    packageId,
    onClose,
    onEdit,
    onArchive,
    onRestore,
    actionBusyId,
}: {
    packageId: string | null;
    onClose: () => void;
    onEdit: (pkg: PackageRow) => void;
    onArchive: (pkg: PackageRow) => void;
    onRestore: (pkg: PackageRow) => void;
    actionBusyId: string | null;
}) {
    const { settings, loaded } = useAdminSettings();
    const [perPage, setPerPage] = useTablePageSize(
        settings.dashboard.perPage,
        loaded,
    );
    const [pkg, setPkg] = useState<PackageRow | null>(null);
    const [analytics, setAnalytics] = useState<PackageAnalytics | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [paymentsPage, setPaymentsPage] = useState(1);
    const loadRequest = useRef(0);
    const [nasDeviceNames, setNasDeviceNames] = useState<
        Record<string, string>
    >({});

    useEffect(() => {
        (async () => {
            const result = await getAllNasDevices();
            if (result.success && result.data) {
                setNasDeviceNames(
                    Object.fromEntries(result.data.map((d) => [d.id, d.name])),
                );
            } else {
                warnBackgroundFailure('load package detail NAS names', result);
            }
        })();
    }, []);

    useEffect(() => {
        if (!packageId) return;
        setPaymentsPage(1);
    }, [packageId]);

    useEffect(() => {
        if (!packageId) return;
        const requestId = ++loadRequest.current;
        setPkg(null);
        setAnalytics(null);
        setError(null);

        let refreshing = false;
        const load = async () => {
            if (refreshing) return;
            refreshing = true;
            const [pkgRes, analyticsRes] = await Promise.all([
                getAdminPackage(packageId),
                getPackageAnalytics(packageId, {
                    page: paymentsPage,
                    perPage,
                }),
            ]);
            refreshing = false;
            if (requestId !== loadRequest.current) return;
            if (!pkgRes.success) {
                setError(pkgRes.message);
                return;
            }
            if (!analyticsRes.success) {
                setError(analyticsRes.message);
                return;
            }
            if (!pkgRes.data || !analyticsRes.data) {
                setError('Failed to load package details');
                return;
            }
            setError(null);
            setPkg(pkgRes.data);
            setAnalytics(analyticsRes.data);
        };
        void load();
        const timer = setInterval(() => void load(), 10_000);
        return () => {
            clearInterval(timer);
            loadRequest.current += 1;
        };
    }, [packageId, paymentsPage, perPage]);

    const repeatRate =
        analytics && analytics.buyers.unique > 0
            ? Math.round(
                  (analytics.buyers.repeat / analytics.buyers.unique) * 100,
              )
            : 0;

    return (
        <Drawer
            opened={packageId !== null}
            onClose={onClose}
            position='right'
            size='xl'
            styles={{
                body: { overflowWrap: 'anywhere' },
                title: { minWidth: 0, flex: 1 },
                close: { flexShrink: 0 },
            }}
            title={
                <Group gap='xs' wrap='nowrap'>
                    <Title
                        component='span'
                        order={4}
                        title={pkg?.title}
                        style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                    >
                        {pkg?.title ?? 'Package details'}
                    </Title>
                    {pkg ? (
                        <Group gap='xs' wrap='nowrap' style={{ flexShrink: 0 }}>
                            {pkg.archivedAt ? (
                                <Button
                                    size='xs'
                                    variant='light'
                                    leftSection={<MdRestore size={16} />}
                                    loading={actionBusyId === pkg.id}
                                    onClick={() => onRestore(pkg)}
                                >
                                    Restore
                                </Button>
                            ) : (
                                <>
                                    <Button
                                        size='xs'
                                        variant='light'
                                        leftSection={<MdEdit size={16} />}
                                        onClick={() => onEdit(pkg)}
                                    >
                                        Edit
                                    </Button>
                                    <Button
                                        size='xs'
                                        variant='light'
                                        color='red'
                                        leftSection={<MdArchive size={16} />}
                                        onClick={() => onArchive(pkg)}
                                    >
                                        Archive
                                    </Button>
                                </>
                            )}
                        </Group>
                    ) : null}
                </Group>
            }
        >
            {error && !pkg ? (
                <Text c='red'>{error}</Text>
            ) : !pkg || !analytics ? (
                <Center py='xl'>
                    <ResourceLoader label='Loading package details' />
                </Center>
            ) : (
                <Stack gap='lg'>
                    <Group gap='xs'>
                        <Badge variant='light' color='grape'>
                            {pkg.type.toUpperCase()}
                        </Badge>
                        <Badge variant='light' maw='100%' title={pkg.category}>{pkg.category}</Badge>
                        {pkg.fairUsageLimit > 0 ? (
                            <Badge color='orange' variant='light'>
                                FUP enabled
                            </Badge>
                        ) : null}
                        <Badge
                            variant='light'
                            color={pkg.archivedAt ? 'gray' : 'green'}
                        >
                            {pkg.archivedAt ? 'Archived' : 'Current'}
                        </Badge>
                    </Group>

                    <Grid>
                        <Grid.Col span={{ base: 12, sm: 6 }}>
                            <DetailItem
                                label='Price'
                                value={formatPackagePrice(pkg.price)}
                            />
                        </Grid.Col>
                        <Grid.Col span={{ base: 12, sm: 6 }}>
                            <DetailItem
                                label='Session Length'
                                value={
                                    formatSeconds(
                                        pkg.sessionLength * 60,
                                        pkg.noExpiry,
                                    )
                                }
                            />
                        </Grid.Col>
                        <Grid.Col span={{ base: 12, sm: 6 }}>
                            <DetailItem
                                label='Max Devices'
                                value={pkg.maxDevices}
                            />
                        </Grid.Col>
                        <Grid.Col span={{ base: 12, sm: 6 }}>
                            <DetailItem
                                label='Rate Up/Down'
                                value={`${formatPackageRate(pkg.uploadRate)} / ${formatPackageRate(pkg.downloadRate)}`}
                            />
                        </Grid.Col>
                        <Grid.Col span={{ base: 12, sm: 6 }}>
                            <DetailItem
                                label='Quota Up/Down'
                                value={`${formatPackageQuota(pkg.uploadQuota)} / ${formatPackageQuota(pkg.downloadQuota)}`}
                            />
                        </Grid.Col>
                        <Grid.Col span={{ base: 12, sm: 6 }}>
                            <DetailItem
                                label='Fair Usage'
                                value={
                                    pkg.fairUsageLimit > 0
                                        ? `${formatPackageQuota(pkg.fairUsageLimit)} / ${pkg.fairUsageWindowUnit === 'session' ? 'session' : `${pkg.fairUsageWindowValue} ${pkg.fairUsageWindowUnit}`}`
                                        : 'Disabled'
                                }
                            />
                        </Grid.Col>
                        <Grid.Col span={{ base: 12, sm: 6 }}>
                            <DetailItem
                                label='FUP Rate Up/Down'
                                value={
                                    pkg.fairUsageLimit > 0
                                        ? `${formatPackageRate(pkg.fairUsageUploadRate)} / ${formatPackageRate(pkg.fairUsageDownloadRate)}`
                                        : '—'
                                }
                            />
                        </Grid.Col>
                        <Grid.Col span={{ base: 12, sm: 6 }}>
                            <DetailItem
                                label='Burst Rate Up/Down'
                                value={
                                    pkg.burstTime > 0
                                        ? `${formatPackageRate(pkg.burstUploadRate)} / ${formatPackageRate(pkg.burstDownloadRate)}`
                                        : 'Disabled'
                                }
                            />
                        </Grid.Col>
                        <Grid.Col span={{ base: 12, sm: 6 }}>
                            <DetailItem
                                label='Burst Period'
                                value={
                                    pkg.burstTime > 0
                                        ? formatSeconds(pkg.burstTime)
                                        : '—'
                                }
                            />
                        </Grid.Col>
                        <Grid.Col span={{ base: 12, sm: 6 }}>
                            <DetailItem
                                label='Created'
                                value={formatDate(pkg.createdAt)}
                            />
                        </Grid.Col>
                        <Grid.Col span={12}>
                            <Stack gap={2}>
                                <Text size='xs' c='dimmed'>
                                    NAS Devices
                                </Text>

                                {pkg.nasDeviceIds.length === 0 ? (
                                    <Text
                                        span
                                        c='orange'
                                        inherit
                                        size='sm'
                                        fw={500}
                                    >
                                        Not linked to any NAS — hidden
                                    </Text>
                                ) : (
                                    <Group>
                                        {pkg.nasDeviceIds.map((id) => (
                                            <Badge
                                                key={id}
                                                color='gray'
                                                variant='light'
                                                maw='100%'
                                            >
                                                {nasDeviceNames[id] ?? id}
                                            </Badge>
                                        ))}
                                    </Group>
                                )}
                            </Stack>
                        </Grid.Col>
                        {pkg.description ? (
                            <Grid.Col span={12}>
                                <DetailItem
                                    label='Description'
                                    value={pkg.description}
                                />
                            </Grid.Col>
                        ) : null}
                        {pkg.note ? (
                            <Grid.Col span={12}>
                                <DetailItem label='Note' value={pkg.note} />
                            </Grid.Col>
                        ) : null}
                    </Grid>

                    <Divider
                        label={<Title order={5}>Analytics</Title>}
                        labelPosition='left'
                    />

                    <Grid>
                        <Grid.Col span={{ base: 12, xs: 6, sm: 4 }}>
                            <StatCard
                                label='Purchases'
                                value={analytics.payments.paid}
                                sub={`${analytics.payments.total} total attempts`}
                            />
                        </Grid.Col>
                        <Grid.Col span={{ base: 12, xs: 6, sm: 4 }}>
                            <StatCard
                                label='Revenue'
                                value={`Ksh ${analytics.payments.revenue.toLocaleString()}`}
                                sub='from paid purchases'
                            />
                        </Grid.Col>
                        <Grid.Col span={{ base: 12, xs: 6, sm: 4 }}>
                            <StatCard
                                label='Pending'
                                value={analytics.payments.pending}
                                sub='awaiting confirmation'
                            />
                        </Grid.Col>
                        <Grid.Col span={{ base: 12, xs: 6, sm: 4 }}>
                            <StatCard
                                label='Failed / Cancelled'
                                value={analytics.payments.failed}
                                sub='failed payment attempts'
                            />
                        </Grid.Col>
                        <Grid.Col span={{ base: 12, xs: 6, sm: 4 }}>
                            <StatCard
                                label='Unique Buyers'
                                value={analytics.buyers.unique}
                            />
                        </Grid.Col>
                        <Grid.Col span={{ base: 12, xs: 6, sm: 4 }}>
                            <StatCard
                                label='Repeat Buys'
                                value={analytics.buyers.repeat}
                                sub={`${repeatRate}% repeat rate`}
                            />
                        </Grid.Col>
                        <Grid.Col span={{ base: 12, xs: 6, sm: 4 }}>
                            <StatCard
                                label='Activations'
                                value={analytics.activations.total}
                                sub={`${analytics.activations.active} currently active`}
                            />
                        </Grid.Col>
                    </Grid>

                    <Divider
                        label={<Title order={5}>Recent payments</Title>}
                        labelPosition='left'
                    />

                    {analytics.recentPayments.payments.length === 0 ? (
                        <AccountingEmptyState
                            icon={<MdPayments size={28} aria-hidden />}
                            title='No payments yet'
                            description='Payments recorded for this package will appear here.'
                        />
                    ) : (
                        <Table.ScrollContainer
                            minWidth={560}
                            aria-label='Package recent payments'
                        >
                            <Table striped stickyHeader>
                                <Table.Thead>
                                    <Table.Tr>
                                        <Table.Th>#</Table.Th>
                                        <Table.Th>Phone</Table.Th>
                                        <Table.Th>Amount</Table.Th>
                                        <Table.Th>Status</Table.Th>
                                        <Table.Th>Date</Table.Th>
                                    </Table.Tr>
                                </Table.Thead>
                                <Table.Tbody>
                                    {analytics.recentPayments.payments.map(
                                        (p, i) => (
                                            <Table.Tr key={p.id}>
                                                <Table.Td>
                                                    {tableRowNumber(
                                                        paymentsPage,
                                                        perPage,
                                                        i,
                                                    )}
                                                </Table.Td>
                                                <Table.Td>
                                                    {p.phoneNumber}
                                                </Table.Td>
                                                <Table.Td>
                                                    {formatPaymentAmount(
                                                        p.amount,
                                                    )}
                                                </Table.Td>
                                                <Table.Td>
                                                    <Badge
                                                        size='sm'
                                                        color={
                                                            STATUS_BADGE[
                                                                p.status
                                                            ].color
                                                        }
                                                        variant='light'
                                                    >
                                                        {
                                                            STATUS_BADGE[
                                                                p.status
                                                            ].label
                                                        }
                                                    </Badge>
                                                </Table.Td>
                                                <Table.Td>
                                                    {formatDateTime(
                                                        p.createdAt,
                                                        true,
                                                    )}
                                                </Table.Td>
                                            </Table.Tr>
                                        ),
                                    )}
                                </Table.Tbody>
                            </Table>
                        </Table.ScrollContainer>
                    )}
                    <TablePagination
                        page={paymentsPage}
                        perPage={perPage}
                        total={analytics.recentPayments.total}
                        onChange={setPaymentsPage}
                        onPerPageChange={(value) => {
                            setPerPage(value);
                            setPaymentsPage(1);
                        }}
                    />
                </Stack>
            )}
        </Drawer>
    );
}

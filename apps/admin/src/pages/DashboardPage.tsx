import {
    ActionIcon,
    Badge,
    Card,
    Center,
    Grid,
    Group,
    SimpleGrid,
    Skeleton,
    Stack,
    Table,
    Text,
    Tooltip,
} from '@mantine/core';
import {
    lazy,
    Suspense,
    useCallback,
    useEffect,
    useRef,
    useState,
    type ReactNode,
} from 'react';
import { MdChevronLeft, MdChevronRight, MdPeople, MdRefresh } from 'react-icons/md';

import { DateRangePicker } from '@/components/DateRangePicker';
import { AccountingEmptyState } from '@/components/Accounting/AccountingTable';
import { PageHeader } from '@/components/Layout/PageHeader';
import { PageLayout } from '@/components/Layout/PageLayout';
import {
    LoadingContent,
    ResourceLoader,
} from '@/components/Layout/LoadingContent';
import { PageTableScrollContainer } from '@/components/PageTableScrollContainer';
import { TablePagination } from '@/components/TablePagination';
import {
    getAdminReports,
    getAllNasDevices,
    getRadiusSummary,
    type AdminReports,
    type NetworkUsage,
    type NasDeviceRow,
} from '@/lib/api';
import { warnBackgroundFailure } from '@/lib/clientError';
import { dayjs } from '@/lib/dayjs';
import { resolveDateRange, type DateRangeSelection } from '@/lib/dateRange';
import {
    formatBytes,
    formatMoney,
    formatSeconds,
    formatSpeed,
} from '@/lib/format';
import { tableRowNumber, useTablePageSize } from '@/lib/pagination';
import { useAdminSettings } from '@/lib/settings';

const AreaChart = lazy(() =>
    import('@/components/DashboardCharts').then((charts) => ({
        default: charts.AreaChart,
    })),
);
const DonutChart = lazy(() =>
    import('@/components/DashboardCharts').then((charts) => ({
        default: charts.DonutChart,
    })),
);
const RevenueCharts = lazy(() =>
    import('@/components/DashboardCharts').then((charts) => ({
        default: charts.RevenueCharts,
    })),
);
const RevenueTimelineChart = lazy(() =>
    import('@/components/DashboardCharts').then((charts) => ({
        default: charts.RevenueTimelineChart,
    })),
);
const ThroughputChart = lazy(() =>
    import('@/components/DashboardCharts').then((charts) => ({
        default: charts.ThroughputChart,
    })),
);

function ChartFallback({ height = 280 }: { height?: number }) {
    return <LoadingContent height={height} label='Loading chart' />;
}

function StatCard({
    label,
    value,
    sub,
    color,
}: {
    label: string;
    value: ReactNode;
    sub: string;
    color?: string;
}) {
    return (
        <Card withBorder padding='md' radius='md' miw={0}>
            <Text size='xs' c='dimmed' mih='2.8em' lh={1.4}>
                {label}
            </Text>
            <Text
                size='lg'
                fw={700}
                c={color}
                mt={2}
                style={{ overflowWrap: 'anywhere' }}
            >
                {value}
            </Text>
            <Text size='xs' c='dimmed' mt={2}>
                {sub}
            </Text>
        </Card>
    );
}

function NasThroughputCard({ from, to }: { from: Date; to: Date }) {
    const [devices, setDevices] = useState<NasDeviceRow[] | null>(null);
    const [nasIndex, setNasIndex] = useState(0);
    const [error, setError] = useState(false);
    const [retry, setRetry] = useState(0);

    useEffect(() => {
        let disposed = false;
        setError(false);
        async function load() {
            try {
                const result = await getAllNasDevices();
                if (disposed) return;
                if (!result.success || !result.data)
                    throw new Error('Unavailable');
                setDevices(
                    [...result.data].sort((a, b) =>
                        a.name.localeCompare(b.name),
                    ),
                );
                setNasIndex(0);
            } catch {
                if (!disposed) setError(true);
            }
        }
        void load();
        return () => {
            disposed = true;
        };
    }, [retry]);

    const deviceCount = devices?.length ?? 0;
    const device = devices?.[nasIndex];
    if (!device) {
        return (
            <Card withBorder padding='md' radius='md'>
                <Stack gap='xs'>
                    <Text fw={600}>NAS Average Thoughput</Text>
                    <Group>
                        <Text
                            size='sm'
                            c={error ? 'red' : 'dimmed'}
                            role='status'
                        >
                            {error
                                ? 'Unable to load NAS devices.'
                                : devices
                                  ? 'No NAS devices available.'
                                  : 'Loading NAS devices...'}
                        </Text>
                        {error ? (
                            <ActionIcon
                                variant='subtle'
                                aria-label='Retry loading NAS devices'
                                onClick={() => setRetry((value) => value + 1)}
                            >
                                <MdRefresh size={18} />
                            </ActionIcon>
                        ) : null}
                    </Group>
                </Stack>
            </Card>
        );
    }

    return (
        <Suspense fallback={<ChartFallback />}>
            <ThroughputChart
                key={device.id}
                kind='nas'
                id={device.id}
                dateRange={{ from: from.toISOString(), to: to.toISOString() }}
                header={
                    <Group justify='space-between' wrap='nowrap'>
                        <Stack gap={2} style={{ minWidth: 0 }}>
                            <Text fw={600}>NAS Average Thoughput</Text>
                            <Text
                                fw={600}
                                style={{ overflowWrap: 'anywhere' }}
                                aria-live='polite'
                            >
                                {device.name}
                            </Text>
                        </Stack>
                        <Group gap='xs' wrap='nowrap'>
                            <ActionIcon
                                variant='subtle'
                                aria-label='Previous NAS'
                                disabled={deviceCount < 2}
                                onClick={() =>
                                    setNasIndex(
                                        (index) =>
                                            (index - 1 + deviceCount) %
                                            deviceCount,
                                    )
                                }
                            >
                                <MdChevronLeft size={22} />
                            </ActionIcon>
                            <Text
                                size='xs'
                                c='dimmed'
                                style={{ whiteSpace: 'nowrap' }}
                            >
                                {nasIndex + 1} / {deviceCount}
                            </Text>
                            <ActionIcon
                                variant='subtle'
                                aria-label='Next NAS'
                                disabled={deviceCount < 2}
                                onClick={() =>
                                    setNasIndex(
                                        (index) => (index + 1) % deviceCount,
                                    )
                                }
                            >
                                <MdChevronRight size={22} />
                            </ActionIcon>
                        </Group>
                    </Group>
                }
            />
        </Suspense>
    );
}

export default function DashboardPage() {
    const { settings, loaded } = useAdminSettings();
    const [reports, setReports] = useState<AdminReports | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [usage, setUsage] = useState<NetworkUsage | null>(null);
    const timezone = settings.appearance.timezone;
    const [dateRange, setDateRange] = useState<DateRangeSelection>({
        preset: 'this-month',
    });
    const { from, to } = resolveDateRange(dateRange, timezone);
    const fromIso = from.toISOString();
    const toIso = to.toISOString();

    const [topUsersPage, setTopUsersPage] = useState(1);
    const [topUsersPerPage, setTopUsersPerPage] = useTablePageSize(6);
    const reportsRequest = useRef(0);

    const loadData = useCallback(
        async (rangeFrom: Date, rangeTo: Date, silent = false) => {
            const requestId = ++reportsRequest.current;
            if (!silent) {
                setLoading(true);
                setReports(null);
                setUsage(null);
            }
            setError(null);
            const [res, usageRes] = await Promise.all([
                getAdminReports(
                    rangeFrom.toISOString(),
                    rangeTo.toISOString(),
                    {
                        topPackagesPerPage: 10,
                        topUsersPage,
                        topUsersPerPage,
                        heavyUsersPerPage: 10,
                    },
                ),
                getRadiusSummary(
                    rangeFrom.toISOString(),
                    rangeTo.toISOString(),
                ),
            ]);
            if (requestId !== reportsRequest.current) return;
            setLoading(false);
            if (!res.success) {
                if (silent)
                    warnBackgroundFailure('refresh dashboard reports', res);
                else setError(res.message || 'Failed to load dashboard data');
                return;
            }
            if (!res.data) {
                if (silent)
                    warnBackgroundFailure('refresh dashboard reports', res);
                else setError('Failed to load dashboard data');
                return;
            }
            if (!usageRes.success || !usageRes.data) {
                if (silent)
                    warnBackgroundFailure(
                        'refresh dashboard network activity',
                        usageRes,
                    );
                else
                    setError(
                        (!usageRes.success && usageRes.message) ||
                            'Failed to load network activity',
                    );
                return;
            }
            setReports(res.data);
            setUsage(usageRes.data);
        },
        [topUsersPage, topUsersPerPage],
    );

    useEffect(() => {
        if (!loaded) return;
        void loadData(new Date(fromIso), new Date(toIso));
    }, [loaded, loadData, fromIso, toIso]);

    const autoRefreshData = useCallback(() => {
        const range = resolveDateRange(dateRange, timezone);
        void loadData(range.from, range.to, true);
    }, [loadData, dateRange, timezone]);
    useEffect(() => {
        if (!loaded) return;
        const timer = setInterval(autoRefreshData, 10_000);
        return () => clearInterval(timer);
    }, [autoRefreshData, loaded]);

    const statusBreakdown = reports
        ? [
              {
                  name: 'Paid',
                  value: reports.daily.reduce((sum, d) => sum + d.paid, 0),
                  color: 'teal.6',
              },
              {
                  name: 'Pending',
                  value: reports.daily.reduce((sum, d) => sum + d.pending, 0),
                  color: 'orange.6',
              },
              {
                  name: 'Failed',
                  value: reports.daily.reduce((sum, d) => sum + d.failed, 0),
                  color: 'red.6',
              },
          ]
        : [];

    return (
        <PageLayout
            label='Dashboard page content'
            header={
                <PageHeader
                    title='Dashboard'
                    description='Historical network activity and revenue overview for the selected date range.'
                >
                    <DateRangePicker
                        timezone={timezone}
                        w='100%'
                        value={dateRange}
                        onChange={(value) => {
                            setTopUsersPage(1);
                            setDateRange(value);
                        }}
                        disabled={!loaded}
                    />
                </PageHeader>
            }
        >
            <Card withBorder padding='md' radius='md'>
                <Group justify='space-between' mb='xs'>
                    <Group gap='xs'>
                        <Badge color='green' variant='dot' size='lg'>
                            Revenue & network overview
                        </Badge>
                        <Text size='xs' c='dimmed'>
                            Refreshes every 10 seconds
                        </Text>
                    </Group>
                    <Tooltip label='Refresh now'>
                        <ActionIcon
                            aria-label='Refresh revenue and network overview'
                            size='lg'
                            variant='subtle'
                            onClick={autoRefreshData}
                        >
                            <MdRefresh size={18} />
                        </ActionIcon>
                    </Tooltip>
                </Group>
                <Group>
                    {!reports ? (
                        <SimpleGrid cols={{ base: 2, lg: 5 }}>
                            {Array.from({ length: 5 }).map((_, i) => (
                                <Skeleton key={i} height={48} radius='sm' />
                            ))}
                        </SimpleGrid>
                    ) : (
                        <SimpleGrid cols={{ base: 2, lg: 5 }}>
                            <StatCard
                                label='Revenue'
                                color='teal'
                                value={formatMoney(reports.totals.revenue)}
                                sub={`${reports.totals.payments} payments in the selected range`}
                            />
                            <StatCard
                                label='Buyers'
                                color='blue'
                                value={String(reports.totals.buyers)}
                                sub='Distinct customers with paid orders, including free grants'
                            />
                            <StatCard
                                label='New users'
                                color='cyan'
                                value={String(reports.totals.newUsers)}
                                sub='Visible customers registered in the selected range'
                            />
                            <StatCard
                                label='New activations'
                                color='violet'
                                value={String(reports.totals.newActivations)}
                                sub={`PPPoE ${reports.totals.newActivationsByType.pppoe} / Hotspot ${reports.totals.newActivationsByType.hotspot} in the selected range`}
                            />
                            <StatCard
                                label='Avg per buyer'
                                color='teal'
                                value={
                                    reports.totals.buyers > 0
                                        ? formatMoney(
                                              reports.totals.revenue /
                                                  reports.totals.buyers,
                                          )
                                        : '—'
                                }
                                sub='Selected-range revenue divided by buyers'
                            />
                        </SimpleGrid>
                    )}{' '}
                    {!usage ? (
                        <SimpleGrid cols={{ base: 2, lg: 5 }}>
                            {Array.from({ length: 5 }).map((_, i) => (
                                <Skeleton key={i} height={48} radius='sm' />
                            ))}
                        </SimpleGrid>
                    ) : (
                        <SimpleGrid cols={{ base: 2, lg: 5 }}>
                            <StatCard
                                label='Sessions in range'
                                color='green'
                                value={String(usage.sessions)}
                                sub={`PPPoE ${usage.sessionsByType.pppoe} / Hotspot ${usage.sessionsByType.hotspot}`}
                            />
                            <StatCard
                                label='PPPoE activity / no activity'
                                value={
                                    <>
                                        <Text
                                            component='span'
                                            inherit
                                            c='green'
                                        >
                                            {usage.pppoeAccounts.withActivity}{' '}
                                            active
                                        </Text>
                                        {' / '}
                                        <Text component='span' inherit c='red'>
                                            {
                                                usage.pppoeAccounts
                                                    .withoutActivity
                                            }{' '}
                                            inactive
                                        </Text>
                                    </>
                                }
                                sub='Accounts created by range end, with / without sessions in range'
                            />
                            <StatCard
                                label='Average throughput in range'
                                color='cyan'
                                value={formatSpeed(usage.averageThroughputBps)}
                                sub='Recorded data divided by elapsed time in the selected range'
                            />
                            <StatCard
                                label='Data in range'
                                color='blue'
                                value={formatBytes(usage.octets)}
                                sub='Upload + download attributed to accounting reports in range'
                            />
                            <StatCard
                                label='Average session time in range'
                                color='orange'
                                value={formatSeconds(usage.avgSessionSeconds)}
                                sub='Average session duration overlapping the selected range'
                            />
                        </SimpleGrid>
                    )}
                </Group>
            </Card>

            {error ? (
                <Text c='red'>{error}</Text>
            ) : loading ? (
                <Center py='xl'>
                    <ResourceLoader label='Loading dashboard reports' />
                </Center>
            ) : !reports ? null : (
                <>
                    <Stack gap='md' miw={0}>
                        <Suspense fallback={<ChartFallback />}>
                            <RevenueTimelineChart
                                timeline={reports.revenueTimeline}
                                hasPaidPurchases={
                                    reports.packageRevenue.length > 0
                                }
                            />
                        </Suspense>
                        <Suspense fallback={<ChartFallback />}>
                            <RevenueCharts packages={reports.packageRevenue} />
                        </Suspense>
                    </Stack>
                    <Grid>
                        <Grid.Col span={{ base: 12, lg: 8 }}>
                            <Card withBorder padding='md' h='100%'>
                                <Text fw={600} mb='sm'>
                                    Daily revenue
                                </Text>
                                {reports.daily.length === 0 ? (
                                    <Text size='sm' c='dimmed'>
                                        No payments in this range.
                                    </Text>
                                ) : (
                                    <Suspense fallback={<ChartFallback />}>
                                        <AreaChart
                                            h={280}
                                            data={reports.daily.map(
                                                (entry) => ({
                                                    ...entry,
                                                    day: dayjs(
                                                        entry.day,
                                                    ).format('DD MMM YYYY'),
                                                }),
                                            )}
                                            dataKey='day'
                                            series={[
                                                {
                                                    name: 'revenue',
                                                    color: 'teal.6',
                                                    label: 'Revenue',
                                                },
                                            ]}
                                            curveType='monotone'
                                            withDots={false}
                                            yAxisProps={{ width: 60 }}
                                        />
                                    </Suspense>
                                )}
                            </Card>
                        </Grid.Col>
                        <Grid.Col span={{ base: 12, lg: 4 }}>
                            <Card withBorder padding='md' h='100%'>
                                <Text fw={600} mb='sm'>
                                    Payments by status
                                </Text>
                                {statusBreakdown.every((s) => s.value === 0) ? (
                                    <Text size='sm' c='dimmed'>
                                        No payments in this range.
                                    </Text>
                                ) : (
                                    <Center>
                                        <Suspense
                                            fallback={
                                                <ChartFallback height={220} />
                                            }
                                        >
                                            <DonutChart
                                                data={statusBreakdown}
                                                size={220}
                                                thickness={24}
                                                withLabelsLine={false}
                                                chartLabel={String(
                                                    statusBreakdown.reduce(
                                                        (sum, s) =>
                                                            sum + s.value,
                                                        0,
                                                    ),
                                                )}
                                            />
                                        </Suspense>
                                    </Center>
                                )}
                                <Group justify='center' gap='md' mt='sm'>
                                    {statusBreakdown.map((s) => (
                                        <Group key={s.name} gap={4}>
                                            <Badge
                                                size='xs'
                                                color={s.color}
                                                variant='filled'
                                            >
                                                {s.value}
                                            </Badge>
                                            <Text size='xs'>{s.name}</Text>
                                        </Group>
                                    ))}
                                </Group>
                            </Card>
                        </Grid.Col>
                        {loaded ? (
                            <Grid.Col span={12}>
                                <NasThroughputCard from={from} to={to} />
                            </Grid.Col>
                        ) : null}
                        <Grid.Col span={12}>
                            <Card withBorder padding='md' h='100%'>
                                <Text fw={600} mb='sm'>
                                    Top customers
                                </Text>
                                {reports.topUsers.items.length === 0 ? (
                                    <AccountingEmptyState
                                        icon={<MdPeople size={28} aria-hidden />}
                                        title='No top customers in this range'
                                        description='No paid purchases were recorded in the selected date range.'
                                    />
                                ) : (
                                    <PageTableScrollContainer
                                        minWidth={380}
                                        aria-label='Top customers table'
                                    >
                                        <Table
                                            striped
                                            verticalSpacing='xs'
                                            stickyHeader
                                        >
                                            <Table.Thead>
                                                <Table.Tr>
                                                    <Table.Th>#</Table.Th>
                                                    <Table.Th>
                                                        Customer
                                                    </Table.Th>
                                                    <Table.Th ta='right'>
                                                        Spent
                                                    </Table.Th>
                                                </Table.Tr>
                                            </Table.Thead>
                                            <Table.Tbody>
                                                {reports.topUsers.items.map(
                                                    (u, i) => (
                                                        <Table.Tr
                                                            key={u.userId}
                                                        >
                                                            <Table.Td w={30}>
                                                                {tableRowNumber(
                                                                    topUsersPage,
                                                                    topUsersPerPage,
                                                                    i,
                                                                )}
                                                            </Table.Td>
                                                            <Table.Td>
                                                                <Text size='sm'>
                                                                    {u.userName}
                                                                </Text>
                                                                <Text
                                                                    size='xs'
                                                                    c='dimmed'
                                                                >
                                                                    {
                                                                        u.phoneNumber
                                                                    }
                                                                </Text>
                                                            </Table.Td>
                                                            <Table.Td ta='right'>
                                                                <Text size='sm'>
                                                                    {formatMoney(
                                                                        u.revenue,
                                                                    )}
                                                                </Text>
                                                                <Text
                                                                    size='xs'
                                                                    c='dimmed'
                                                                >
                                                                    {u.paid}{' '}
                                                                    purchases
                                                                </Text>
                                                            </Table.Td>
                                                        </Table.Tr>
                                                    ),
                                                )}
                                            </Table.Tbody>
                                        </Table>
                                    </PageTableScrollContainer>
                                )}
                                <TablePagination
                                    page={topUsersPage}
                                    perPage={topUsersPerPage}
                                    total={reports.topUsers.total}
                                    onChange={setTopUsersPage}
                                    onPerPageChange={(value) => {
                                        setTopUsersPerPage(value);
                                        setTopUsersPage(1);
                                    }}
                                    loading={loading}
                                />
                            </Card>
                        </Grid.Col>
                    </Grid>
                </>
            )}
        </PageLayout>
    );
}

import {
    Badge,
    Button,
    Card,
    Center,
    Group,
    Modal,
    MultiSelect,
    Select,
    SimpleGrid,
    Stack,
    Table,
    Text,
    TextInput,
    Title,
    UnstyledButton,
} from '@mantine/core';
import { useDebouncedValue } from '@mantine/hooks';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
    MdAdd,
    MdArchive,
    MdEdit,
    MdInventory2,
    MdPreview,
    MdRestore,
    MdSearch,
} from 'react-icons/md';
import { useNavigate } from 'react-router-dom';

import { ResourceLoader } from '@/components/Layout/LoadingContent';
import { AccountingEmptyState } from '@/components/Accounting/AccountingTable';
import { PageLayout } from '@/components/Layout/PageLayout';
import { PackageDetailsDrawer } from '@/components/Packages/PackageDetailsDrawer';
import { PageTableScrollContainer } from '@/components/PageTableScrollContainer';
import {
    SortableTableHeader,
    type SortDirection,
} from '@/components/SortableTableHeader';
import { TableFilters } from '@/components/TableFilters';
import { TablePagination } from '@/components/TablePagination';
import { TableRowActions } from '@/components/TableRowActions';
import {
    archiveAdminPackage,
    getAdminPackages,
    getAllAdminPackages,
    restoreAdminPackage,
    type PackageRow,
    type PackageSortKey,
    type PackageType,
} from '@/lib/api';
import { useAutoRefresh } from '@/lib/autoRefresh';
import { warnBackgroundFailure } from '@/lib/clientError';
import { useDrawerHistory } from '@/lib/drawerHistory';
import {
    formatMoney,
    formatPackagePrice,
    formatPackageQuota,
    formatPackageRate,
    formatPackageTitle,
    formatSeconds,
} from '@/lib/format';
import { notifyResult } from '@/lib/notify';
import { tableRowNumber, useTablePageSize } from '@/lib/pagination';
import { useAdminSettings } from '@/lib/settings';
import { useRememberedState } from '@/lib/tableState';

function SummaryCard({
    label,
    value,
    sub,
}: {
    label: string;
    value: string;
    sub?: string;
}) {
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
            {sub ? (
                <Text size='xs' c='dimmed' mt={2}>
                    {sub}
                </Text>
            ) : null}
        </Card>
    );
}

export default function PackagesPage() {
    const navigate = useNavigate();
    const { settings, loaded } = useAdminSettings();
    const [perPage, setPerPage] = useTablePageSize(
        settings.dashboard.perPage,
        loaded,
    );
    const [typeFilter, setTypeFilter] = useRememberedState<PackageType | null>(
        'packages.type',
        null,
    );
    const [categoryFilter, setCategoryFilter] = useRememberedState<string[]>(
        'packages.categories',
        [],
    );
    const [categoryOptions, setCategoryOptions] = useState<string[]>([]);
    const [categoryError, setCategoryError] = useState<string | null>(null);
    const [packages, setPackages] = useState<PackageRow[]>([]);
    const [total, setTotal] = useState(0);
    const [page, setPage] = useState(1);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [detailsId, setDetailsId] = useDrawerHistory();
    const [archiveTarget, setArchiveTarget] = useState<PackageRow | null>(null);
    const [actionBusyId, setActionBusyId] = useState<string | null>(null);

    const [search, setSearch] = useRememberedState('packages.search', '');
    const [debouncedSearch] = useDebouncedValue(search, 300);
    const [archived, setArchived] = useRememberedState<
        'current' | 'archived' | 'all'
    >('packages.archived', 'current');
    const [sortBy, setSortBy] = useRememberedState<PackageSortKey | null>(
        'packages.sortBy',
        null,
    );
    const [sortDirection, setSortDirection] = useRememberedState<SortDirection>(
        'packages.sortDirection',
        'asc',
    );
    const loadRequest = useRef(0);

    useEffect(() => {
        if (!loaded) return;
        let cancelled = false;
        void getAllAdminPackages({ archived: 'all' }).then((result) => {
            if (cancelled) return;
            if (!result.success) {
                setCategoryError(result.message || 'Failed to load categories');
                return;
            }
            setCategoryError(null);
            setCategoryOptions(
                [...new Set(result.data.map((pkg) => pkg.category))]
                    .filter(Boolean)
                    .sort((a, b) => a.localeCompare(b)),
            );
        });
        return () => {
            cancelled = true;
        };
    }, [loaded]);

    const load = useCallback(
        async (pageToLoad: number, silent = false) => {
            const requestId = ++loadRequest.current;
            if (!silent) {
                setLoading(true);
                setError(null);
            }
            const result = await getAdminPackages({
                type: typeFilter ?? undefined,
                categories: categoryFilter,
                q: debouncedSearch.trim() || undefined,
                archived,
                sortBy: sortBy ?? undefined,
                sortDirection: sortBy ? sortDirection : undefined,
                page: pageToLoad,
                perPage,
            });
            if (requestId !== loadRequest.current) return;
            if (!silent) setLoading(false);
            if (!result.success) {
                if (silent) warnBackgroundFailure('refresh packages', result);
                else setError(result.message || 'Failed to load packages');
                return;
            }
            setError(null);
            setPackages(result.data?.packages ?? []);
            setTotal(result.data?.total ?? 0);
        },
        [
            typeFilter,
            categoryFilter,
            debouncedSearch,
            archived,
            sortBy,
            sortDirection,
            perPage,
        ],
    );

    useEffect(() => {
        setPage(1);
    }, [typeFilter, debouncedSearch, archived, sortBy, sortDirection, perPage]);

    const handleSort = (key: PackageSortKey, direction: SortDirection) => {
        setSortBy(key);
        setSortDirection(direction);
    };

    useEffect(() => {
        if (!loaded) return;
        void load(page);
    }, [loaded, load, page]);

    useAutoRefresh(() => void load(page, true), loaded);

    const summary = useMemo(() => {
        const archivedCount = packages.filter((p) => p.archivedAt).length;
        const prices = packages.map((p) => Number(p.price));
        const avgPrice =
            prices.length > 0
                ? prices.reduce((sum, p) => sum + p, 0) / prices.length
                : 0;
        return {
            total,
            current: packages.length - archivedCount,
            archived: archivedCount,
            avgPrice,
        };
    }, [packages, total]);

    const handleEdit = (pkg: PackageRow) => {
        navigate(`/packages/${pkg.id}/edit`);
    };

    const openArchiveModal = (pkg: PackageRow) => {
        setDetailsId(null);
        setArchiveTarget(pkg);
    };

    const handleArchive = async () => {
        if (!archiveTarget) return;
        setActionBusyId(archiveTarget.id);
        const result = await archiveAdminPackage(archiveTarget.id);
        setActionBusyId(null);
        notifyResult(result, 'Package archived');
        if (!result.success) return;
        setArchiveTarget(null);
        if (page > 1 && packages.length === 1) setPage(page - 1);
        else await load(page, true);
    };

    const handleRestore = async (pkg: PackageRow) => {
        setActionBusyId(pkg.id);
        const result = await restoreAdminPackage(pkg.id);
        setActionBusyId(null);
        notifyResult(result, 'Package restored');
        if (result.success) {
            setDetailsId(null);
            await load(page, true);
        }
    };

    return (
        <PageLayout
            label='Packages page content'
            header={
                <Group justify='space-between'>
                    <Stack gap={4}>
                        <Title order={3}>Packages</Title>
                        <Text size='sm' c='dimmed'>
                            Internet plans sold through your hotspot and PPPoE
                            NAS devices.
                        </Text>
                    </Stack>
                    <Group gap='sm'>
                        <Button
                            variant='default'
                            leftSection={<MdPreview />}
                            onClick={() =>
                                navigate(
                                    `/packages/portal?type=${typeFilter ?? 'hotspot'}`,
                                )
                            }
                        >
                            Edit portal
                        </Button>
                        <Button
                            leftSection={<MdAdd />}
                            onClick={() =>
                                navigate(
                                    `/packages/add?type=${typeFilter ?? 'hotspot'}`,
                                )
                            }
                        >
                            Add Package
                        </Button>
                    </Group>
                </Group>
            }
        >
            <Stack gap='md'>
                {!loading && !error && (
                    <SimpleGrid cols={{ base: 2, lg: 4 }}>
                        <SummaryCard
                            label='Packages (filtered)'
                            value={String(summary.total)}
                        />
                        <SummaryCard
                            label='Current on page'
                            value={String(summary.current)}
                        />
                        <SummaryCard
                            label='Archived on page'
                            value={String(summary.archived)}
                        />
                        <SummaryCard
                            label='Avg price on page'
                            value={formatMoney(summary.avgPrice)}
                        />
                    </SimpleGrid>
                )}

                <TableFilters
                    search={
                        <TextInput
                            aria-label='Search packages'
                            placeholder='Search title, category or description'
                            leftSection={<MdSearch />}
                            value={search}
                            onChange={(e) => setSearch(e.currentTarget.value)}
                            w={{ base: '100%', sm: 'auto' }}
                            style={{ flex: '1 1 220px', minWidth: 0 }}
                        />
                    }
                >
                    <Select
                        aria-label='Filter packages by type'
                        placeholder='Type'
                        clearable
                        value={typeFilter}
                        onChange={(v) => setTypeFilter(v as PackageType | null)}
                        data={[
                            { value: 'hotspot', label: 'Hotspot' },
                            { value: 'pppoe', label: 'PPPoE' },
                        ]}
                        w={{ base: '100%', sm: 140 }}
                    />
                    <MultiSelect
                        aria-label='Filter packages by category'
                        placeholder='Categories'
                        searchable
                        clearable
                        clearButtonProps={{
                            'aria-label': 'Clear category filter',
                        }}
                        data={categoryOptions}
                        value={categoryFilter}
                        onChange={(values) => {
                            setCategoryFilter(values);
                            setPage(1);
                        }}
                        error={categoryError}
                        nothingFoundMessage='No categories found'
                        w={{ base: '100%', sm: 240 }}
                        styles={{
                            pillsList: {
                                flexWrap: 'nowrap',
                                overflowX: 'auto',
                                scrollbarWidth: 'none',
                            },
                            pill: { flexShrink: 0 },
                        }}
                    />
                    <Select
                        aria-label='Filter packages by archive state'
                        value={archived}
                        onChange={(value) =>
                            setArchived(
                                (value as 'current' | 'archived' | 'all') ??
                                    'current',
                            )
                        }
                        allowDeselect={false}
                        data={[
                            { value: 'current', label: 'Current' },
                            { value: 'archived', label: 'Archived' },
                            { value: 'all', label: 'All packages' },
                        ]}
                        w={{ base: '100%', sm: 150 }}
                    />
                </TableFilters>

                {loading ? (
                    <Center py='xl'>
                        <ResourceLoader label='Loading packages' />
                    </Center>
                ) : error ? (
                    <Text c='red'>{error}</Text>
                ) : packages.length === 0 ? (
                    <AccountingEmptyState
                        icon={<MdInventory2 size={28} aria-hidden />}
                        title={
                            debouncedSearch ||
                            typeFilter ||
                            categoryFilter.length > 0 ||
                            archived !== 'current'
                                ? 'No packages match'
                                : 'No packages yet'
                        }
                        description={
                            debouncedSearch ||
                            typeFilter ||
                            categoryFilter.length > 0 ||
                            archived !== 'current'
                                ? 'Try adjusting your search or filters to find packages.'
                                : 'Add a package to make it available to customers.'
                        }
                    />
                ) : (
                    <PageTableScrollContainer
                        minWidth={980}
                        aria-label='Packages table'
                    >
                        <Table striped highlightOnHover stickyHeader>
                            <Table.Thead>
                                <Table.Tr>
                                    <Table.Th>#</Table.Th>
                                    <SortableTableHeader
                                        label='Title'
                                        width={240}
                                        sortKey='title'
                                        sortBy={sortBy}
                                        sortDirection={sortDirection}
                                        onSort={handleSort}
                                    />
                                    <Table.Th>Type</Table.Th>
                                    <SortableTableHeader
                                        label='Category'
                                        sortKey='category'
                                        sortBy={sortBy}
                                        sortDirection={sortDirection}
                                        onSort={handleSort}
                                    />
                                    <SortableTableHeader
                                        label='Price'
                                        sortKey='price'
                                        sortBy={sortBy}
                                        sortDirection={sortDirection}
                                        onSort={handleSort}
                                    />
                                    <SortableTableHeader
                                        label='Session'
                                        sortKey='sessionLength'
                                        sortBy={sortBy}
                                        sortDirection={sortDirection}
                                        onSort={handleSort}
                                    />
                                    <SortableTableHeader
                                        label='Devices'
                                        sortKey='maxDevices'
                                        sortBy={sortBy}
                                        sortDirection={sortDirection}
                                        onSort={handleSort}
                                    />
                                    <Table.Th>Rate up/down</Table.Th>
                                    <Table.Th>Quota up/down</Table.Th>
                                    <SortableTableHeader
                                        label='Status'
                                        width={100}
                                        sortKey='isActive'
                                        sortBy={sortBy}
                                        sortDirection={sortDirection}
                                        onSort={handleSort}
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
                                {packages.map((pkg, i) => (
                                    <Table.Tr
                                        key={pkg.id}
                                        onClick={() => setDetailsId(pkg.id)}
                                        style={{ cursor: 'pointer' }}
                                    >
                                        <Table.Td>
                                            {tableRowNumber(page, perPage, i)}
                                        </Table.Td>
                                        <Table.Td
                                            fw={500}
                                            className='admin-table-identity'
                                        >
                                            <UnstyledButton
                                                fz='sm'
                                                fw={500}
                                                maw={220}
                                                style={{
                                                    display: 'block',
                                                    minWidth: 0,
                                                }}
                                                title={pkg.title}
                                                aria-label={`View details for ${formatPackageTitle(pkg.title, pkg.category)}`}
                                            >
                                                <Text
                                                    size='sm'
                                                    fw={500}
                                                    truncate
                                                    maw={220}
                                                >
                                                    {pkg.title}
                                                </Text>
                                            </UnstyledButton>
                                        </Table.Td>
                                        <Table.Td>
                                            <Badge
                                                color={
                                                    pkg.type === 'hotspot'
                                                        ? 'blue'
                                                        : 'violet'
                                                }
                                                variant='light'
                                            >
                                                {pkg.type === 'hotspot'
                                                    ? 'Hotspot'
                                                    : 'PPPoE'}
                                            </Badge>
                                        </Table.Td>
                                        <Table.Td>
                                            <Text
                                                size='sm'
                                                truncate
                                                maw={220}
                                                title={pkg.category}
                                            >
                                                {pkg.category}
                                            </Text>
                                        </Table.Td>
                                        <Table.Td className='admin-table-value'>
                                            {formatPackagePrice(pkg.price)}
                                        </Table.Td>
                                        <Table.Td>
                                            <Stack gap={0}>
                                                <Text size='sm'>
                                                    {formatSeconds(
                                                        pkg.sessionLength * 60,
                                                    )}
                                                </Text>
                                                {pkg.noExpiry ? (
                                                    <Badge
                                                        color='red'
                                                        size='xs'
                                                        variant='light'
                                                        w='80px'
                                                    >
                                                        No Expiry
                                                    </Badge>
                                                ) : null}
                                            </Stack>
                                        </Table.Td>
                                        <Table.Td>{pkg.maxDevices}</Table.Td>
                                        <Table.Td>
                                            <Stack gap={0}>
                                                <Text size='sm'>
                                                    {formatPackageRate(
                                                        pkg.uploadRate,
                                                    )}{' '}
                                                    /{' '}
                                                    {formatPackageRate(
                                                        pkg.downloadRate,
                                                    )}
                                                </Text>
                                                <Text size='xs' c='dimmed'>
                                                    {pkg.fairUsageLimit > 0
                                                        ? `${formatPackageRate(pkg.fairUsageUploadRate)} / ${formatPackageRate(pkg.fairUsageDownloadRate)}`
                                                        : 'Disabled'}
                                                </Text>
                                            </Stack>
                                        </Table.Td>
                                        <Table.Td>
                                            <Stack gap={0}>
                                                <Text size='sm'>
                                                    {formatPackageQuota(
                                                        pkg.uploadQuota,
                                                    )}{' '}
                                                    /{' '}
                                                    {formatPackageQuota(
                                                        pkg.downloadQuota,
                                                    )}
                                                </Text>
                                                <Text size='xs' c='dimmed'>
                                                    {pkg.fairUsageLimit > 0
                                                        ? `${formatPackageQuota(pkg.fairUsageLimit)} / ${pkg.fairUsageWindowUnit === 'session' ? 'session' : `${pkg.fairUsageWindowValue} ${pkg.fairUsageWindowUnit}`}`
                                                        : 'Disabled'}
                                                </Text>
                                            </Stack>
                                        </Table.Td>
                                        <Table.Td>
                                            <Badge
                                                color={
                                                    pkg.archivedAt
                                                        ? 'gray'
                                                        : 'green'
                                                }
                                                variant='light'
                                            >
                                                {pkg.archivedAt
                                                    ? 'Archived'
                                                    : 'Current'}
                                            </Badge>
                                        </Table.Td>
                                        <Table.Td className='admin-table-actions'>
                                            <TableRowActions
                                                actions={
                                                    pkg.archivedAt
                                                        ? [
                                                              {
                                                                  label: 'Restore package',
                                                                  ariaLabel: `Restore ${formatPackageTitle(pkg.title, pkg.category)}`,
                                                                  icon: (
                                                                      <MdRestore
                                                                          size={
                                                                              16
                                                                          }
                                                                      />
                                                                  ),
                                                                  loading:
                                                                      actionBusyId ===
                                                                      pkg.id,
                                                                  onClick: () =>
                                                                      handleRestore(
                                                                          pkg,
                                                                      ),
                                                              },
                                                          ]
                                                        : [
                                                              {
                                                                  label: 'Edit package',
                                                                  ariaLabel: `Edit ${formatPackageTitle(pkg.title, pkg.category)}`,
                                                                  icon: (
                                                                      <MdEdit
                                                                          size={
                                                                              16
                                                                          }
                                                                      />
                                                                  ),
                                                                  onClick: () =>
                                                                      handleEdit(
                                                                          pkg,
                                                                      ),
                                                              },
                                                              {
                                                                  label: 'Archive package',
                                                                  ariaLabel: `Archive ${formatPackageTitle(pkg.title, pkg.category)}`,
                                                                  icon: (
                                                                      <MdArchive
                                                                          size={
                                                                              16
                                                                          }
                                                                      />
                                                                  ),
                                                                  color: 'red',
                                                                  onClick: () =>
                                                                      openArchiveModal(
                                                                          pkg,
                                                                      ),
                                                              },
                                                          ]
                                                }
                                            />
                                        </Table.Td>
                                    </Table.Tr>
                                ))}
                            </Table.Tbody>
                        </Table>
                    </PageTableScrollContainer>
                )}
                <TablePagination
                    page={page}
                    perPage={perPage}
                    total={total}
                    onChange={setPage}
                    onPerPageChange={(value) => {
                        setPerPage(value);
                        setPage(1);
                    }}
                    loading={loading}
                />
            </Stack>

            <PackageDetailsDrawer
                packageId={detailsId}
                onClose={() => setDetailsId(null)}
                onEdit={handleEdit}
                onArchive={openArchiveModal}
                onRestore={handleRestore}
                actionBusyId={actionBusyId}
            />

            <Modal
                opened={archiveTarget !== null}
                onClose={() => setArchiveTarget(null)}
                title='Archive package'
                centered
                closeOnClickOutside={actionBusyId === null}
                closeOnEscape={actionBusyId === null}
                withCloseButton={actionBusyId === null}
            >
                <Stack gap='md'>
                    <Text size='sm'>
                        Archive{' '}
                        <Text span fw={600}>
                            {archiveTarget &&
                                formatPackageTitle(
                                    archiveTarget.title,
                                    archiveTarget.category,
                                )}
                        </Text>{' '}
                        ?
                    </Text>
                    <Text size='sm' c='dimmed'>
                        It will be hidden from customers. Payment and activation
                        history will remain available, and the package can be
                        restored later.
                    </Text>
                    <Group justify='flex-end'>
                        <Button
                            variant='default'
                            onClick={() => setArchiveTarget(null)}
                            disabled={actionBusyId !== null}
                        >
                            Cancel
                        </Button>
                        <Button
                            color='red'
                            loading={actionBusyId !== null}
                            onClick={handleArchive}
                        >
                            Archive package
                        </Button>
                    </Group>
                </Stack>
            </Modal>
        </PageLayout>
    );
}

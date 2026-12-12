import classes from '@/components/Accounting/Accounting.module.css';
import {
    AccountingEmptyState,
    AccountingRow,
    AccountingTable,
} from '@/components/Accounting/AccountingTable';
import { AffiliateAccountingDetail } from '@/components/Accounting/AffiliateAccountingDetail';
import { AffiliateForm } from '@/components/Accounting/AffiliateForm';
import { PageLayout } from '@/components/Layout/PageLayout';
import { listAffiliates, type AffiliateSummary } from '@/lib/accountingApi';
import { accountingMoney } from '@/lib/accountingMoney';
import { formatDateTime } from '@/lib/format';
import { tableRowNumber, useTablePageSize } from '@/lib/pagination';
import { useAdminSettings } from '@/lib/settings';
import {
    Alert,
    Badge,
    Button,
    Center,
    Group,
    Loader,
    Select,
    Stack,
    Table,
    Text,
    TextInput,
    Title,
} from '@mantine/core';
import Fuse from 'fuse.js';
import { useDeferredValue, useEffect, useState } from 'react';
import { MdPeople } from 'react-icons/md';
import { Link, useNavigate, useParams } from 'react-router-dom';

export default function AffiliateAccountingPage() {
    return <AffiliateDirectory />;
}

function AffiliateDirectory() {
    const { affiliateId } = useParams();
    const navigate = useNavigate();
    const [affiliates, setAffiliates] = useState<AffiliateSummary[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [revision, setRevision] = useState(0);
    const [creating, setCreating] = useState(false);
    const [search, setSearch] = useState('');
    const query = useDeferredValue(search.trim());
    const [status, setStatus] = useState<string | null>(null);
    const [page, setPage] = useState(1);
    const { settings, loaded } = useAdminSettings();
    const [pageSize, setPageSize] = useTablePageSize(
        settings.dashboard.perPage,
        loaded,
    );
    useEffect(() => {
        let cancelled = false;
        setLoading(true);
        setError('');
        void (async () => {
            const all: AffiliateSummary[] = [];
            for (let next = 1; ; next++) {
                const response = await listAffiliates(next);
                if (cancelled) return;
                if (!response.success || !response.data) {
                    setError(
                        response.success
                            ? 'Could not load affiliates.'
                            : response.message,
                    );
                    setLoading(false);
                    return;
                }
                all.push(...response.data.items);
                if (
                    all.length >= response.data.total ||
                    response.data.items.length === 0
                )
                    break;
            }
            setAffiliates(all);
            setLoading(false);
        })();
        return () => {
            cancelled = true;
        };
    }, [revision]);
    const matches = query
        ? new Fuse(affiliates, {
              keys: ['name', 'phone', 'notes'],
              threshold: 0.3,
              ignoreLocation: true,
          })
              .search(query)
              .map(({ item }) => item)
        : affiliates;
    const filtered = matches.filter(
        (affiliate) => !status || affiliate.status === status,
    );
    const currentPage = Math.min(
        page,
        pageSize === 'all'
            ? 1
            : Math.max(1, Math.ceil(filtered.length / pageSize)),
    );
    return (
        <PageLayout
            label='Affiliate accounting content'
            header={
                <Group justify='space-between' align='flex-start'>
                    <Stack gap={4}>
                        <Group>
                            <Title order={3}>Affiliate accounting</Title>{' '}
                            {!loading && !error && (
                                <Group gap='xs'>
                                    <Badge color='green' variant='light'>
                                        {
                                            affiliates.filter(
                                                (affiliate) =>
                                                    affiliate.status === 'active',
                                            ).length
                                        }{' '}
                                        active
                                    </Badge>
                                    <Badge color='orange' variant='light'>
                                        {
                                            affiliates.filter(
                                                (affiliate) =>
                                                    affiliate.status === 'archived',
                                            ).length
                                        }{' '}
                                        archived
                                    </Badge>
                                </Group>
                            )}
                        </Group>

                        <Text c='dimmed' size='sm'>
                            Manage affiliates, commission agreements and manual
                            withdrawals.
                        </Text>
                    </Stack>
                    <Button onClick={() => setCreating(true)}>
                        Create affiliate
                    </Button>
                </Group>
            }
        >
            <Group align='flex-start'>
                <TextInput
                    pb='xs'
                    aria-label='Search affiliates'
                    placeholder='Search affiliates by name or phone'
                    value={search}
                    onChange={(event) => {
                        setSearch(event.currentTarget.value);
                        setPage(1);
                    }}
                    style={{ flex: '1 1 240px' }}
                />
                <Select
                    pb='xs'
                    aria-label='Affiliate status'
                    placeholder='All statuses'
                    clearable
                    data={[
                        { value: 'active', label: 'Active' },
                        { value: 'archived', label: 'Archived' },
                    ]}
                    value={status}
                    onChange={(value) => {
                        setStatus(value);
                        setPage(1);
                    }}
                />
                <Button
                    variant='default'
                    onClick={() => setRevision((value) => value + 1)}
                    disabled={loading}
                >
                    Refresh
                </Button>
            </Group>
            {loading ? (
                <Center py='xl'>
                    <Loader aria-label='Loading affiliates' />
                </Center>
            ) : error ? (
                <Alert color='red' role='alert'>
                    {error}
                    <Button
                        variant='subtle'
                        onClick={() => setRevision((value) => value + 1)}
                    >
                        Retry
                    </Button>
                </Alert>
            ) : (
                <AccountingTable
                    headers={[
                        '#',
                        'Affiliate',
                        'Contact',
                        'Status',
                        'Current agreements',
                        'Financial summary',
                        'Created',
                    ]}
                    total={filtered.length}
                    pageSize={pageSize}
                    onPageSize={(value) => {
                        setPageSize(value);
                        setPage(1);
                    }}
                    page={currentPage}
                    onPage={setPage}
                    empty={
                        <AccountingEmptyState
                            icon={<MdPeople size={28} aria-hidden />}
                            title={
                                affiliates.length === 0
                                    ? 'No affiliates yet'
                                    : 'No affiliates match'
                            }
                            description={
                                affiliates.length === 0
                                    ? 'Create an affiliate to begin managing commission agreements and withdrawals.'
                                    : 'Try a different search or status filter to find affiliates.'
                            }
                        />
                    }
                    label='Affiliates table'
                >
                    {filtered
                        .slice(
                            pageSize === 'all'
                                ? 0
                                : (currentPage - 1) * pageSize,
                            pageSize === 'all'
                                ? undefined
                                : currentPage * pageSize,
                        )
                        .map((affiliate, index) => (
                            <AccountingRow
                                key={affiliate.id}
                                label={`Open ${affiliate.name}`}
                                selected={affiliate.id === affiliateId}
                                onOpen={() =>
                                    navigate(`/affiliate-accounting/${affiliate.id}`)
                                }
                            >
                                <Table.Td>
                                    {tableRowNumber(
                                        currentPage,
                                        pageSize,
                                        index,
                                    )}
                                </Table.Td>
                                <Table.Td>
                                    <Link
                                        className={classes.identity}
                                        to={`/affiliate-accounting/${affiliate.id}`}
                                    >
                                        {affiliate.name}
                                    </Link>
                                    {affiliate.notes && (
                                        <Text
                                            c='dimmed'
                                            size='xs'
                                            maw={320}
                                            lineClamp={2}
                                            style={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}
                                        >
                                            {affiliate.notes}
                                        </Text>
                                    )}
                                </Table.Td>
                                <Table.Td>
                                    {affiliate.phone || 'Not provided'}
                                    {affiliate.email && (
                                        <Text c='dimmed' size='xs'>
                                            {affiliate.email}
                                        </Text>
                                    )}
                                </Table.Td>
                                <Table.Td>
                                    <Badge
                                        color={
                                            affiliate.status === 'active'
                                                ? 'green'
                                                : 'orange'
                                        }
                                    >
                                        {affiliate.status === 'active'
                                            ? 'Active'
                                            : 'Archived'}
                                    </Badge>
                                </Table.Td>
                                <Table.Td>
                                    <Text size='sm' fw={600}>
                                        {affiliate.currentAgreementCount}{' '}
                                        {affiliate.currentAgreementCount === 1
                                            ? 'agreement'
                                            : 'agreements'}
                                    </Text>
                                </Table.Td>
                                <Table.Td>
                                    {affiliate.balances.length ? (
                                        <Stack gap='xs'>
                                            {affiliate.balances.map((balance) => (
                                                <div key={balance.currency}>
                                                    <Text size='sm' fw={600}>
                                                        {accountingMoney(
                                                            balance.available,
                                                            balance.currency,
                                                        )}{' '}
                                                        available
                                                    </Text>
                                                    <Text c='dimmed' size='xs'>
                                                        Reserved: {accountingMoney(
                                                            balance.reserved,
                                                            balance.currency,
                                                        )}
                                                    </Text>
                                                    <Text c='dimmed' size='xs'>
                                                        Earned: {accountingMoney(
                                                            balance.earned,
                                                            balance.currency,
                                                        )}
                                                    </Text>
                                                    <Text c='dimmed' size='xs'>
                                                        Paid: {accountingMoney(
                                                            balance.paid,
                                                            balance.currency,
                                                        )}
                                                    </Text>
                                                </div>
                                            ))}
                                        </Stack>
                                    ) : (
                                        <Text size='sm'>No financial activity</Text>
                                    )}
                                </Table.Td>
                                <Table.Td>
                                    {formatDateTime(affiliate.createdAt)}
                                </Table.Td>
                            </AccountingRow>
                        ))}
                </AccountingTable>
            )}
            {creating && (
                <AffiliateForm
                    onClose={() => setCreating(false)}
                    onSaved={() => {
                        setCreating(false);
                        setRevision((value) => value + 1);
                    }}
                />
            )}
            {affiliateId && (
                <AffiliateAccountingDetail
                    key={affiliateId}
                    id={affiliateId}
                    onClose={() => {
                        navigate('/affiliate-accounting');
                        setRevision((value) => value + 1);
                    }}
                    onAffiliateUpdated={(updated) =>
                        setAffiliates((items) =>
                            items.map((affiliate) =>
                                affiliate.id === updated.id
                                    ? { ...affiliate, ...updated }
                                    : affiliate,
                            ),
                        )
                    }
                />
            )}
        </PageLayout>
    );
}

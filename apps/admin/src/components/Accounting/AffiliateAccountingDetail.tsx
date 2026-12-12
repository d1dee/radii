import { TableRowActions } from '@/components/TableRowActions';
import {
    getAffiliate,
    getAffiliatePortalAccess,
    getAffiliateStatement,
    getWithdrawalIntent,
    listAgreements,
    listWithdrawals,
    updateAffiliate,
    type AccountingPage,
    type Affiliate,
    type AffiliateAgreementDetail,
    type AffiliateStatement,
    type AffiliateWithdrawal,
} from '@/lib/accountingApi';
import { exportAffiliateAccounting } from '@/lib/accountingExport';
import { accountingMoney } from '@/lib/accountingMoney';
import { formatDateTime } from '@/lib/format';
import { tableRowNumber } from '@/lib/pagination';
import {
    ActionIcon,
    Alert,
    Badge,
    Button,
    Card,
    Center,
    Checkbox,
    Divider,
    Drawer,
    Group,
    Loader,
    Menu,
    Modal,
    SimpleGrid,
    Stack,
    Table,
    Tabs,
    Text,
    ThemeIcon,
    Title,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useEffect, useState } from 'react';
import {
    MdCheck,
    MdArchive,
    MdUnarchive,
    MdClose,
    MdHistory,
    MdMoreVert,
    MdPayments,
    MdReceiptLong,
    MdHandshake,
} from 'react-icons/md';
import classes from './Accounting.module.css';
import {
    AccountingEmptyState,
    AccountingRow,
    AccountingTable,
} from './AccountingTable';
import { AffiliateForm } from './AffiliateForm';
import { AffiliatePortalAccess } from './AffiliatePortalAccess';
import { AgreementForm } from './AgreementForm';
import { AgreementEntryRow } from './AgreementEntryRow';
import { WithdrawalAudit } from './WithdrawalAudit';
import { WithdrawalForm } from './WithdrawalForm';
import { StatementEntryRow } from './StatementEntryDetails';

type Detail = {
    affiliate: Affiliate;
    email: string | null;
    statement: AffiliateStatement;
    agreements: AccountingPage<AffiliateAgreementDetail>;
    withdrawals: AccountingPage<AffiliateWithdrawal>;
};
type FinancialAction = {
    action: 'request' | 'approve' | 'reject' | 'paid';
    withdrawal?: AffiliateWithdrawal;
};

export function AffiliateAccountingDetail({
    id,
    onAffiliateUpdated,
    onClose,
}: {
    id: string;
    onAffiliateUpdated?: (affiliate: Affiliate) => void;
    onClose: () => void;
}) {
    const [data, setData] = useState<Detail | null>(null);
    const [opened, setOpened] = useState(false);
    useEffect(() => setOpened(true), []);
    const [error, setError] = useState('');
    const [loading, setLoading] = useState(true);
    const [revision, setRevision] = useState(0);
    const [agreementPage, setAgreementPage] = useState(1);
    const [statementPage, setStatementPage] = useState(1);
    const [withdrawalPage, setWithdrawalPage] = useState(1);
    const [editing, setEditing] = useState(false);
    const [addingAgreement, setAddingAgreement] = useState(false);
    const [statusModal, setStatusModal] = useState(false);
    const [statusConfirmed, setStatusConfirmed] = useState(false);
    const [statusBusy, setStatusBusy] = useState(false);
    const [statusError, setStatusError] = useState('');
    const [action, setAction] = useState<FinancialAction | null>(null);
    useEffect(() => {
        let cancelled = false;
        void getWithdrawalIntent(id).then((result) => {
            if (!cancelled && result.success && result.data?.intent)
                setAction({ action: 'request' });
        });
        return () => {
            cancelled = true;
        };
    }, [id]);
    const [auditId, setAuditId] = useState<string | null>(null);
    const [expandedAgreementId, setExpandedAgreementId] = useState<
        string | null
    >(null);
    const [expandedJournalId, setExpandedJournalId] = useState<string | null>(
        null,
    );
    const [portalDialogOpen, setPortalDialogOpen] = useState(false);
    const [linkAccountRequest, setLinkAccountRequest] = useState(0);
    const [exporting, setExporting] = useState(false);
    const [exportError, setExportError] = useState('');
    const [tab, setTab] = useState<string | null>('statement');
    const dialogOpen =
        editing ||
        addingAgreement ||
        statusModal ||
        !!action ||
        !!auditId ||
        portalDialogOpen;
    useEffect(() => {
        let cancelled = false;
        setLoading(true);
        setError('');
        let refreshing = false;
        const load = async () => {
            if (refreshing) return;
            refreshing = true;
            const [
                affiliate,
                statement,
                agreements,
                withdrawals,
                portalAccess,
            ] = await Promise.all([
                getAffiliate(id),
                getAffiliateStatement(id, statementPage),
                listAgreements(id, agreementPage),
                listWithdrawals(id, withdrawalPage),
                getAffiliatePortalAccess(id),
            ]);
            refreshing = false;
            if (cancelled) return;
            setLoading(false);
            for (const response of [
                affiliate,
                statement,
                agreements,
                withdrawals,
            ]) {
                if (!response.success) {
                    setError(response.message);
                    return;
                }
            }
            if (
                !affiliate.success ||
                !statement.success ||
                !agreements.success ||
                !withdrawals.success ||
                !affiliate.data ||
                !statement.data ||
                !agreements.data ||
                !withdrawals.data
            ) {
                setError('The server returned incomplete accounting data.');
                return;
            }
            setError('');
            setData({
                affiliate: affiliate.data,
                email: portalAccess.success
                    ? (portalAccess.data?.membership?.email ?? null)
                    : null,
                statement: statement.data,
                agreements: agreements.data,
                withdrawals: withdrawals.data,
            });
        };
        void load();
        const timer = setInterval(() => void load(), 10_000);
        return () => {
            cancelled = true;
            clearInterval(timer);
        };
    }, [id, revision, statementPage, agreementPage, withdrawalPage]);
    const refresh = (message = '') => {
        if (message) notifications.show({ color: 'green', message });
        setRevision((value) => value + 1);
    };
    async function changeStatus() {
        if (!data || statusBusy || !statusConfirmed) return;
        setStatusBusy(true);
        setStatusError('');
        const result = await updateAffiliate(id, {
            status: data.affiliate.status === 'active' ? 'archived' : 'active',
        });
        setStatusBusy(false);
        if (!result.success) {
            setStatusError(result.message);
            return;
        }
        setStatusModal(false);
        if (result.data) onAffiliateUpdated?.(result.data);
        refresh('Affiliate status updated.');
    }
    const active = data?.affiliate.status === 'active';
    async function exportAccounting(format: 'excel' | 'pdf') {
        if (!data || exporting) return;
        setExporting(true);
        setExportError('');
        try {
            await exportAffiliateAccounting(data.affiliate, data.email, format);
        } catch (error) {
            setExportError(
                error instanceof Error
                    ? error.message
                    : 'Export failed. Please retry.',
            );
        } finally {
            setExporting(false);
        }
    }
    return (
        <Drawer
            opened={opened}
            onClose={() => setOpened(false)}
            onExitTransitionEnd={onClose}
            position='right'
            size='xl'
            closeOnEscape={!dialogOpen}
            closeOnClickOutside={!dialogOpen}
            styles={{
                body: { overflowWrap: 'anywhere' },
                title: { minWidth: 0, flex: 1 },
                close: { flexShrink: 0 },
            }}
            title={
                <Group gap='sm' align='center' wrap='wrap'>
                    <Stack gap={2} style={{ flex: '1 1 180px', minWidth: 0 }}>
                        <Title
                            component='span'
                            order={3}
                            style={{ overflowWrap: 'anywhere' }}
                        >
                            {data?.affiliate.name ?? 'Affiliate accounting'}
                        </Title>
                        {(data?.affiliate.phone || data?.email) && (
                            <Text size='xs' c='dimmed'>
                                {[data.affiliate.phone, data.email]
                                    .filter(Boolean)
                                    .join(' · ')}
                            </Text>
                        )}
                    </Stack>
                    <Group gap='xs' justify='flex-end' ml='auto' pr='xs'>
                        {data && (
                            <>
                                {tab === 'agreements' && (
                                    <Button
                                        size='xs'
                                        disabled={loading || !active}
                                        onClick={() => setAddingAgreement(true)}
                                    >
                                        Add agreement
                                    </Button>
                                )}
                                {tab === 'withdrawals' && (
                                    <Button
                                        size='xs'
                                        disabled={loading}
                                        onClick={() =>
                                            setAction({ action: 'request' })
                                        }
                                    >
                                        Request withdrawal
                                    </Button>
                                )}
                                {tab === 'portal' && !data.email && (
                                    <Button
                                        size='xs'
                                        disabled={loading || !active}
                                        onClick={() => {
                                            setLinkAccountRequest(
                                                (value) => value + 1,
                                            );
                                        }}
                                    >
                                        Link affiliate account
                                    </Button>
                                )}
                                <Button
                                    size='xs'
                                    variant='light'
                                    onClick={() => setEditing(true)}
                                    disabled={loading}
                                >
                                    Edit affiliate
                                </Button>
                                <Button
                                    size='xs'
                                    variant='light'
                                    color={active ? 'orange' : 'green'}
                                    disabled={loading}
                                    onClick={() => {
                                        setStatusConfirmed(false);
                                        setStatusError('');
                                        setStatusModal(true);
                                    }}
                                >
                                    {active
                                        ? 'Archive affiliate'
                                        : 'Reactivate affiliate'}
                                </Button>
                                <Menu
                                    position='bottom-end'
                                    shadow='md'
                                    withinPortal
                                >
                                    <Menu.Target>
                                        <ActionIcon
                                            variant='light'
                                            color='gray'
                                            aria-label='Affiliate actions'
                                            loading={exporting}
                                            disabled={loading}
                                        >
                                            <MdMoreVert size={20} />
                                        </ActionIcon>
                                    </Menu.Target>
                                    <Menu.Dropdown>
                                        <Menu.Item
                                            disabled={!active || !!data.email}
                                            onClick={() => {
                                                setTab('portal');
                                                setLinkAccountRequest(
                                                    (value) => value + 1,
                                                );
                                            }}
                                        >
                                            Link affiliate account
                                        </Menu.Item>
                                        <Menu.Item
                                            disabled={!active}
                                            onClick={() =>
                                                setAddingAgreement(true)
                                            }
                                        >
                                            Add agreement
                                        </Menu.Item>

                                        <Menu.Item
                                            onClick={() =>
                                                setAction({
                                                    action: 'request',
                                                })
                                            }
                                        >
                                            Request withdrawal
                                        </Menu.Item>
                                        <Menu.Divider />
                                        <Menu.Item
                                            disabled={exporting}
                                            onClick={() =>
                                                void exportAccounting('excel')
                                            }
                                        >
                                            Export to Excel
                                        </Menu.Item>
                                        <Menu.Item
                                            disabled={exporting}
                                            onClick={() =>
                                                void exportAccounting('pdf')
                                            }
                                        >
                                            Export to PDF
                                        </Menu.Item>
                                    </Menu.Dropdown>
                                </Menu>
                            </>
                        )}
                    </Group>
                </Group>
            }
        >
            <Stack className={classes.detail} gap='md'>
                {exportError && (
                    <Alert
                        color='red'
                        role='alert'
                        withCloseButton
                        onClose={() => setExportError('')}
                    >
                        {exportError}
                    </Alert>
                )}
                {loading ? (
                    <Center py='xl'>
                        <Loader aria-label='Loading affiliate accounting' />
                    </Center>
                ) : error ? (
                    <Alert color='red' role='alert'>
                        {error}
                        <Button variant='subtle' onClick={() => refresh()}>
                            Retry
                        </Button>
                    </Alert>
                ) : data ? (
                    <>
                        <Group>
                            <Badge color={active ? 'green' : 'orange'}>
                                {active ? 'Active' : 'Archived'}
                            </Badge>
                            <Text size='xs' c='dimmed'>
                                Created{' '}
                                {formatDateTime(data.affiliate.createdAt)}
                            </Text>
                        </Group>
                        {data.affiliate.notes && (
                            <Text
                                size='sm'
                                style={{
                                    whiteSpace: 'pre-wrap',
                                    overflowWrap: 'anywhere',
                                }}
                            >
                                {data.affiliate.notes}
                            </Text>
                        )}
                        {!active && (
                            <Alert color='orange'>
                                Archived affiliates earn no new commission and
                                cannot request new withdrawals. Historical
                                balances and existing withdrawal decisions
                                remain available.
                            </Alert>
                        )}

                        <Text size='xs' c='dimmed'>
                            Balances are derived from the immutable journal,
                            separated by currency. Reserved funds include
                            approved withdrawals. No balance can be edited here.
                        </Text>
                        <Stack gap='sm' aria-label='Affiliate balances'>
                            {data.statement.balances.length === 0 ? (
                                <AccountingEmptyState
                                    icon={<MdPayments size={28} aria-hidden />}
                                    title='No earnings yet'
                                    description='Balances appear after eligible confirmed collections.'
                                />
                            ) : (
                                data.statement.balances.map((balance) => (
                                    <Card withBorder key={balance.currency}>
                                        <Text fw={600} mb='sm'>
                                            {balance.currency} balances
                                        </Text>
                                        <SimpleGrid
                                            cols={{ base: 1, xs: 2, sm: 4 }}
                                        >
                                            {(
                                                [
                                                    'available',
                                                    'reserved',
                                                    'paid',
                                                    'earned',
                                                ] as const
                                            ).map((kind) => (
                                                <Stack gap={2} key={kind}>
                                                    <Text
                                                        size='xs'
                                                        c='dimmed'
                                                        tt='capitalize'
                                                    >
                                                        {kind === 'earned'
                                                            ? 'Lifetime earned'
                                                            : kind}
                                                    </Text>
                                                    <Text
                                                        fw={700}
                                                        style={{
                                                            overflowWrap:
                                                                'anywhere',
                                                        }}
                                                    >
                                                        {accountingMoney(
                                                            balance[kind],
                                                            balance.currency,
                                                        )}
                                                    </Text>
                                                </Stack>
                                            ))}
                                        </SimpleGrid>
                                    </Card>
                                ))
                            )}
                        </Stack>
                        <Tabs value={tab} onChange={setTab} keepMounted={false}>
                            <Tabs.List className={classes.tabs}>
                                <Tabs.Tab value='statement'>Statement</Tabs.Tab>
                                <Tabs.Tab value='agreements'>
                                    Agreements
                                </Tabs.Tab>
                                <Tabs.Tab value='withdrawals'>
                                    Withdrawals
                                </Tabs.Tab>
                                <Tabs.Tab value='portal'>
                                    Portal access
                                </Tabs.Tab>
                            </Tabs.List>
                            <Tabs.Panel value='statement' pt='md'>
                                <Stack>
                                    <Text size='sm' c='dimmed'>
                                        Select a movement to inspect its balance
                                        changes and source records.
                                    </Text>
                                    <AccountingTable
                                        headers={[
                                            'Movement',
                                            'Recorded',
                                            'Amount',
                                        ]}
                                        total={data.statement.total}
                                        page={statementPage}
                                        onPage={(page) => {
                                            setExpandedJournalId(null);
                                            setStatementPage(page);
                                        }}
                                        tableClassName={classes.statementTable}
                                        empty={
                                            <AccountingEmptyState
                                                icon={
                                                    <MdReceiptLong
                                                        size={28}
                                                        aria-hidden
                                                    />
                                                }
                                                title='No statement entries yet'
                                                description='Commission earnings and withdrawal movements will appear here as they are recorded. Earnings begin after eligible collections are confirmed.'
                                            />
                                        }
                                        label='Statement table'
                                    >
                                        {data.statement.items.map((entry) => (
                                            <StatementEntryRow
                                                key={entry.id}
                                                entry={entry}
                                                expanded={
                                                    expandedJournalId ===
                                                    entry.id
                                                }
                                                onToggle={() =>
                                                    setExpandedJournalId(
                                                        (current) =>
                                                            current === entry.id
                                                                ? null
                                                                : entry.id,
                                                    )
                                                }
                                            />
                                        ))}
                                    </AccountingTable>
                                </Stack>
                            </Tabs.Panel>
                            <Tabs.Panel value='agreements' pt='md'>
                                <Stack>
                                    <Group justify='space-between'>
                                        <Text size='sm' c='dimmed'>
                                            Immutable rate versions. Future
                                            versions supersede the scope, not
                                            historical earnings.
                                        </Text>
                                    </Group>
                                    <AccountingTable
                                        headers={[
                                            'Assigned to',
                                            'Commission',
                                            'Status',
                                        ]}
                                        total={data.agreements.total}
                                        page={agreementPage}
                                        onPage={(page) => {
                                            setExpandedAgreementId(null);
                                            setAgreementPage(page);
                                        }}
                                        tableClassName={classes.statementTable}
                                        empty={
                                            <AccountingEmptyState
                                                icon={
                                                    <MdHandshake
                                                        size={28}
                                                        aria-hidden
                                                    />
                                                }
                                                title='No agreements yet'
                                                description='Set a commission rate for an owned NAS device or service account. The agreement applies to eligible collections from its effective date.'
                                            >
                                                <Button
                                                    variant='light'
                                                    disabled={
                                                        loading || !active
                                                    }
                                                    onClick={() =>
                                                        setAddingAgreement(true)
                                                    }
                                                >
                                                    Add agreement
                                                </Button>
                                            </AccountingEmptyState>
                                        }
                                        label='Agreements table'
                                    >
                                        {data.agreements.items.map(
                                            (agreement) => (
                                                <AgreementEntryRow
                                                    key={agreement.id}
                                                    agreement={agreement}
                                                    expanded={
                                                        expandedAgreementId ===
                                                        agreement.id
                                                    }
                                                    onToggle={() =>
                                                        setExpandedAgreementId(
                                                            (current) =>
                                                                current ===
                                                                agreement.id
                                                                    ? null
                                                                    : agreement.id,
                                                        )
                                                    }
                                                />
                                            ),
                                        )}
                                    </AccountingTable>
                                </Stack>
                            </Tabs.Panel>
                            <Tabs.Panel value='withdrawals' pt='md'>
                                <Stack>
                                    <AffiliatePortalAccess
                                        key={`payout-${id}`}
                                        affiliate={data.affiliate}
                                        section='payout'
                                        onDialogChange={setPortalDialogOpen}
                                    />

                                    {data.withdrawals.total === 0 ? (
                                        <AccountingEmptyState
                                            icon={
                                                <MdPayments
                                                    size={28}
                                                    aria-hidden
                                                />
                                            }
                                            title='No withdrawals yet'
                                            description="Request a withdrawal from the affiliate's available balance. Requests, approvals and payout history will appear here."
                                        >
                                            <Button
                                                variant='light'
                                                disabled={loading}
                                                onClick={() =>
                                                    setAction({
                                                        action: 'request',
                                                    })
                                                }
                                            >
                                                Request withdrawal
                                            </Button>
                                        </AccountingEmptyState>
                                    ) : (
                                        <AccountingTable
                                            headers={[
                                                '#',
                                                'Requested',
                                                'Amount',
                                                'Status',
                                                'Reference',
                                                'Actions',
                                            ]}
                                            total={data.withdrawals.total}
                                            page={withdrawalPage}
                                            onPage={setWithdrawalPage}
                                            empty={
                                                <AccountingEmptyState
                                                    icon={
                                                        <MdPayments
                                                            size={28}
                                                            aria-hidden
                                                        />
                                                    }
                                                    title='No withdrawals yet'
                                                    description='Withdrawal requests will appear here when they are submitted.'
                                                />
                                            }
                                            label='Withdrawals table'
                                        >
                                            {data.withdrawals.items.map(
                                                (withdrawal, index) => (
                                                    <AccountingRow
                                                        key={withdrawal.id}
                                                        label={`View ${withdrawal.status} withdrawal audit`}
                                                        onOpen={() =>
                                                            setAuditId(
                                                                withdrawal.id,
                                                            )
                                                        }
                                                    >
                                                        <Table.Td>
                                                            {tableRowNumber(
                                                                withdrawalPage,
                                                                10,
                                                                index,
                                                            )}
                                                        </Table.Td>
                                                        <Table.Td>
                                                            {formatDateTime(
                                                                withdrawal.createdAt,
                                                            )}
                                                        </Table.Td>
                                                        <Table.Td className='admin-table-value'>
                                                            {accountingMoney(
                                                                withdrawal.amount,
                                                                withdrawal.currency,
                                                            )}
                                                        </Table.Td>
                                                        <Table.Td>
                                                            <Badge
                                                                color={
                                                                    withdrawal.status ===
                                                                    'paid'
                                                                        ? 'green'
                                                                        : withdrawal.status ===
                                                                            'rejected'
                                                                          ? 'red'
                                                                          : 'orange'
                                                                }
                                                            >
                                                                {
                                                                    withdrawal.status
                                                                }
                                                            </Badge>
                                                        </Table.Td>
                                                        <Table.Td>
                                                            {withdrawal.reference ||
                                                                'Not recorded'}
                                                        </Table.Td>
                                                        <Table.Td className='admin-table-actions'>
                                                            <TableRowActions
                                                                actions={[
                                                                    {
                                                                        label: 'Audit history',
                                                                        icon: (
                                                                            <MdHistory
                                                                                size={
                                                                                    18
                                                                                }
                                                                            />
                                                                        ),
                                                                        onClick:
                                                                            () =>
                                                                                setAuditId(
                                                                                    withdrawal.id,
                                                                                ),
                                                                    },
                                                                    ...(withdrawal.status ===
                                                                    'reserved'
                                                                        ? [
                                                                              {
                                                                                  label: 'Approve',
                                                                                  icon: (
                                                                                      <MdCheck
                                                                                          size={
                                                                                              18
                                                                                          }
                                                                                      />
                                                                                  ),
                                                                                  onClick:
                                                                                      () =>
                                                                                          setAction(
                                                                                              {
                                                                                                  action: 'approve',
                                                                                                  withdrawal,
                                                                                              },
                                                                                          ),
                                                                              },
                                                                          ]
                                                                        : []),
                                                                    ...([
                                                                        'reserved',
                                                                        'approved',
                                                                    ].includes(
                                                                        withdrawal.status,
                                                                    )
                                                                        ? [
                                                                              {
                                                                                  label: 'Reject',
                                                                                  icon: (
                                                                                      <MdClose
                                                                                          size={
                                                                                              18
                                                                                          }
                                                                                      />
                                                                                  ),
                                                                                  color: 'red',
                                                                                  onClick:
                                                                                      () =>
                                                                                          setAction(
                                                                                              {
                                                                                                  action: 'reject',
                                                                                                  withdrawal,
                                                                                              },
                                                                                          ),
                                                                              },
                                                                          ]
                                                                        : []),
                                                                    ...(withdrawal.status ===
                                                                    'approved'
                                                                        ? [
                                                                              {
                                                                                  label: 'Record payout',
                                                                                  icon: (
                                                                                      <MdPayments
                                                                                          size={
                                                                                              18
                                                                                          }
                                                                                      />
                                                                                  ),
                                                                                  onClick:
                                                                                      () =>
                                                                                          setAction(
                                                                                              {
                                                                                                  action: 'paid',
                                                                                                  withdrawal,
                                                                                              },
                                                                                          ),
                                                                              },
                                                                          ]
                                                                        : []),
                                                                ]}
                                                            />
                                                        </Table.Td>
                                                    </AccountingRow>
                                                ),
                                            )}
                                        </AccountingTable>
                                    )}
                                </Stack>
                            </Tabs.Panel>
                            <Tabs.Panel value='portal' pt='md'>
                                <AffiliatePortalAccess
                                    key={id}
                                    affiliate={data.affiliate}
                                    linkRequest={linkAccountRequest}
                                    onLinkRequestHandled={() =>
                                        setLinkAccountRequest(0)
                                    }
                                    onDialogChange={setPortalDialogOpen}
                                />
                            </Tabs.Panel>
                        </Tabs>
                    </>
                ) : null}
                {editing && data && (
                    <AffiliateForm
                        affiliate={data.affiliate}
                        onClose={() => setEditing(false)}
                        onSaved={(updated) => {
                            setEditing(false);
                            onAffiliateUpdated?.(updated);
                            refresh('Affiliate updated.');
                        }}
                    />
                )}
                {addingAgreement && (
                    <AgreementForm
                        affiliateId={id}
                        onClose={() => setAddingAgreement(false)}
                        onSaved={() => {
                            setAddingAgreement(false);
                            setAgreementPage(1);
                            refresh();
                            notifications.show({
                                color: 'green',
                                title: 'Commission agreement added',
                                message:
                                    'Prospective agreement added. Historical earnings are unchanged.',
                            });
                        }}
                    />
                )}
                {action && data && (
                    <WithdrawalForm
                        key={`${id}:${action.action}:${action.withdrawal?.id ?? 'request'}`}
                        affiliateId={id}
                        balances={data.statement.balances}
                        {...action}
                        onClose={() => setAction(null)}
                        onSaved={() => {
                            setAction(null);
                            setWithdrawalPage(1);
                            setStatementPage(1);
                            refresh(
                                {
                                    request:
                                        'Withdrawal requested. Funds are reserved; no money was sent.',
                                    approve:
                                        'Withdrawal approved for manual processing. No money was sent.',
                                    reject: 'Withdrawal rejected. Reserved funds returned to the available balance.',
                                    paid: 'External payout recorded. No money was transferred by Radii.',
                                }[action.action],
                            );
                        }}
                    />
                )}
                {auditId && (
                    <WithdrawalAudit
                        affiliateId={id}
                        withdrawalId={auditId}
                        onClose={() => setAuditId(null)}
                    />
                )}
                <Modal
                    opened={statusModal}
                    onClose={() => !statusBusy && setStatusModal(false)}
                    title={
                        <Group gap='sm' wrap='nowrap'>
                            <ThemeIcon
                                size={38}
                                radius='md'
                                variant='light'
                                color={active ? 'orange' : 'blue'}
                            >
                                {active ? (
                                    <MdArchive size={22} aria-hidden />
                                ) : (
                                    <MdUnarchive size={22} aria-hidden />
                                )}
                            </ThemeIcon>
                            <Stack gap={2}>
                                <Text fw={600}>
                                    {active
                                        ? 'Archive affiliate'
                                        : 'Reactivate affiliate'}
                                </Text>
                                <Text size='xs' c='dimmed'>
                                    {active
                                        ? 'Pause new accounting activity, keep existing records'
                                        : 'Resume activity without changing past earnings'}
                                </Text>
                            </Stack>
                        </Group>
                    }
                    size='lg'
                    closeOnClickOutside={!statusBusy}
                    closeOnEscape={!statusBusy}
                >
                    <Stack>
                        {statusError && (
                            <Alert color='red' role='alert'>
                                {statusError}
                            </Alert>
                        )}
                        <Card withBorder radius='md' padding='md'>
                            <Group
                                justify='space-between'
                                gap='sm'
                                align='flex-start'
                            >
                                <Stack gap={3} miw={0}>
                                    <Text
                                        fw={600}
                                        style={{ overflowWrap: 'anywhere' }}
                                    >
                                        {data?.affiliate.name}
                                    </Text>
                                    {data?.email && (
                                        <Text
                                            size='sm'
                                            c='dimmed'
                                            style={{ overflowWrap: 'anywhere' }}
                                        >
                                            {data.email}
                                        </Text>
                                    )}
                                </Stack>
                                <Badge
                                    variant='light'
                                    color={active ? 'green' : 'gray'}
                                >
                                    {active ? 'Active' : 'Archived'}
                                </Badge>
                            </Group>
                        </Card>
                        <SimpleGrid
                            cols={{ base: 1, xs: 2 }}
                            spacing='lg'
                            py='xs'
                        >
                            <Stack gap={4}>
                                <Text size='sm' fw={600}>
                                    {active
                                        ? 'New activity stops'
                                        : 'New activity resumes'}
                                </Text>
                                <Text size='sm' c='dimmed'>
                                    {active
                                        ? 'New commission accrual and withdrawal requests are stopped for this affiliate.'
                                        : 'New commission accrual and withdrawal requests resume under applicable agreements.'}
                                </Text>
                            </Stack>
                            <Stack gap={4}>
                                <Text size='sm' fw={600}>
                                    {active
                                        ? 'Existing records stay'
                                        : 'Past earnings stay unchanged'}
                                </Text>
                                <Text size='sm' c='dimmed'>
                                    {active
                                        ? 'Earnings, reserved funds and audit history are retained. Existing withdrawals can still be processed.'
                                        : 'Historical earnings are not recalculated. Separate portal access revocations remain in effect.'}
                                </Text>
                            </Stack>
                        </SimpleGrid>
                        <Checkbox
                            className={classes.approvalConfirmation}
                            label='I confirm this affiliate status change.'
                            checked={statusConfirmed}
                            onChange={(event) =>
                                setStatusConfirmed(event.currentTarget.checked)
                            }
                            disabled={statusBusy}
                        />
                        <Divider />
                        <Group
                            justify='flex-end'
                            className={classes.approvalActions}
                        >
                            <Button
                                variant='default'
                                disabled={statusBusy}
                                onClick={() => setStatusModal(false)}
                            >
                                Cancel
                            </Button>
                            <Button
                                onClick={() => void changeStatus()}
                                disabled={!statusConfirmed}
                                loading={statusBusy}
                                color={active ? 'orange' : 'blue'}
                            >
                                {active
                                    ? 'Archive affiliate'
                                    : 'Reactivate affiliate'}
                            </Button>
                        </Group>
                    </Stack>
                </Modal>
            </Stack>
        </Drawer>
    );
}

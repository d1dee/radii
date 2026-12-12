import {
    Badge,
    Center,
    Code,
    Divider,
    Drawer,
    Grid,
    Group,
    Loader,
    Stack,
    Text,
    Timeline,
    Title,
} from '@mantine/core';
import { ArchivedPackageBadge } from '@/components/Packages/ArchivedPackageBadge';
import { ResourceLoader } from '@/components/Layout/LoadingContent';
import type { ReactNode } from 'react';
import { useEffect, useState } from 'react';
import { MdHistory } from 'react-icons/md';
import { AccountingEmptyState } from '@/components/Accounting/AccountingTable';

import {
    getAdminPayment,
    reconcileAdminPayment,
    type AdminPaymentDetail,
    type AdminPaymentEvent,
    type PackagePaymentStatus,
} from '@/lib/api';
import {
    formatDateTime,
    formatMoney,
    formatPackageTitle,
    formatPaymentAmount,
} from '@/lib/format';

const STATUS_BADGE: Record<
    PackagePaymentStatus,
    { color: string; label: string }
> = {
    paid: { color: 'green', label: 'Paid' },
    pending: { color: 'orange', label: 'Pending' },
    failed: { color: 'red', label: 'Failed' },
};

function DetailItem({ label, value }: { label: string; value: ReactNode }) {
    return (
        <Stack gap={2}>
            <Text size='xs' c='dimmed'>
                {label}
            </Text>
            <Text size='sm' fw={500} style={{ overflowWrap: 'anywhere' }}>
                {value}
            </Text>
        </Stack>
    );
}

function eventTitle(event: AdminPaymentEvent) {
    return event.eventType
        .split('_')
        .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
        .join(' ');
}

function PaymentEvent({ event }: { event: AdminPaymentEvent }) {
    const isCallback = event.eventType.includes('callback');

    return (
        <Timeline.Item
            color={isCallback ? 'blue' : 'gray'}
            title={
                <Group gap='xs'>
                    <Text size='sm' fw={600}>
                        {eventTitle(event)}
                    </Text>
                    {isCallback ? (
                        <Badge size='xs' variant='light'>
                            Callback
                        </Badge>
                    ) : null}
                </Group>
            }
        >
            <Stack gap={4} mt={4}>
                {event.message ? <Text size='sm'>{event.message}</Text> : null}
                <Group gap='lg'>
                    {event.resultCode ? (
                        <Text size='xs' c='dimmed'>
                            Result code: {event.resultCode}
                        </Text>
                    ) : null}
                    {event.transactionStatus ? (
                        <Text size='xs' c='dimmed'>
                            Provider status: {event.transactionStatus}
                        </Text>
                    ) : null}
                    {event.amount !== null ? (
                        <Text size='xs' c='dimmed'>
                            Amount: {formatMoney(event.amount)}
                        </Text>
                    ) : null}
                </Group>
                {event.receipt ? (
                    <Text size='xs' c='dimmed'>
                        Receipt: <Code>{event.receipt}</Code>
                    </Text>
                ) : null}
                {event.providerRequestId ? (
                    <Text size='xs' c='dimmed'>
                        Request ID: <Code>{event.providerRequestId}</Code>
                    </Text>
                ) : null}
                {event.providerConversationId ? (
                    <Text size='xs' c='dimmed'>
                        Conversation ID:{' '}
                        <Code>{event.providerConversationId}</Code>
                    </Text>
                ) : null}
                {event.transactionDate ? (
                    <Text size='xs' c='dimmed'>
                        Provider time: {event.transactionDate}
                    </Text>
                ) : null}
                <Text size='xs' c='dimmed'>
                    Recorded {formatDateTime(event.createdAt)} via{' '}
                    {event.provider}
                </Text>
            </Stack>
        </Timeline.Item>
    );
}

export function PaymentDetailsDrawer({
    paymentId,
    onClose,
}: {
    paymentId: string | null;
    onClose: () => void;
}) {
    const [payment, setPayment] = useState<AdminPaymentDetail | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [querying, setQuerying] = useState(false);
    const [queryError, setQueryError] = useState<string | null>(null);

    useEffect(() => {
        if (!paymentId) return;

        let ignore = false;
        let refreshTimer: ReturnType<typeof setTimeout> | undefined;
        setPayment(null);
        setError(null);
        setQuerying(false);
        setQueryError(null);

        void getAdminPayment(paymentId).then(async (result) => {
            if (ignore) return;
            if (!result.success) {
                setError(result.message);
                return;
            }
            if (!result.data) {
                setError('Failed to load payment details');
                return;
            }
            setPayment(result.data);
            if (
                result.data.status !== 'paid' ||
                result.data.providerTransactionId ||
                !result.data.canQueryStatus
            ) return;

            setQuerying(true);
            const reconciliation = await reconcileAdminPayment(paymentId);
            if (ignore) return;
            setQuerying(false);
            if (reconciliation.success && reconciliation.data) {
                setPayment(reconciliation.data);
                if (reconciliation.data.status === 'paid' && !reconciliation.data.providerTransactionId) {
                    // Read our stored details while awaiting the async M-Pesa
                    // report callback; do not issue another provider query.
                    let attempts = 0;
                    const refreshReceipt = async () => {
                        const refreshed = await getAdminPayment(paymentId);
                        if (ignore) return;
                        if (!refreshed.success || !refreshed.data) {
                            setQuerying(false);
                            setQueryError(
                                refreshed.success
                                    ? 'Failed to refresh payment details'
                                    : refreshed.message,
                            );
                            return;
                        }
                        setPayment(refreshed.data);
                        attempts += 1;
                        if (
                            refreshed.data.providerTransactionId ||
                            refreshed.data.status !== 'paid' ||
                            attempts >= 15
                        ) {
                            setQuerying(false);
                            return;
                        }
                        refreshTimer = setTimeout(() => void refreshReceipt(), 2000);
                    };
                    setQuerying(true);
                    refreshTimer = setTimeout(() => void refreshReceipt(), 2000);
                }
            } else {
                setQueryError(
                    reconciliation.success
                        ? 'Failed to refresh payment details'
                        : reconciliation.message,
                );
            }
        });

        let refreshing = false;
        const timer = setInterval(async () => {
            if (refreshing) return;
            refreshing = true;
            const result = await getAdminPayment(paymentId);
            refreshing = false;
            if (ignore || !result.success || !result.data) return;
            setError(null);
            setPayment(result.data);
        }, 10_000);

        return () => {
            ignore = true;
            clearInterval(timer);
            clearTimeout(refreshTimer);
        };
    }, [paymentId]);

    const statusBadge = payment ? STATUS_BADGE[payment.status] : null;

    return (
        <Drawer
            opened={paymentId !== null}
            onClose={onClose}
            position='right'
            size='xl'
            styles={{
                body: { overflowWrap: 'anywhere' },
                title: { minWidth: 0, flex: 1 },
                close: { flexShrink: 0 },
            }}
            title={
                <Title component='span' order={4}>
                    Payment details
                </Title>
            }
        >
            {error ? (
                <Text c='red'>{error}</Text>
            ) : !payment || !statusBadge ? (
                <Center py='xl'>
                    <ResourceLoader label='Loading payment details' />
                </Center>
            ) : (
                <Stack gap='lg'>
                    {querying ? (
                        <Group gap='xs' role='status'>
                            <Loader size='xs' />
                            <Text size='sm' c='dimmed'>
                                Retrieving the M-Pesa transaction reference...
                            </Text>
                        </Group>
                    ) : null}
                    {queryError ? <Text size='sm' c='red'>{queryError}</Text> : null}
                    <Group gap='xs'>
                        <Badge color={statusBadge.color} variant='light'>
                            {statusBadge.label}
                        </Badge>
                        {payment.packageType ? (
                            <Badge color='grape' variant='light'>
                                {payment.packageType.toUpperCase()}
                            </Badge>
                        ) : null}
                        {payment.provider ? (
                            <Badge variant='outline'>
                                {payment.provider?.split('-')[0]}
                            </Badge>
                        ) : null}
                    </Group>

                    <Grid>
                        <Grid.Col span={12}>
                            <DetailItem
                                label='Payment ID'
                                value={<Code>{payment.id}</Code>}
                            />
                        </Grid.Col>
                        <Grid.Col span={{ base: 12, sm: 6 }}>
                            <DetailItem
                                label='Customer'
                                value={payment.userName ?? 'Unnamed customer'}
                            />
                        </Grid.Col>
                        <Grid.Col span={{ base: 12, sm: 6 }}>
                            <DetailItem
                                label='Phone number'
                                value={payment.phoneNumber}
                            />
                        </Grid.Col>
                        <Grid.Col span={{ base: 12, sm: 6 }}>
                            <DetailItem
                                label='Package'
                                value={
                                    <Group gap='xs' wrap='nowrap' maw={320} className='admin-package-label'>
                                        <Text
                                            size='sm'
                                            fw={500}
                                            truncate
                                            maw={220}
                                            style={{ minWidth: 0, flexShrink: 1 }}
                                            title={formatPackageTitle(payment.packageTitle, payment.packageCategory)}
                                        >
                                            {formatPackageTitle(
                                                payment.packageTitle,
                                                payment.packageCategory,
                                            )}
                                        </Text>
                                        <ArchivedPackageBadge
                                            archivedAt={
                                                payment.packageArchivedAt
                                            }
                                        />
                                    </Group>
                                }
                            />
                        </Grid.Col>
                        <Grid.Col span={{ base: 12, sm: 6 }}>
                            <DetailItem
                                label='NAS device'
                                value={payment.nasDeviceName}
                            />
                        </Grid.Col>
                        <Grid.Col span={{ base: 12, sm: 6 }}>
                            <DetailItem
                                label='Amount'
                                value={formatPaymentAmount(payment.amount)}
                            />
                        </Grid.Col>
                        <Grid.Col span={{ base: 12, sm: 6 }}>
                            <DetailItem
                                label='Created'
                                value={formatDateTime(payment.createdAt)}
                            />
                        </Grid.Col>
                        <Grid.Col span={{ base: 12, sm: 6 }}>
                            <DetailItem
                                label='Last updated'
                                value={formatDateTime(payment.updatedAt)}
                            />
                        </Grid.Col>
                        <Grid.Col span={{ base: 12, sm: 6 }}>
                            <DetailItem
                                label='Transaction status'
                                value={
                                    payment.transactionStatus ?? 'Not created'
                                }
                            />
                        </Grid.Col>
                        {payment.description ? (
                            <Grid.Col span={12}>
                                <DetailItem
                                    label='Description'
                                    value={payment.description}
                                />
                            </Grid.Col>
                        ) : null}
                    </Grid>

                    <Divider
                        label={<Title order={5}>Provider references</Title>}
                        labelPosition='left'
                    />

                    <Grid>
                        <Grid.Col span={{ base: 12, sm: 6 }}>
                            <DetailItem
                                label='Receipt / transaction ID'
                                value={
                                    payment.providerTransactionId ? (
                                        <Code>
                                            {payment.providerTransactionId}
                                        </Code>
                                    ) : (
                                        'Not available'
                                    )
                                }
                            />
                        </Grid.Col>
                        <Grid.Col span={{ base: 12, sm: 6 }}>
                            <DetailItem
                                label='Checkout reference'
                                value={
                                    payment.providerReference ? (
                                        <Code>{payment.providerReference}</Code>
                                    ) : (
                                        'Not available'
                                    )
                                }
                            />
                        </Grid.Col>
                    </Grid>

                    <Divider
                        label={<Title order={5}>Payment events</Title>}
                        labelPosition='left'
                    />

                    <Text size='xs' c='dimmed'>
                        Raw callback payloads and customer-sensitive provider
                        fields are hidden.
                    </Text>
                    {payment.events.length === 0 ? (
                        <AccountingEmptyState
                            icon={<MdHistory size={28} aria-hidden />}
                            title='No provider events'
                            description='Provider events recorded for this payment will appear here.'
                        />
                    ) : (
                        <Timeline
                            active={payment.events.length}
                            bulletSize={18}
                        >
                            {payment.events.map((event) => (
                                <PaymentEvent key={event.id} event={event} />
                            ))}
                        </Timeline>
                    )}
                </Stack>
            )}
        </Drawer>
    );
}

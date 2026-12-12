import {
    Alert,
    Badge,
    Button,
    Card,
    Center,
    Divider,
    Group,
    Loader,
    Modal,
    SimpleGrid,
    Stack,
    Text,
    ThemeIcon,
    Timeline,
} from '@mantine/core';
import { useEffect, useState, type ReactNode } from 'react';
import { MdHistory } from 'react-icons/md';
import { getWithdrawal, type WithdrawalDetail } from '@/lib/accountingApi';
import { accountingMoney } from '@/lib/accountingMoney';
import { formatDateTime } from '@/lib/format';
import classes from './Accounting.module.css';
import { AccountingEmptyState } from './AccountingTable';

function AuditField({
    label,
    children,
}: {
    label: string;
    children: ReactNode;
}) {
    return (
        <div>
            <Text component='dt' size='xs' c='dimmed' mb={3}>
                {label}
            </Text>
            <Text
                component='dd'
                size='sm'
                m={0}
                className={classes.statementFieldValue}
            >
                {children}
            </Text>
        </div>
    );
}

export function WithdrawalAudit({
    affiliateId,
    withdrawalId,
    onClose,
}: {
    affiliateId: string;
    withdrawalId: string;
    onClose: () => void;
}) {
    const [data, setData] = useState<WithdrawalDetail | null>(null);
    const [error, setError] = useState('');
    const [revision, setRevision] = useState(0);
    useEffect(() => {
        let cancelled = false;
        setData(null);
        setError('');
        void getWithdrawal(affiliateId, withdrawalId).then((result) => {
            if (cancelled) return;
            if (result.success && result.data) setData(result.data);
            else
                setError(
                    result.success
                        ? 'No withdrawal history returned.'
                        : result.message,
                );
        });
        return () => {
            cancelled = true;
        };
    }, [affiliateId, withdrawalId, revision]);
    return (
        <Modal
            opened
            onClose={onClose}
            title={
                <Group gap='sm' wrap='nowrap'>
                    <ThemeIcon
                        size={38}
                        radius='md'
                        variant='light'
                        color='blue'
                    >
                        <MdHistory size={22} aria-hidden />
                    </ThemeIcon>
                    <Stack gap={2}>
                        <Text fw={600}>Withdrawal audit history</Text>
                        <Text size='xs' c='dimmed'>
                            Reserved destination and recorded request activity
                        </Text>
                    </Stack>
                </Group>
            }
            size='lg'
        >
            <Stack>
                {error ? (
                    <Alert color='red' role='alert'>
                        {error}
                        <Button
                            variant='subtle'
                            onClick={() => setRevision((value) => value + 1)}
                        >
                            Retry
                        </Button>
                    </Alert>
                ) : !data ? (
                    <Stack align='center' gap='sm' py='xl' role='status'>
                        <Center>
                            <Loader />
                        </Center>
                        <Text size='sm' c='dimmed'>
                            Loading withdrawal history
                        </Text>
                    </Stack>
                ) : (
                    <Stack>
                        <Card withBorder radius='md' padding='md'>
                            <Stack gap='md'>
                                <Group
                                    justify='space-between'
                                    align='flex-start'
                                >
                                    <Stack gap={3} miw={0}>
                                        <Text size='xs' c='dimmed'>
                                            Requested amount
                                        </Text>
                                        <Text
                                            size='xl'
                                            fw={600}
                                            className={classes.statementAmount}
                                        >
                                            {accountingMoney(
                                                data.withdrawal.amount,
                                                data.withdrawal.currency,
                                            )}
                                        </Text>
                                    </Stack>
                                    <Badge variant='light' tt='capitalize'>
                                        {data.withdrawal.status}
                                    </Badge>
                                </Group>
                                <Divider />
                                <SimpleGrid
                                    component='dl'
                                    cols={{ base: 1, sm: 2 }}
                                    spacing='md'
                                    m={0}
                                >
                                    <AuditField label='Request ID'>
                                        {data.withdrawal.id}
                                    </AuditField>
                                    <AuditField label='Affiliate ID'>
                                        {data.withdrawal.affiliateId}
                                    </AuditField>
                                    <AuditField label='Created'>
                                        {formatDateTime(
                                            data.withdrawal.createdAt,
                                        )}
                                    </AuditField>
                                    <AuditField label='Last updated'>
                                        {formatDateTime(
                                            data.withdrawal.updatedAt,
                                        )}
                                    </AuditField>
                                    <AuditField label='Idempotency key'>
                                        {data.withdrawal.idempotencyKey}
                                    </AuditField>
                                    {data.withdrawal.reference && (
                                        <AuditField label='Payment reference'>
                                            {data.withdrawal.reference}
                                        </AuditField>
                                    )}
                                </SimpleGrid>
                                {data.withdrawal.note && (
                                    <Stack component='dl' gap='md' m={0}>
                                        <AuditField label='Request note'>
                                            {data.withdrawal.note}
                                        </AuditField>
                                    </Stack>
                                )}
                                {data.withdrawal.evidence && (
                                    <Stack component='dl' gap='md' m={0}>
                                        <AuditField label='Payment evidence'>
                                            {data.withdrawal.evidence}
                                        </AuditField>
                                    </Stack>
                                )}
                            </Stack>
                        </Card>
                        {data.withdrawal.payoutSnapshot && (
                            <Card withBorder radius='md' padding='md'>
                                <Stack gap='md'>
                                    <Stack gap={3}>
                                        <Text size='sm' fw={600}>
                                            Reserved payout destination
                                        </Text>
                                        <Text size='xs' c='dimmed'>
                                            Immutable details saved for this
                                            request, not the current payout
                                            profile. No transfer is initiated
                                            here.
                                        </Text>
                                    </Stack>
                                    <SimpleGrid
                                        component='dl'
                                        cols={{ base: 1, sm: 2 }}
                                        spacing='md'
                                        m={0}
                                    >
                                        <AuditField label='Method'>
                                            {data.withdrawal.payoutSnapshot
                                                .method === 'mpesa'
                                                ? 'M-Pesa'
                                                : 'Bank'}
                                        </AuditField>
                                        <AuditField label='Account holder'>
                                            {
                                                data.withdrawal.payoutSnapshot
                                                    .accountName
                                            }
                                        </AuditField>
                                        <AuditField label='Destination'>
                                            {
                                                data.withdrawal.payoutSnapshot
                                                    .destination
                                            }
                                        </AuditField>
                                        <AuditField label='Profile version ID'>
                                            {
                                                data.withdrawal.payoutSnapshot
                                                    .profileId
                                            }
                                        </AuditField>
                                        <AuditField label='Verified'>
                                            {formatDateTime(
                                                data.withdrawal.payoutSnapshot
                                                    .verifiedAt,
                                            )}
                                        </AuditField>
                                        <AuditField label='Verified by admin ID'>
                                            {
                                                data.withdrawal.payoutSnapshot
                                                    .verifiedBy
                                            }
                                        </AuditField>
                                    </SimpleGrid>
                                </Stack>
                            </Card>
                        )}
                        <Stack gap='md'>
                            <Group justify='space-between'>
                                <Text size='sm' fw={600}>
                                    Audit events
                                </Text>
                                <Text size='xs' c='dimmed'>
                                    Oldest first
                                </Text>
                            </Group>
                            {data.events.length === 0 ? (
                                <AccountingEmptyState
                                    icon={<MdHistory size={28} aria-hidden />}
                                    title='No audit events yet'
                                    description='No audit events were returned for this withdrawal.'
                                />
                            ) : (
                                <Timeline bulletSize={12} lineWidth={2}>
                                    {[...data.events]
                                        .sort(
                                            (a, b) =>
                                                Date.parse(a.createdAt) -
                                                Date.parse(b.createdAt),
                                        )
                                        .map((event) => (
                                            <Timeline.Item
                                                key={event.id}
                                                title={
                                                    <Group
                                                        justify='space-between'
                                                        gap='xs'
                                                    >
                                                        <Text
                                                            size='sm'
                                                            fw={600}
                                                            tt='capitalize'
                                                        >
                                                            {event.status}
                                                        </Text>
                                                        <Text
                                                            size='xs'
                                                            c='dimmed'
                                                        >
                                                            {formatDateTime(
                                                                event.createdAt,
                                                            )}
                                                        </Text>
                                                    </Group>
                                                }
                                            >
                                                <Stack
                                                    component='dl'
                                                    gap='sm'
                                                    mt='sm'
                                                    mb='md'
                                                >
                                                    <AuditField label='Event ID'>
                                                        {event.id}
                                                    </AuditField>
                                                    {event.actorAdminId && (
                                                        <AuditField label='Admin ID'>
                                                            {event.actorAdminId}
                                                        </AuditField>
                                                    )}
                                                    {event.actorAffiliateUserId && (
                                                        <AuditField label='Affiliate identity ID'>
                                                            {
                                                                event.actorAffiliateUserId
                                                            }
                                                        </AuditField>
                                                    )}
                                                    {event.reason && (
                                                        <AuditField label='Reason'>
                                                            {event.reason}
                                                        </AuditField>
                                                    )}
                                                    {event.reference && (
                                                        <AuditField label='Reference'>
                                                            {event.reference}
                                                        </AuditField>
                                                    )}
                                                    {event.evidence && (
                                                        <AuditField label='Evidence'>
                                                            {event.evidence}
                                                        </AuditField>
                                                    )}
                                                </Stack>
                                            </Timeline.Item>
                                        ))}
                                </Timeline>
                            )}
                        </Stack>
                    </Stack>
                )}
                <Divider />
                <Group justify='flex-end' className={classes.approvalActions}>
                    <Button variant='default' onClick={onClose}>
                        Close
                    </Button>
                </Group>
            </Stack>
        </Modal>
    );
}

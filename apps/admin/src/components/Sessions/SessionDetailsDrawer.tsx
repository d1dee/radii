import {
    Badge,
    Button,
    Card,
    Center,
    Code,
    Divider,
    Drawer,
    Grid,
    Group,
    SimpleGrid,
    Stack,
    Text,
    Title,
} from '@mantine/core';
import { ArchivedPackageBadge } from '@/components/Packages/ArchivedPackageBadge';
import { ResourceLoader } from '@/components/Layout/LoadingContent';
import type { ReactNode } from 'react';
import { useEffect, useState } from 'react';
import { MdDelete, MdEdit, MdHistory } from 'react-icons/md';
import { AccountingEmptyState } from '@/components/Accounting/AccountingTable';

import {
    getAdminSession,
    type AdminSessionDetail,
    type PackagePaymentStatus,
    type SessionInfo,
} from '@/lib/api';
import {
    formatBytes,
    formatDateTime,
    formatPackageRate,
    formatPaymentAmount,
    formatSeconds,
    formatSpeed,
} from '@/lib/format';
import { SessionAdjustmentControls } from './SessionAdjustmentControls';
import { ThroughputChart } from './ThroughputChart';

const PAYMENT_STATUS_COLOR: Record<PackagePaymentStatus, string> = {
    paid: 'green',
    pending: 'orange',
    failed: 'red',
};

type ActivationEvent = NonNullable<
    AdminSessionDetail['activation']
>['events'][number];

const EVENT_LABELS: Record<ActivationEvent['type'], string> = {
    created: 'Package activated',
    reactivated: 'Activation restored',
    deactivated: 'Activation deactivated',
    limits_adjusted: 'Activation limits adjusted',
    session_timeout_adjusted: 'Session timeout adjusted',
    session_fup_activated: 'Session FUP activated',
    session_bandwidth_adjusted: 'Session bandwidth adjusted',
    session_bonus_added: 'Additional session time added',
};

function metadataNumber(metadata: Record<string, unknown>, key: string) {
    const value = metadata[key];
    return typeof value === 'number' ? value : null;
}

function metadataDate(metadata: Record<string, unknown>, key: string) {
    const value = metadata[key];
    return typeof value === 'string' ? value : null;
}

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

function LinkedCard({
    label,
    children,
}: {
    label: string;
    children: ReactNode;
}) {
    return (
        <Card withBorder padding='md' radius='md'>
            <Text size='xs' c='dimmed' mb='xs'>
                {label}
            </Text>
            <Stack gap={4}>{children}</Stack>
        </Card>
    );
}

export function SessionDetailsDrawer({
    sessionId,
    onClose,
    onAdjust,
    onDisconnect,
    adjustmentRevision,
    onAdjusted,
}: {
    sessionId: string | null;
    onClose: () => void;
    onAdjust: (session: SessionInfo) => void;
    onDisconnect: (session: SessionInfo) => void;
    adjustmentRevision: number;
    onAdjusted: () => void;
}) {
    const [detail, setDetail] = useState<AdminSessionDetail | null>(null);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        if (!sessionId) return;

        let ignore = false;
        setDetail(null);
        setError(null);

        let refreshing = false;
        const load = async () => {
            if (refreshing) return;
            refreshing = true;
            const result = await getAdminSession(sessionId);
            refreshing = false;
            if (ignore) return;
            if (!result.success) {
                setError(result.message);
                return;
            }
            if (!result.data) {
                setError('Failed to load session details');
                return;
            }
            setError(null);
            setDetail(result.data);
        };
        void load();
        const timer = setInterval(() => void load(), 10_000);

        return () => {
            ignore = true;
            clearInterval(timer);
        };
    }, [sessionId, adjustmentRevision]);

    const session = detail?.session;
    const auditItems = detail?.activation
        ? [
              ...detail.activation.events.map((event) => ({
                  kind: 'event' as const,
                  at: event.createdAt,
                  event,
              })),
              ...detail.activation.consumption.map((consumption) => ({
                  kind: 'consumption' as const,
                  at: consumption.startedAt,
                  consumption,
              })),
          ].sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime())
        : [];

    return (
        <Drawer
            opened={sessionId !== null}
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
                        style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}
                    >
                        Session details
                    </Title>
                    {session?.live ? (
                        <Group gap='xs' wrap='nowrap' style={{ flexShrink: 0 }}>
                            <Button
                                size='xs'
                                variant='light'
                                aria-label='Adjust session'
                                leftSection={<MdEdit size={16} />}
                                onClick={() => onAdjust(session)}
                            >
                                Adjust
                            </Button>
                            <Button
                                size='xs'
                                color='red'
                                variant='light'
                                leftSection={<MdDelete size={16} />}
                                onClick={() => onDisconnect(session)}
                            >
                                Disconnect
                            </Button>
                        </Group>
                    ) : null}
                </Group>
            }
        >
            {error && !detail ? (
                <Text c='red'>{error}</Text>
            ) : !detail || !session ? (
                <Center py='xl'>
                    <ResourceLoader label='Loading session details' />
                </Center>
            ) : (
                <Stack gap='lg'>
                    <Group justify='space-between' align='center'>
                        <Group gap='xs'>
                            <Badge
                                color={session.live ? 'green' : 'gray'}
                                variant='light'
                            >
                                {session.live ? 'Live' : 'Ended'}
                            </Badge>
                            {detail.adjustments.fairUsage.active ? (
                                <Badge color='orange' variant='filled'>
                                    Under FUP
                                </Badge>
                            ) : null}
                            {session.serviceType ? (
                                <Badge variant='outline'>
                                    {session.serviceType}
                                </Badge>
                            ) : null}
                            {session.framedProtocol ? (
                                <Badge variant='outline'>
                                    {session.framedProtocol}
                                </Badge>
                            ) : null}
                        </Group>
                    </Group>

                    <Divider
                        label={<Title order={5}>Connection</Title>}
                        labelPosition='left'
                    />

                    <Grid>
                        <Grid.Col span={{ base: 12, sm: 6 }}>
                            <DetailItem
                                label='RADIUS username'
                                value={session.username || '—'}
                            />
                        </Grid.Col>
                        <Grid.Col span={{ base: 12, sm: 6 }}>
                            <DetailItem
                                label='Accounting session ID'
                                value={<Code>{session.acctSessionId}</Code>}
                            />
                        </Grid.Col>
                        <Grid.Col span={{ base: 12, sm: 6 }}>
                            <DetailItem
                                label='Client IP'
                                value={session.framedIpAddress ?? '—'}
                            />
                        </Grid.Col>
                        <Grid.Col span={{ base: 12, sm: 6 }}>
                            <DetailItem
                                label='Client MAC'
                                value={session.callingStationId ?? '—'}
                            />
                        </Grid.Col>
                        <Grid.Col span={{ base: 12, sm: 6 }}>
                            <DetailItem
                                label='Called station'
                                value={session.calledStationId ?? '—'}
                            />
                        </Grid.Col>
                        <Grid.Col span={{ base: 12, sm: 6 }}>
                            <DetailItem
                                label='NAS port'
                                value={
                                    [session.nasPortId, session.nasPortType]
                                        .filter(Boolean)
                                        .join(' · ') || '—'
                                }
                            />
                        </Grid.Col>
                        <Grid.Col span={{ base: 12, sm: 6 }}>
                            <DetailItem
                                label='Started'
                                value={
                                    session.startedAt
                                        ? formatDateTime(session.startedAt)
                                        : '—'
                                }
                            />
                        </Grid.Col>
                        <Grid.Col span={{ base: 12, sm: 6 }}>
                            <DetailItem
                                label={session.live ? 'Last update' : 'Ended'}
                                value={
                                    session.live
                                        ? session.updatedAt
                                            ? formatDateTime(session.updatedAt)
                                            : '—'
                                        : session.stoppedAt
                                          ? formatDateTime(session.stoppedAt)
                                          : '—'
                                }
                            />
                        </Grid.Col>
                        {!session.live ? (
                            <Grid.Col span={{ base: 12, sm: 6 }}>
                                <DetailItem
                                    label='Termination cause'
                                    value={session.terminateCause ?? '—'}
                                />
                            </Grid.Col>
                        ) : null}
                        <Grid.Col span={{ base: 12, sm: 6 }}>
                            <DetailItem
                                label='Connection info'
                                value={
                                    session.connectInfoStop ??
                                    session.connectInfoStart ??
                                    '—'
                                }
                            />
                        </Grid.Col>
                    </Grid>

                    <Divider
                        label={<Title order={5}>Usage</Title>}
                        labelPosition='left'
                    />

                    <SimpleGrid cols={{ base: 2, sm: 4 }}>
                        <LinkedCard label='Duration'>
                            <Text fw={700}>
                                {formatSeconds(session.seconds)}
                            </Text>
                        </LinkedCard>
                        <LinkedCard label='Total data'>
                            <Text fw={700}>
                                {formatBytes(session.totalOctets)}
                            </Text>
                        </LinkedCard>
                        <LinkedCard label='Download / upload'>
                            <Text fw={700} size='sm'>
                                {formatBytes(session.outputOctets)} /{' '}
                                {formatBytes(session.inputOctets)}
                            </Text>
                        </LinkedCard>
                        <LinkedCard label='Session lifetime average'>
                            <Text fw={700}>
                                {formatSpeed(session.avgSpeedBps)}
                            </Text>
                        </LinkedCard>
                    </SimpleGrid>

                    {sessionId ? <ThroughputChart key={sessionId} kind='session' id={sessionId} /> : null}

                    <Divider
                        label={<Title order={5}>Linked records</Title>}
                        labelPosition='left'
                    />
                    {detail.activation ? (
                        <LinkedCard label='Activation'>
                            <Group justify='space-between' align='flex-start'>
                                <Code>{detail.activation.id}</Code>
                                <Text size='xs' c='dimmed'>
                                    {formatDateTime(
                                        detail.activation.activatedAt,
                                    )}{' '}
                                    to{' '}
                                    {formatDateTime(detail.activation.expireAt)}
                                </Text>
                            </Group>
                            <SimpleGrid cols={{ base: 1, sm: 3 }} mt='sm'>
                                <DetailItem
                                    label={
                                        detail.activation.balance.mode ===
                                        'cumulative'
                                            ? 'Total allowance'
                                            : 'Validity window'
                                    }
                                    value={formatSeconds(
                                        detail.activation.balance.totalSeconds,
                                    )}
                                />
                                <DetailItem
                                    label={
                                        detail.adjustments.timeBank
                                            ? 'Bucket usage'
                                            : 'Accounting usage'
                                    }
                                    value={formatSeconds(
                                        detail.activation.balance.usedSeconds,
                                    )}
                                />
                                <DetailItem
                                    label={
                                        detail.activation.balance.mode ===
                                        'cumulative'
                                            ? 'Balance remaining'
                                            : 'Validity remaining'
                                    }
                                    value={formatSeconds(
                                        detail.activation.balance
                                            .remainingSeconds,
                                    )}
                                />
                            </SimpleGrid>
                        </LinkedCard>
                    ) : null}

                    <SimpleGrid cols={{ base: 1, sm: 2 }}>
                        <LinkedCard label='NAS device'>
                            <Text fw={600}>{detail.nasDevice.name}</Text>
                            <Text size='sm' c='dimmed'>
                                {session.nasIpAddress}
                                {detail.nasDevice.location
                                    ? ` · ${detail.nasDevice.location}`
                                    : ''}
                            </Text>
                            <Code>{detail.nasDevice.id}</Code>
                        </LinkedCard>

                        <LinkedCard label='Customer'>
                            {detail.customer ? (
                                <>
                                    <Text fw={600}>
                                        {detail.customer.name ||
                                            'Unnamed customer'}
                                    </Text>
                                    <Text size='sm' c='dimmed'>
                                        {detail.customer.phoneNumber}
                                    </Text>
                                    <Code>{detail.customer.id}</Code>
                                </>
                            ) : (
                                <Text size='sm' c='dimmed'>
                                    No activation correlation was recorded.
                                </Text>
                            )}
                        </LinkedCard>

                        {detail.serviceAccount ? (
                            <LinkedCard label='PPPoE service account'>
                                <>
                                    <Group gap='xs'>
                                        <Text fw={600}>
                                            {detail.serviceAccount.label ||
                                                detail.serviceAccount.username}
                                        </Text>
                                        <Badge size='xs' variant='light'>
                                            {detail.serviceAccount.status}
                                        </Badge>
                                    </Group>
                                    <Text size='sm' c='dimmed'>
                                        {detail.serviceAccount.username}
                                    </Text>
                                    <Text size='sm' c='dimmed'>
                                        Last used:{' '}
                                        {detail.serviceAccount.lastUsedAt
                                            ? formatDateTime(
                                                  detail.serviceAccount
                                                      .lastUsedAt,
                                              )
                                            : 'Never'}
                                    </Text>
                                    <Code>{detail.serviceAccount.id}</Code>
                                </>
                            </LinkedCard>
                        ) : null}

                        <LinkedCard label='Package'>
                            {detail.package ? (
                                <>
                                    <Group gap='xs'>
                                        <Text fw={600}>
                                            {detail.package.title}
                                        </Text>
                                        <Badge size='xs' variant='light'>
                                            {detail.package.type.toUpperCase()}
                                        </Badge>
                                        <ArchivedPackageBadge
                                            archivedAt={
                                                detail.package.archivedAt
                                            }
                                        />
                                    </Group>
                                    <Text size='sm' c='dimmed'>
                                        {detail.package.category}
                                    </Text>
                                    <Code>{detail.package.id}</Code>
                                </>
                            ) : (
                                <Text size='sm' c='dimmed'>
                                    No package could be linked.
                                </Text>
                            )}
                        </LinkedCard>

                        <LinkedCard label='Payment'>
                            {detail.payment ? (
                                <>
                                    <Group gap='xs'>
                                        <Text fw={600}>
                                            {formatPaymentAmount(
                                                detail.payment.amount,
                                            )}
                                        </Text>
                                        <Badge
                                            size='xs'
                                            variant='light'
                                            color={
                                                PAYMENT_STATUS_COLOR[
                                                    detail.payment.status
                                                ]
                                            }
                                        >
                                            {detail.payment.status}
                                        </Badge>
                                    </Group>
                                    <Text size='sm' c='dimmed'>
                                        {formatDateTime(
                                            detail.payment.createdAt,
                                        )}
                                    </Text>
                                    <Code>{detail.payment.id}</Code>
                                </>
                            ) : (
                                <Text size='sm' c='dimmed'>
                                    No payment could be linked.
                                </Text>
                            )}
                        </LinkedCard>
                    </SimpleGrid>

                    {session.live ? (
                        <>
                            <Divider
                                label={<Title order={5}>Adjust session</Title>}
                                labelPosition='left'
                            />
                            <Card withBorder padding='md' radius='md'>
                                <Stack gap='4'>
                                    <SessionAdjustmentControls
                                        key={session.radacctId}
                                        detail={detail}
                                        onAdjusted={onAdjusted}
                                    />
                                </Stack>
                            </Card>
                        </>
                    ) : null}

                    {detail.activation ? (
                        <>
                            <Divider
                                label={<Title order={5}>Activation audit</Title>}
                                labelPosition='left'
                            />
                            {auditItems.length === 0 ? (
                                <AccountingEmptyState
                                    icon={<MdHistory size={28} aria-hidden />}
                                    title='No activation history'
                                    description='No lifecycle events or accounting usage have been recorded for this activation.'
                                />
                            ) : (
                                <Stack gap='xs'>
                                    {auditItems.map((item) => {
                                        if (item.kind === 'consumption') {
                                            const usage = item.consumption;
                                            return (
                                                <Card
                                                    key={`usage-${usage.radacctId}`}
                                                    withBorder
                                                    padding='sm'
                                                    radius='md'
                                                    bg={
                                                        usage.radacctId ===
                                                        session.radacctId
                                                            ? 'var(--mantine-color-blue-light)'
                                                            : undefined
                                                    }
                                                >
                                                    <Group
                                                        justify='space-between'
                                                        align='flex-start'
                                                    >
                                                        <Stack gap={2}>
                                                            <Group gap='xs'>
                                                                <Badge
                                                                    size='xs'
                                                                    variant='light'
                                                                    color='blue'
                                                                >
                                                                    Usage
                                                                </Badge>
                                                                <Text
                                                                    size='sm'
                                                                    fw={600}
                                                                >
                                                                    {detail
                                                                        .adjustments
                                                                        .timeBank
                                                                        ? 'Bucket consumed '
                                                                        : 'Session consumed '}
                                                                    {formatSeconds(
                                                                        detail
                                                                            .adjustments
                                                                            .timeBank
                                                                            ? usage.bankChargedSeconds
                                                                            : usage.seconds,
                                                                    )}
                                                                </Text>
                                                            </Group>
                                                            {detail.adjustments
                                                                .timeBank &&
                                                            usage.bankWaivedSeconds >
                                                                0 ? (
                                                                <Text
                                                                    size='xs'
                                                                    c='dimmed'
                                                                >
                                                                    Connected{' '}
                                                                    {formatSeconds(
                                                                        usage.seconds,
                                                                    )}
                                                                    ; additional
                                                                    time
                                                                    consumed{' '}
                                                                    {formatSeconds(
                                                                        usage.bankWaivedSeconds,
                                                                    )}
                                                                </Text>
                                                            ) : null}
                                                            <Text
                                                                size='xs'
                                                                c='dimmed'
                                                            >
                                                                {formatBytes(
                                                                    usage.totalOctets,
                                                                )}{' '}
                                                                ·{' '}
                                                                {usage.callingStationId ??
                                                                    usage.framedIpAddress ??
                                                                    'Unknown device'}
                                                                {usage.terminateCause
                                                                    ? ` · ${usage.terminateCause}`
                                                                    : ''}
                                                            </Text>
                                                        </Stack>
                                                        <Text
                                                            size='xs'
                                                            c='dimmed'
                                                            ta='right'
                                                        >
                                                            {formatDateTime(
                                                                usage.startedAt,
                                                            )}
                                                            {usage.stoppedAt
                                                                ? ` to ${formatDateTime(usage.stoppedAt)}`
                                                                : ' · Live'}
                                                        </Text>
                                                    </Group>
                                                </Card>
                                            );
                                        }

                                        const event = item.event;
                                        const previousExpiry = metadataDate(
                                            event.metadata,
                                            'previousExpireAt',
                                        );
                                        const expiry = metadataDate(
                                            event.metadata,
                                            'expireAt',
                                        );
                                        const remaining = metadataNumber(
                                            event.metadata,
                                            'requestedRemainingSeconds',
                                        );
                                        const timeout = metadataNumber(
                                            event.metadata,
                                            'sessionTimeoutSeconds',
                                        );
                                        const additional = metadataNumber(
                                            event.metadata,
                                            'additionalSeconds',
                                        );
                                        const rateLimit =
                                            typeof event.metadata.rateLimit === 'string'
                                                ? /^(\d+)k\/(\d+)k$/.exec(event.metadata.rateLimit)
                                                : null;
                                        const uploadRate = metadataNumber(event.metadata, 'uploadRate')
                                            ?? (rateLimit ? Number(rateLimit[1]) : null);
                                        const downloadRate = metadataNumber(event.metadata, 'downloadRate')
                                            ?? (rateLimit ? Number(rateLimit[2]) : null);
                                        return (
                                            <Card
                                                key={`event-${event.id}`}
                                                withBorder
                                                padding='sm'
                                                radius='md'
                                            >
                                                <Group
                                                    justify='space-between'
                                                    align='flex-start'
                                                >
                                                    <Stack gap={2}>
                                                        <Group gap='xs'>
                                                            <Badge
                                                                size='xs'
                                                                variant='light'
                                                                color='grape'
                                                            >
                                                                Audit
                                                            </Badge>
                                                            <Text
                                                                size='sm'
                                                                fw={600}
                                                            >
                                                                {
                                                                    EVENT_LABELS[
                                                                        event
                                                                            .type
                                                                    ]
                                                                }
                                                            </Text>
                                                        </Group>
                                                        <Text
                                                            size='xs'
                                                            c='dimmed'
                                                        >
                                                            {event.actor.label}{' '}
                                                            ·{' '}
                                                            {event.source.replaceAll(
                                                                '_',
                                                                ' ',
                                                            )}
                                                        </Text>
                                                        {event.type ===
                                                            'limits_adjusted' &&
                                                        expiry ? (
                                                            <Text size='xs'>
                                                                Expiry:{' '}
                                                                {previousExpiry
                                                                    ? `${formatDateTime(previousExpiry)} → `
                                                                    : ''}
                                                                {formatDateTime(
                                                                    expiry,
                                                                )}
                                                                {remaining !==
                                                                null
                                                                    ? ` · Balance set to ${formatSeconds(remaining)}`
                                                                    : ''}
                                                            </Text>
                                                        ) : null}
                                                        {event.type ===
                                                            'session_timeout_adjusted' &&
                                                        timeout !== null ? (
                                                            <Text size='xs'>
                                                                Session timeout
                                                                set to{' '}
                                                                {formatSeconds(
                                                                    timeout,
                                                                )}
                                                            </Text>
                                                        ) : null}
                                                        {event.type ===
                                                            'session_bonus_added' &&
                                                        additional !== null ? (
                                                            <Text size='xs'>
                                                                Additional time:{' '}
                                                                {formatSeconds(
                                                                    additional,
                                                                )}
                                                            </Text>
                                                        ) : null}
                                                        {(event.type === 'session_fup_activated' ||
                                                            event.type === 'session_bandwidth_adjusted') &&
                                                        downloadRate !== null && uploadRate !== null ? (
                                                            <Text size='xs'>
                                                                {event.type === 'session_fup_activated'
                                                                    ? 'FUP rate limit'
                                                                    : 'Bandwidth limit'}:{' '}
                                                                Download {formatPackageRate(downloadRate)}
                                                                {' · '}Upload {formatPackageRate(uploadRate)}
                                                            </Text>
                                                        ) : null}
                                                    </Stack>
                                                    <Text
                                                        size='xs'
                                                        c='dimmed'
                                                        ta='right'
                                                    >
                                                        {formatDateTime(
                                                            event.createdAt,
                                                        )}
                                                    </Text>
                                                </Group>
                                            </Card>
                                        );
                                    })}
                                </Stack>
                            )}
                        </>
                    ) : null}
                </Stack>
            )}
        </Drawer>
    );
}

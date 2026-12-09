import type { AffiliateJournal } from '@/lib/accountingApi';
import { accountingMoney } from '@/lib/accountingMoney';
import { formatDate, formatDateTime, formatTime } from '@/lib/format';
import {
    ActionIcon,
    Box,
    Group,
    SimpleGrid,
    Stack,
    Text,
    Table,
} from '@mantine/core';
import { MdExpandMore } from 'react-icons/md';
import { AccountingRow } from './AccountingTable';
import classes from './Accounting.module.css';

const movementLabels = {
    accrual: 'Commission earned',
    reserve: 'Withdrawal reserved',
    release: 'Reservation released',
    paid: 'External payout',
};

const movementDescriptions = {
    accrual: 'Added to available balance',
    reserve: 'Held for withdrawal',
    release: 'Returned to available balance',
    paid: 'Paid from reserved balance',
};

export function StatementEntryRow({
    entry,
    expanded,
    onToggle,
}: {
    entry: AffiliateJournal;
    expanded: boolean;
    onToggle: () => void;
}) {
    const detailsId = `statement-details-${entry.id}`;
    const label = `${expanded ? 'Hide' : 'Show'} ${movementLabels[entry.kind]} details`;
    return (
        <>
            <AccountingRow
                label={label}
                selected={expanded}
                expanded={expanded}
                detailsId={expanded ? detailsId : undefined}
                onOpen={onToggle}
            >
                <Table.Td>
                    <Stack gap={3}>
                        <Text size='sm' fw={600}>
                            {movementLabels[entry.kind]}
                        </Text>
                        <Text size='xs' c='dimmed' visibleFrom='xs'>
                            {movementDescriptions[entry.kind]}
                        </Text>
                        <Group
                            component='span'
                            gap={2}
                            hiddenFrom='xs'
                            wrap='nowrap'
                        >
                            <MdExpandMore
                                size={16}
                                aria-hidden
                                style={{
                                    transform: expanded
                                        ? 'rotate(180deg)'
                                        : undefined,
                                    flexShrink: 0,
                                }}
                            />
                            <Text component='span' size='xs' c='dimmed'>
                                {expanded ? 'Hide details' : 'Details'}
                            </Text>
                        </Group>
                    </Stack>
                </Table.Td>
                <Table.Td>
                    <Stack gap={3}>
                        <Text size='sm'>{formatDate(entry.createdAt)}</Text>
                        <Text size='xs' c='dimmed'>
                            at {formatTime(entry.createdAt)}
                        </Text>
                    </Stack>
                </Table.Td>
                <Table.Td>
                    <Group gap='xs' wrap='nowrap' justify='flex-end'>
                        <Text
                            className={classes.statementAmount}
                            size='sm'
                            fw={600}
                            ta='right'
                        >
                            {accountingMoney(entry.amount, entry.currency)}
                        </Text>
                        <ActionIcon
                            visibleFrom='xs'
                            variant={expanded ? 'light' : 'subtle'}
                            color={expanded ? 'blue' : 'gray'}
                            size={28}
                            aria-label={label}
                            aria-expanded={expanded}
                            aria-controls={expanded ? detailsId : undefined}
                            onClick={onToggle}
                        >
                            <MdExpandMore
                                size={20}
                                aria-hidden
                                style={{
                                    transform: expanded
                                        ? 'rotate(180deg)'
                                        : undefined,
                                }}
                            />
                        </ActionIcon>
                    </Group>
                </Table.Td>
            </AccountingRow>
            {expanded && (
                <Table.Tr id={detailsId} className={classes.statementDetails}>
                    <Table.Td colSpan={3}>
                        <StatementEntryDetails entry={entry} />
                    </Table.Td>
                </Table.Tr>
            )}
        </>
    );
}

function StatementFields({ fields }: { fields: [string, string | null][] }) {
    return (
        <SimpleGrid
            component='dl'
            m={0}
            cols={{ base: 1, xs: 2 }}
            spacing='md'
            verticalSpacing='lg'
        >
            {fields
                .filter(([, value]) => value !== null)
                .map(([label, value]) => (
                    <Box key={label} miw={0}>
                        <Text component='dt' size='xs' c='dimmed' mb={4}>
                            {label}
                        </Text>
                        <Text
                            component='dd'
                            m={0}
                            size='sm'
                            className={classes.statementFieldValue}
                        >
                            {value}
                        </Text>
                    </Box>
                ))}
        </SimpleGrid>
    );
}

function StatementEntryDetails({ entry }: { entry: AffiliateJournal }) {
    const collection = entry.collection;
    const account =
        collection?.serviceLabel && collection.serviceUsername
            ? `${collection.serviceLabel} (${collection.serviceUsername})`
            : collection?.serviceLabel || collection?.serviceUsername;
    const assignment = [collection?.nasName, account]
        .filter(Boolean)
        .join(' / ');
    const reference =
        collection?.reference ||
        entry.withdrawal?.reference ||
        (typeof entry.snapshot.reference === 'string'
            ? entry.snapshot.reference
            : null);
    return (
        <Box className={classes.statementDetailBody}>
            <Box className={classes.statementSection}>
                <StatementFields
                    fields={[
                        [
                            'Gross collection',
                            typeof entry.snapshot.collectionAmount === 'string'
                                ? accountingMoney(
                                      entry.snapshot.collectionAmount,
                                      entry.currency,
                                  )
                                : null,
                        ],
                        [
                            'Commission rate',
                            typeof entry.snapshot.rateBps === 'number'
                                ? `${(entry.snapshot.rateBps / 100).toFixed(2)}%`
                                : null,
                        ],
                        [
                            'Installation fee',
                            typeof entry.snapshot.includeInstallationFee ===
                            'boolean'
                                ? entry.snapshot.includeInstallationFee
                                    ? 'Included in commission'
                                    : 'Excluded from commission'
                                : null,
                        ],
                        [
                            'Installation fee collected',
                            typeof entry.snapshot.installationFee === 'string'
                                ? accountingMoney(
                                      entry.snapshot.installationFee,
                                      entry.currency,
                                  )
                                : null,
                        ],
                        [
                            'Amount used for commission',
                            typeof entry.snapshot.commissionableAmount ===
                            'string'
                                ? accountingMoney(
                                      entry.snapshot.commissionableAmount,
                                      entry.currency,
                                  )
                                : null,
                        ],
                        ['Provider', collection?.provider || null],
                        ['NAS / account', assignment || null],
                        ['Reference', reference || 'Not recorded'],
                        ['Recorded', formatDateTime(entry.createdAt)],
                        [
                            'Collection confirmed',
                            typeof entry.snapshot.collectionRecordedAt ===
                            'string'
                                ? formatDateTime(
                                      entry.snapshot.collectionRecordedAt,
                                  )
                                : null,
                        ],
                        [
                            'Agreement effective from',
                            typeof entry.snapshot.effectiveFrom === 'string'
                                ? formatDateTime(entry.snapshot.effectiveFrom)
                                : null,
                        ],
                        [
                            'Withdrawal requested',
                            entry.withdrawal
                                ? formatDateTime(entry.withdrawal.createdAt)
                                : null,
                        ],
                    ]}
                />
            </Box>
        </Box>
    );
}

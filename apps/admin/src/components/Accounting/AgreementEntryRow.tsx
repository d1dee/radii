import type { AffiliateAgreementDetail } from '@/lib/accountingApi';
import { formatDate, formatTime } from '@/lib/format';
import {
    ActionIcon,
    Badge,
    Box,
    Group,
    SimpleGrid,
    Stack,
    Table,
    Text,
} from '@mantine/core';
import type { ReactNode } from 'react';
import { MdExpandMore } from 'react-icons/md';
import { AccountingRow } from './AccountingTable';
import classes from './Accounting.module.css';

export function AgreementEntryRow({
    agreement,
    expanded,
    onToggle,
}: {
    agreement: AffiliateAgreementDetail;
    expanded: boolean;
    onToggle: () => void;
}) {
    const scheduled = new Date(agreement.effectiveFrom).getTime() > Date.now();
    const status = agreement.isCurrent
        ? agreement.rateBps === 0
            ? 'Stopped'
            : 'Current'
        : scheduled
          ? 'Scheduled'
          : 'Overridden';
    const name = agreement.scopeLabel || 'Scope no longer available';
    const label = `${expanded ? 'Hide' : 'Show'} agreement for ${name}`;
    const detailsId = `agreement-details-${agreement.id}`;
    const fields: [string, ReactNode][] = [
        [
            'Scope',
            agreement.scopeType === 'nas' ? 'NAS device' : 'Service account',
        ],
        ['Assignment', agreement.scopeDetail || name],
        [
            'Installation fee',
            agreement.includeInstallationFee
                ? 'Included in commission'
                : 'Excluded from commission',
        ],
        [
            'Effective from',
            <AgreementDate key='effective' value={agreement.effectiveFrom} />,
        ],
        [
            'Recorded at',
            <AgreementDate key='recorded' value={agreement.createdAt} />,
        ],
        ...(agreement.effectiveTo
            ? [
                  [
                      status === 'Overridden' ? 'Ended' : 'Ends',
                      <AgreementDate key='end' value={agreement.effectiveTo} />,
                  ] as [string, ReactNode],
              ]
            : []),
        [
            'Recorded by',
            <Stack key='actor' gap={2}>
                <Text size='sm'>
                    {agreement.actorName ||
                        agreement.actorEmail ||
                        'Administrator no longer available'}
                </Text>
                {agreement.actorName && agreement.actorEmail && (
                    <Text size='xs' c='dimmed'>
                        {agreement.actorEmail}
                    </Text>
                )}
            </Stack>,
        ],
    ];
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
                            {name}
                        </Text>
                        <Text size='xs' c='dimmed' visibleFrom='xs'>
                            {agreement.scopeType === 'nas'
                                ? 'NAS device'
                                : 'Service account'}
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
                    <Text
                        size='sm'
                        fw={600}
                        className={classes.statementAmount}
                    >
                        {(agreement.rateBps / 100).toFixed(2)}%
                    </Text>
                </Table.Td>
                <Table.Td>
                    <Group gap='xs' wrap='nowrap' justify='flex-end'>
                        <Badge
                            visibleFrom='xs'
                            variant='light'
                            color={
                                status === 'Current'
                                    ? 'green'
                                    : status === 'Scheduled'
                                      ? 'blue'
                                      : 'gray'
                            }
                        >
                            {status}
                        </Badge>
                        <Text hiddenFrom='xs' size='xs' ta='right'>
                            {status}
                        </Text>
                        <ActionIcon
                            visibleFrom='xs'
                            size={28}
                            variant={expanded ? 'light' : 'subtle'}
                            color={expanded ? 'blue' : 'gray'}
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
                        <Box className={classes.statementDetailBody}>
                            <SimpleGrid
                                component='dl'
                                m={0}
                                cols={{ base: 1, xs: 2 }}
                                spacing='md'
                                verticalSpacing='lg'
                            >
                                {fields.map(([field, value]) => (
                                    <Box key={field} miw={0}>
                                        <Text
                                            component='dt'
                                            size='xs'
                                            c='dimmed'
                                            mb={4}
                                        >
                                            {field}
                                        </Text>
                                        <Box
                                            component='dd'
                                            m={0}
                                            fz='sm'
                                            className={
                                                classes.statementFieldValue
                                            }
                                        >
                                            {value}
                                        </Box>
                                    </Box>
                                ))}
                            </SimpleGrid>
                            {agreement.scopeType === 'service_account' && (
                                <Text size='xs' c='dimmed' mt='md'>
                                    Service-account agreements take precedence
                                    over NAS rates.
                                </Text>
                            )}
                        </Box>
                    </Table.Td>
                </Table.Tr>
            )}
        </>
    );
}

function AgreementDate({ value }: { value: string }) {
    return (
        <Stack gap={2}>
            <Text size='sm'>{formatDate(value)}</Text>
            <Text size='xs' c='dimmed'>
                at {formatTime(value)}
            </Text>
        </Stack>
    );
}

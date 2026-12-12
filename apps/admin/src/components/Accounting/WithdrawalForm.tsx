import {
    Alert,
    Badge,
    Box,
    Button,
    Card,
    Checkbox,
    Divider,
    Group,
    Modal,
    Select,
    SimpleGrid,
    Stack,
    Text,
    Textarea,
    TextInput,
    ThemeIcon,
} from '@mantine/core';
import { useEffect, useState } from 'react';
import {
    MdAccountBalanceWallet,
    MdBlock,
    MdReceiptLong,
    MdTaskAlt,
} from 'react-icons/md';
import { formatDateTime } from '@/lib/format';
import classes from './Accounting.module.css';
import {
    acknowledgeWithdrawalIntent,
    cancelWithdrawalIntent,
    createWithdrawal,
    createWithdrawalIntent,
    decideWithdrawal,
    getWithdrawalIntent,
    type AffiliateBalance,
    type AffiliateWithdrawal,
    type WithdrawalIntent,
} from '@/lib/accountingApi';
import { accountingMoney, positiveAmountError } from '@/lib/accountingMoney';
import {
    matchesWithdrawalReceipt,
    matchesWithdrawalValues,
} from '@/lib/withdrawalIntent';

export function WithdrawalForm({
    affiliateId,
    balances,
    withdrawal,
    action,
    onClose,
    onSaved,
}: {
    affiliateId: string;
    balances: AffiliateBalance[];
    withdrawal?: AffiliateWithdrawal;
    action: 'request' | 'approve' | 'reject' | 'paid';
    onClose: () => void;
    onSaved: () => void;
}) {
    const [intent, setIntent] = useState<WithdrawalIntent | null>(null);
    const [previousIntentId, setPreviousIntentId] = useState<string | null>(
        null,
    );
    const [currency, setCurrency] = useState<string | null>(
        withdrawal?.currency ?? balances[0]?.currency ?? null,
    );
    const [amount, setAmount] = useState('');
    const [note, setNote] = useState('');
    const [reference, setReference] = useState('');
    const [evidence, setEvidence] = useState('');
    const [confirmed, setConfirmed] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [submitted, setSubmitted] = useState(false);
    const [recovering, setRecovering] = useState(action === 'request');
    const [recoveryReady, setRecoveryReady] = useState(action !== 'request');
    const [recoveryRevision, setRecoveryRevision] = useState(0);
    function restoreIntent(value: WithdrawalIntent) {
        setIntent(value);
        setCurrency(value.currency);
        setAmount(value.amount);
        setNote(value.note ?? '');
        setConfirmed(false);
    }
    useEffect(() => {
        if (action !== 'request') return;
        let cancelled = false;
        setRecovering(true);
        setRecoveryReady(false);
        void getWithdrawalIntent(affiliateId).then((result) => {
            if (cancelled) return;
            setRecovering(false);
            if (!result.success || !result.data) {
                setError(
                    result.success
                        ? 'The server returned no intent result.'
                        : result.message,
                );
                return;
            }
            if (result.data.intent) restoreIntent(result.data.intent);
            else setIntent(null);
            setPreviousIntentId(result.data.previousIntentId);
            setConfirmed(false);
            setError('');
            setRecoveryReady(true);
        });
        return () => {
            cancelled = true;
        };
    }, [affiliateId, action, recoveryRevision]);
    const title = {
        request: 'Request manual withdrawal',
        approve: 'Approve withdrawal',
        reject: 'Reject withdrawal',
        paid: 'Record external payout',
    }[action];
    const presentation = {
        request: {
            icon: MdAccountBalanceWallet,
            subtitle: 'Reserve earned funds for manual withdrawal',
            color: 'blue',
            details: [
                [
                    'Funds are reserved',
                    'Submitting a request immediately moves the amount from available to reserved balance.',
                ],
                [
                    'No money is sent',
                    'Approval and external payment are separate steps. This form does not transfer funds.',
                ],
            ],
        },
        approve: {
            icon: MdTaskAlt,
            subtitle: 'Review and authorize manual processing',
            color: 'blue',
            details: [
                [
                    'No money is sent',
                    'Approval authorizes manual processing. Payment and recording the payout are separate steps.',
                ],
                [
                    'Funds stay reserved',
                    'This amount remains unavailable for another withdrawal until payout or rejection.',
                ],
            ],
        },
        reject: {
            icon: MdBlock,
            subtitle: 'Release reserved funds and record the reason',
            color: 'red',
            details: [
                [
                    'Funds return to available',
                    'Rejection releases the reserved amount back to the affiliate available balance.',
                ],
                [
                    'The reason is retained',
                    'Your rejection reason becomes part of the permanent withdrawal audit history.',
                ],
            ],
        },
        paid: {
            icon: MdReceiptLong,
            subtitle: 'Document a payment already completed outside Radii',
            color: 'orange',
            details: [
                [
                    'Payment must be complete',
                    'Record only money already paid to the recipient outside Radii. This action does not transfer funds.',
                ],
                [
                    'Cannot be undone here',
                    'The payout reference and evidence become part of the permanent financial record. Verify them before saving.',
                ],
            ],
        },
    }[action];
    const ActionIcon = presentation.icon;
    const balance = balances.find((item) => item.currency === currency);
    async function submit(event: React.FormEvent) {
        event.preventDefault();
        if (busy || recovering || !recoveryReady) return;
        let validation: string | null = null;
        if (action === 'request')
            validation = intent
                ? positiveAmountError(amount)
                : !balance
                  ? 'Choose a currency with an available balance.'
                  : positiveAmountError(amount, balance.available);
        if (note.trim().length > 2000)
            validation = 'Notes must be 2000 characters or fewer.';
        if (action === 'reject' && !note.trim())
            validation = 'A rejection reason is required.';
        if (action === 'paid' && (!reference.trim() || !evidence.trim()))
            validation =
                'Both an external payment reference and evidence are required.';
        if (!confirmed)
            validation = 'Confirm the financial action before continuing.';
        if (validation) {
            setError(validation);
            return;
        }
        setBusy(true);
        setError('');
        try {
            if (action === 'request') {
                let current = intent;
                if (!current) {
                    const values = {
                        amount: amount.trim(),
                        currency: currency!,
                        note: note.trim() || undefined,
                        previousIntentId,
                    };
                    const prepared = await createWithdrawalIntent(
                        affiliateId,
                        values,
                    );
                    if (!prepared.success || !prepared.data?.intent) {
                        setRecoveryReady(false);
                        setConfirmed(false);
                        setError(
                            `${prepared.success ? 'The server returned no intent result.' : prepared.message} Recover the latest server-backed request and review its details before confirming again.`,
                        );
                        return;
                    }
                    current = prepared.data.intent;
                    setIntent(current);
                    if (!matchesWithdrawalValues(current, values)) {
                        restoreIntent(current);
                        setError(
                            'An existing request has different details. Review the restored amount, currency, and note, then confirm again. No new reservation was submitted.',
                        );
                        return;
                    }
                }
                const result = await createWithdrawal(affiliateId, {
                    intentId: current.id,
                });
                if (!result.success || !result.data) {
                    setError(
                        `${result.success ? 'The server returned no withdrawal receipt.' : result.message} Retry this same server-backed request to recover its result.`,
                    );
                    return;
                }
                if (
                    !matchesWithdrawalReceipt(affiliateId, current, result.data)
                ) {
                    setError(
                        'The receipt does not match this request. The server-backed identity has been retained. Refresh and retry to recover the matching receipt.',
                    );
                    return;
                }
                setIntent({ ...current, withdrawalId: result.data.id });
                const acknowledged = await acknowledgeWithdrawalIntent(
                    affiliateId,
                    current.id,
                );
                if (!acknowledged.success) {
                    setError(
                        `${acknowledged.message} The withdrawal receipt was confirmed, but acknowledgement is incomplete. Retry to safely recover and acknowledge the same request.`,
                    );
                    return;
                }
            } else {
                setSubmitted(true);
                const result = await decideWithdrawal(
                    affiliateId,
                    withdrawal!.id,
                    action,
                    action === 'reject'
                        ? { reason: note.trim() }
                        : action === 'paid'
                          ? {
                                reference: reference.trim(),
                                evidence: evidence.trim(),
                            }
                          : {},
                );
                if (!result.success || !result.data) {
                    setError(
                        `${result.success ? 'The server returned no withdrawal result.' : result.message} Refresh the account before starting a separate action.`,
                    );
                    return;
                }
            }
            onSaved();
        } catch {
            if (action === 'request' && !intent) {
                setRecoveryReady(false);
                setConfirmed(false);
            }
            setError(
                'The action could not be confirmed. Reopen this form to recover the server-backed request before starting a separate withdrawal.',
            );
        } finally {
            setBusy(false);
        }
    }
    async function cancelIntent() {
        if (!intent || intent.withdrawalId || busy) return;
        setBusy(true);
        try {
            const result = await cancelWithdrawalIntent(affiliateId, intent.id);
            if (!result.success) {
                setError(
                    `${result.message} The request is retained; recover it before continuing.`,
                );
                setRecoveryReady(false);
                return;
            }
            setIntent(null);
            setAmount('');
            setNote('');
            setConfirmed(false);
            setError('');
            setRecoveryReady(false);
            setRecoveryRevision((value) => value + 1);
        } catch {
            setError(
                'Cancellation could not be confirmed. Recover the server-backed request before continuing.',
            );
            setRecoveryReady(false);
        } finally {
            setBusy(false);
        }
    }
    return (
        <Modal
            opened
            onClose={() => !busy && onClose()}
            title={
                <Group gap='sm' wrap='nowrap'>
                    <ThemeIcon
                        size={38}
                        radius='md'
                        variant='light'
                        color={presentation.color}
                    >
                        <ActionIcon size={22} aria-hidden />
                    </ThemeIcon>
                    <Stack gap={2}>
                        <Text fw={600}>{title}</Text>
                        <Text size='xs' c='dimmed'>
                            {presentation.subtitle}
                        </Text>
                    </Stack>
                </Group>
            }
            size='lg'
            closeOnClickOutside={!busy}
            closeOnEscape={!busy}
        >
            <form onSubmit={submit}>
                <Stack>
                    {error && (
                        <Alert color='red' role='alert'>
                            {error}
                        </Alert>
                    )}
                    {action === 'request' && !recoveryReady && (
                        <Button
                            variant='light'
                            loading={recovering}
                            onClick={() =>
                                setRecoveryRevision((value) => value + 1)
                            }
                        >
                            Recover withdrawal request
                        </Button>
                    )}
                    {intent && (
                        <Alert color='orange'>
                            A server-backed request is preserved. Review its
                            details and confirm to recover or submit the same
                            request without reserving twice.
                        </Alert>
                    )}
                    {withdrawal && (
                        <>
                            <Card withBorder radius='md' padding={0}>
                                <Stack gap='md' p={{ base: 'md', sm: 'lg' }}>
                                    <Group
                                        justify='space-between'
                                        gap='sm'
                                        align='flex-start'
                                    >
                                        <Stack gap={4} miw={0}>
                                            <Text size='xs' c='dimmed'>
                                                Withdrawal amount
                                            </Text>
                                            <Text
                                                fw={600}
                                                fz={28}
                                                lh={1.2}
                                                style={{
                                                    fontVariantNumeric:
                                                        'tabular-nums',
                                                    overflowWrap: 'anywhere',
                                                }}
                                            >
                                                {accountingMoney(
                                                    withdrawal.amount,
                                                    withdrawal.currency,
                                                )}
                                            </Text>
                                        </Stack>
                                        <Badge
                                            variant='light'
                                            color='blue'
                                            tt='capitalize'
                                        >
                                            {withdrawal.status}
                                        </Badge>
                                    </Group>
                                    <Text size='xs' c='dimmed'>
                                        Requested{' '}
                                        {formatDateTime(withdrawal.createdAt)}
                                    </Text>
                                </Stack>
                                <Divider />
                                <Box p={{ base: 'md', sm: 'lg' }}>
                                    {withdrawal.payoutSnapshot ? (
                                        <SimpleGrid
                                            component='dl'
                                            m={0}
                                            cols={{ base: 1, xs: 2 }}
                                            spacing='md'
                                        >
                                            <Box miw={0}>
                                                <Text
                                                    component='dt'
                                                    size='xs'
                                                    c='dimmed'
                                                    mb={4}
                                                >
                                                    Account holder
                                                </Text>
                                                <Text
                                                    component='dd'
                                                    m={0}
                                                    size='sm'
                                                    fw={500}
                                                    style={{
                                                        overflowWrap:
                                                            'anywhere',
                                                    }}
                                                >
                                                    {
                                                        withdrawal
                                                            .payoutSnapshot
                                                            .accountName
                                                    }
                                                </Text>
                                            </Box>
                                            <Box miw={0}>
                                                <Text
                                                    component='dt'
                                                    size='xs'
                                                    c='dimmed'
                                                    mb={4}
                                                >
                                                    {withdrawal.payoutSnapshot
                                                        .method === 'mpesa'
                                                        ? 'M-Pesa number'
                                                        : 'Bank account'}
                                                </Text>
                                                <Text
                                                    component='dd'
                                                    m={0}
                                                    size='sm'
                                                    fw={500}
                                                    style={{
                                                        overflowWrap:
                                                            'anywhere',
                                                    }}
                                                >
                                                    {
                                                        withdrawal
                                                            .payoutSnapshot
                                                            .destination
                                                    }
                                                </Text>
                                            </Box>
                                        </SimpleGrid>
                                    ) : (
                                        <Text size='sm' c='dimmed'>
                                            No payout destination was captured
                                            for this request. Confirm the
                                            recipient independently before
                                            processing payment.
                                        </Text>
                                    )}
                                </Box>
                            </Card>
                        </>
                    )}
                    <SimpleGrid cols={{ base: 1, xs: 2 }} spacing='lg' py='xs'>
                        {presentation.details.map(([heading, description]) => (
                            <Stack key={heading} gap={4}>
                                <Text size='sm' fw={600}>
                                    {heading}
                                </Text>
                                <Text size='sm' c='dimmed'>
                                    {description}
                                </Text>
                            </Stack>
                        ))}
                    </SimpleGrid>
                    {action === 'request' && (
                        <Card withBorder radius='md' padding='md'>
                            <Stack gap='md'>
                                <Text size='sm' fw={600}>
                                    Withdrawal details
                                </Text>
                                <SimpleGrid
                                    cols={{ base: 1, xs: 2 }}
                                    spacing='md'
                                >
                                    <Select
                                        label='Currency'
                                        required
                                        data={Array.from(
                                            new Set([
                                                ...balances.map(
                                                    (item) => item.currency,
                                                ),
                                                ...(intent
                                                    ? [intent.currency]
                                                    : []),
                                            ]),
                                        )}
                                        value={currency}
                                        onChange={setCurrency}
                                        disabled={
                                            busy ||
                                            recovering ||
                                            !recoveryReady ||
                                            !!intent
                                        }
                                    />
                                    <TextInput
                                        label='Withdrawal amount'
                                        required
                                        inputMode='decimal'
                                        description={
                                            balance
                                                ? `Available: ${accountingMoney(balance.available, balance.currency)}`
                                                : 'No earned balance is available.'
                                        }
                                        descriptionProps={{ mb: 'xs' }}
                                        value={amount}
                                        onChange={(event) =>
                                            setAmount(event.currentTarget.value)
                                        }
                                        disabled={
                                            busy ||
                                            recovering ||
                                            !recoveryReady ||
                                            !!intent
                                        }
                                        maxLength={21}
                                    />
                                </SimpleGrid>
                            </Stack>
                        </Card>
                    )}
                    {(action === 'request' || action === 'reject') && (
                        <Textarea
                            label={
                                action === 'reject'
                                    ? 'Rejection reason'
                                    : 'Withdrawal note'
                            }
                            required={action === 'reject'}
                            minRows={3}
                            description={
                                action === 'reject'
                                    ? 'Explain why this request is being rejected. The reason is retained in the audit history.'
                                    : 'Optional context for the operator processing this withdrawal.'
                            }
                            descriptionProps={{ mb: 'xs' }}
                            maxLength={2000}
                            value={note}
                            onChange={(event) =>
                                setNote(event.currentTarget.value)
                            }
                            disabled={
                                busy ||
                                (action === 'request' &&
                                    (recovering || !recoveryReady || !!intent))
                            }
                        />
                    )}
                    {action === 'paid' && (
                        <Card withBorder radius='md' padding='md'>
                            <Stack gap='md'>
                                <Text size='sm' fw={600}>
                                    External payment record
                                </Text>
                                <TextInput
                                    label='External payout reference'
                                    required
                                    maxLength={200}
                                    value={reference}
                                    onChange={(event) =>
                                        setReference(event.currentTarget.value)
                                    }
                                    disabled={busy || submitted}
                                />
                                <Textarea
                                    label='Payout evidence'
                                    description='Receipt identifier, document location, or clear supporting details. Do not enter credentials.'
                                    descriptionProps={{ mb: 'xs' }}
                                    required
                                    maxLength={4000}
                                    minRows={4}
                                    value={evidence}
                                    onChange={(event) =>
                                        setEvidence(event.currentTarget.value)
                                    }
                                    disabled={busy || submitted}
                                />
                            </Stack>
                        </Card>
                    )}
                    <Checkbox
                        className={classes.approvalConfirmation}
                        label={
                            action === 'paid'
                                ? 'I verified the external payout, amount, recipient, and evidence.'
                                : action === 'approve'
                                  ? 'I confirm this amount and destination for manual withdrawal processing.'
                                  : action === 'reject'
                                    ? 'I confirm rejecting this withdrawal and releasing its reserved funds.'
                                    : 'I confirm reserving this amount for withdrawal. No money will be sent.'
                        }
                        checked={confirmed}
                        onChange={(event) =>
                            setConfirmed(event.currentTarget.checked)
                        }
                        disabled={busy || recovering || !recoveryReady}
                    />
                    <Divider />
                    <Group
                        justify='flex-end'
                        className={classes.approvalActions}
                    >
                        {intent && !intent.withdrawalId && (
                            <Button
                                variant='light'
                                color='red'
                                onClick={cancelIntent}
                                disabled={busy || recovering || !recoveryReady}
                            >
                                Discard unreserved request
                            </Button>
                        )}
                        <Button
                            variant='default'
                            onClick={onClose}
                            disabled={busy}
                        >
                            Cancel
                        </Button>
                        <Button
                            type='submit'
                            color={action === 'reject' ? 'red' : undefined}
                            loading={busy}
                            disabled={
                                recovering || !recoveryReady || !confirmed
                            }
                        >
                            {title}
                        </Button>
                    </Group>
                </Stack>
            </form>
        </Modal>
    );
}

import {
    Alert,
    Anchor,
    Button,
    Checkbox,
    Group,
    Modal,
    NumberInput,
    PasswordInput,
    Select,
    Stack,
    Text,
    Textarea,
} from '@mantine/core';
import { useEffect, useState } from 'react';
import { PortalError, request, type Balance } from './api';
import { amountError, money } from './money';
import {
    acknowledgeReceipt,
    createIntent,
    matchesDraft,
    readIntent,
    submitIntent,
    type WithdrawalIntent,
    type WithdrawalReceipt,
} from './withdrawalIntent';

export function WithdrawalForm({
    affiliateId,
    balances,
    canRequest,
    onClose,
    onSaved,
}: {
    affiliateId: string;
    balances: Balance[];
    canRequest: boolean;
    onClose: () => void;
    onSaved: () => void;
}) {
    const [intent, setIntent] = useState<WithdrawalIntent | null>(null);
    const [previousIntentId, setPreviousIntentId] = useState<string | null>(
        null,
    );
    const [loaded, setLoaded] = useState(false);
    const [revision, setRevision] = useState(0);
    const [currency, setCurrency] = useState<string | null>(
        balances[0]?.currency || null,
    );
    const [amount, setAmount] = useState('');
    const [note, setNote] = useState('');
    const [password, setPassword] = useState('');
    const [confirmed, setConfirmed] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [needsLogin, setNeedsLogin] = useState(false);
    const balance = balances.find((item) => item.currency === currency);
    function restore(pending: WithdrawalIntent) {
        setIntent(pending);
        setCurrency(pending.currency);
        setAmount(pending.amount);
        setNote(pending.note || '');
        setConfirmed(false);
        setPassword('');
    }
    useEffect(() => {
        const controller = new AbortController();
        setLoaded(false);
        setError('');
        setNeedsLogin(false);
        void readIntent(affiliateId, controller.signal)
            .then(({ intent: pending, previousIntentId }) => {
                if (controller.signal.aborted) return;
                if (pending) restore(pending);
                else setIntent(null);
                setPreviousIntentId(previousIntentId);
                setConfirmed(false);
                setPassword('');
                setLoaded(true);
            })
            .catch((err) => {
                if (controller.signal.aborted) return;
                setError(
                    err instanceof Error
                        ? err.message
                        : 'Cannot recover the saved intent.',
                );
                setNeedsLogin(err instanceof PortalError && err.status === 401);
            });
        return () => controller.abort();
    }, [affiliateId, revision]);
    async function checkSaved() {
        if (!intent || busy || !loaded) return;
        setBusy(true);
        setError('');
        setNeedsLogin(false);
        try {
            const receipt = await request<WithdrawalReceipt>(
                `/${affiliateId}/withdrawals/by-key/${intent.id}`,
            );
            await acknowledgeReceipt(affiliateId, intent, receipt);
            onSaved();
        } catch (err) {
            setError(
                err instanceof PortalError && err.status === 404
                    ? 'No matching withdrawal is visible yet. The original submission may still be processing. Its identity stays saved; retry the same request rather than starting another one.'
                    : `${err instanceof Error ? err.message : 'Cannot check the saved request.'} The original identity remains saved.`,
            );
            if (err instanceof PortalError && err.status === 401)
                setNeedsLogin(true);
        } finally {
            setBusy(false);
        }
    }
    async function cancel() {
        if (!intent || intent.withdrawalId || busy || !loaded) return;
        setBusy(true);
        setError('');
        setNeedsLogin(false);
        try {
            await request(
                `/${affiliateId}/withdrawal-intent/${intent.id}/cancel`,
                {},
            );
            setIntent(null);
            setAmount('');
            setNote('');
        } catch (err) {
            setError(
                `${err instanceof Error ? err.message : 'Cannot cancel intent.'} Reopen this form to recover its current server state.`,
            );
            setNeedsLogin(err instanceof PortalError && err.status === 401);
        } finally {
            setPassword('');
            setConfirmed(false);
            setBusy(false);
            // Cancellation may race a reservation in another tab. Always recover before editing.
            setLoaded(false);
        }
    }
    async function submit(event: React.FormEvent) {
        event.preventDefault();
        if (busy || !loaded) return;
        setError('');
        setNeedsLogin(false);
        const validation = amountError(
            amount.trim(),
            intent ? undefined : balance?.available,
        );
        if (
            validation ||
            !currency ||
            (!intent && !balance) ||
            !confirmed ||
            !password ||
            (!intent && !canRequest)
        ) {
            setError(
                validation ||
                    (!canRequest && !intent
                        ? 'A verified payout profile is required before requesting a withdrawal.'
                        : 'Choose a balance, enter your password and confirm this request.'),
            );
            return;
        }
        let pending = intent;
        setBusy(true);
        try {
            if (!pending) {
                const draft = {
                    amount: amount.trim(),
                    currency,
                    note: note.trim(),
                };
                const result = await createIntent(
                    affiliateId,
                    draft,
                    previousIntentId,
                );
                pending = result.intent;
                setIntent(pending);
                setPreviousIntentId(result.previousIntentId);
                if (!matchesDraft(pending, draft)) {
                    restore(pending);
                    setError(
                        'An existing server intent has different details. It has been restored without submitting a withdrawal. Review its amount, currency and note, then confirm again or cancel the unreserved intent.',
                    );
                    return;
                }
            }
            await submitIntent(affiliateId, pending, password);
            onSaved();
        } catch (err) {
            // A failed response never proves that creation or reservation did not commit.
            if (!pending) {
                setLoaded(false);
                setConfirmed(false);
            }
            const detail =
                err instanceof Error
                    ? err.message
                    : 'Withdrawal result is unknown.';
            setError(
                `${detail} Recover the server intent or retry the same saved request, not a new withdrawal.`,
            );
            if (err instanceof PortalError && err.status === 401) {
                setNeedsLogin(true);
            }
        } finally {
            setBusy(false);
            setPassword('');
        }
    }
    return (
        <Modal
            opened
            onClose={() => !busy && onClose()}
            closeOnClickOutside={!busy}
            closeOnEscape={!busy}
            title='Request manual withdrawal'
            aria-describedby='withdrawal-description'
            size={560}
            padding='lg'
            classNames={{ header: 'withdrawal-header' }}
        >
            <form onSubmit={submit} className='withdrawal-form'>
                <Stack gap='lg'>
                    <Text id='withdrawal-description' size='sm' c='dimmed'>
                        Funds are reserved from your commission balance while
                        your operator reviews and processes the payout manually.
                    </Text>
                    {(error || intent || !loaded) && (
                        <Alert
                            title={error ? 'Request needs attention' : intent ? 'Saved request' : 'Recover your request'}
                            color={error ? 'red' : intent ? 'orange' : 'blue'}
                            role={error ? 'alert' : 'status'}
                        >
                            <Text size='sm'>
                                {error || (intent
                                    ? 'A withdrawal intent is saved on the server. Review the locked amount, currency and note below. Retrying uses the same identity even after signing in again.'
                                    : 'Check for a saved request before submitting a withdrawal. Your details stay locked until recovery completes.')}
                                {!error && intent?.withdrawalId &&
                                    ' A withdrawal is already linked; recover its result rather than starting another request.'}
                            </Text>
                            {intent && <Text
                                size='xs'
                                mt='xs'
                                style={{ overflowWrap: 'anywhere' }}
                            >
                                Request: {intent.id}
                            </Text>}
                            {needsLogin && (
                                <Anchor href='/login' display='block' mt='xs'>
                                    Sign in again
                                </Anchor>
                            )}
                            {(!loaded || intent) && (
                            <Group
                                gap='xs'
                                mt='sm'
                                className='withdrawal-recovery-actions'
                            >
                                {!loaded && <Button
                                    variant='default'
                                    ml='auto'
                                    disabled={busy}
                                    onClick={() => setRevision((value) => value + 1)}
                                >
                                    Check server intent
                                </Button>}
                                {intent && <Button
                                    variant='default'
                                    disabled={busy || !loaded}
                                    onClick={() => void checkSaved()}
                                >
                                    Check saved result
                                </Button>}
                                {intent && !intent.withdrawalId && (
                                    <Button
                                        variant='subtle'
                                        color='red'
                                        disabled={busy || !loaded}
                                        onClick={() => void cancel()}
                                    >
                                        Cancel unreserved intent
                                    </Button>
                                )}
                            </Group>
                            )}
                        </Alert>
                    )}
                    <section
                        className='withdrawal-funds'
                        aria-labelledby='withdrawal-amount-heading'
                    >
                        <Group
                            justify='space-between'
                            align='flex-start'
                            gap='xs'
                            mb='md'
                        >
                            <Text
                                id='withdrawal-amount-heading'
                                size='sm'
                                fw={600}
                            >
                                Withdrawal details
                            </Text>
                            <div
                                className='withdrawal-balance'
                                aria-live='polite'
                            >
                                <Text size='xs' c='dimmed'>
                                    Available balance
                                </Text>
                                <Text size='sm' fw={600} className='money'>
                                    {balance
                                        ? money(
                                              balance.available,
                                              balance.currency,
                                          )
                                        : 'No balance selected'}
                                </Text>
                            </div>
                        </Group>
                        <div className='withdrawal-amount-fields'>
                            <Select
                                pb={0}
                                label='Currency'
                                data={[
                                    ...new Set([
                                        ...balances.map(
                                            (item) => item.currency,
                                        ),
                                        ...(intent ? [intent.currency] : []),
                                    ]),
                                ]}
                                value={currency}
                                onChange={setCurrency}
                                allowDeselect={false}
                                disabled={busy || !loaded || !!intent}
                                required
                            />
                            <NumberInput
                                pb={0}
                                label='Amount'
                                aria-describedby='withdrawal-amount-description'
                                classNames={{
                                    input: 'withdrawal-amount-input',
                                }}
                                placeholder='0.00'
                                inputMode='decimal'
                                thousandSeparator=','
                                decimalScale={2}
                                allowedDecimalSeparators={['.']}
                                allowNegative={false}
                                allowLeadingZeros={false}
                                hideControls
                                withKeyboardEvents={false}
                                clampBehavior='none'
                                valueIsNumericString
                                isAllowed={({ value }) =>
                                    /^\d{0,18}(\.\d{0,2})?$/.test(value)
                                }
                                value={amount}
                                onValueChange={({ value }) => setAmount(value)}
                                disabled={busy || !loaded || !!intent}
                                required
                            />
                        </div>
                        <Text
                            id='withdrawal-amount-description'
                            size='xs'
                            c='dimmed'
                            mt='xs'
                        >
                            {intent
                                ? 'These details are locked to your saved request.'
                                : 'Enter an amount within your available balance, using up to two decimal places.'}
                        </Text>
                    </section>
                    <Textarea
                        pb={0}
                        label='Note (optional)'
                        placeholder='Add a reference or message for your operator'
                        autosize
                        minRows={2}
                        maxRows={4}
                        maxLength={2000}
                        value={note}
                        onChange={(event) => setNote(event.currentTarget.value)}
                        disabled={busy || !loaded || !!intent}
                    />
                    <section
                        className='withdrawal-security'
                        aria-labelledby='withdrawal-security-heading'
                    >
                        <Stack gap='sm'>
                            <Text
                                id='withdrawal-security-heading'
                                size='sm'
                                fw={600}
                            >
                                Authorize this request
                            </Text>
                            <PasswordInput
                                pb={0}
                                label='Confirm your password'
                                description='Checked for this request only. Never saved in this browser.'
                                autoComplete='current-password'
                                required
                                maxLength={128}
                                value={password}
                                onChange={(event) =>
                                    setPassword(event.currentTarget.value)
                                }
                                disabled={busy || !loaded}
                            />
                            <Checkbox
                                label='I understand this is a manually processed request, not an instant transfer.'
                                checked={confirmed}
                                onChange={(event) =>
                                    setConfirmed(event.currentTarget.checked)
                                }
                                disabled={busy || !loaded}
                            />
                        </Stack>
                    </section>
                    <Group
                        justify='flex-end'
                        gap='sm'
                        className='withdrawal-footer'
                    >
                        <Button
                            variant='default'
                            disabled={busy}
                            onClick={onClose}
                        >
                            Close
                        </Button>
                        <Button
                            type='submit'
                            loading={busy}
                            disabled={!loaded || (!canRequest && !intent)}
                        >
                            {intent
                                ? 'Retry saved request'
                                : 'Request withdrawal'}
                        </Button>
                    </Group>
                </Stack>
            </form>
        </Modal>
    );
}

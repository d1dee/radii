import {
    Alert,
    Button,
    Group,
    Modal,
    PasswordInput,
    Select,
    Stack,
    TextInput,
} from '@mantine/core';
import { PhoneNumberInput } from '@radii/ui';
import { affiliatePayoutSchema } from '@radii/shared';
import { useState } from 'react';
import { PortalError, request } from './api';

export function PayoutForm({
    affiliateId,
    onClose,
    onSaved,
}: {
    affiliateId: string;
    onClose: () => void;
    onSaved: () => void;
}) {
    const [method, setMethod] = useState<string | null>('mpesa');
    const [accountName, setAccountName] = useState('');
    const [destination, setDestination] = useState('');
    const [bankName, setBankName] = useState('');
    const [accountNumber, setAccountNumber] = useState('');
    const [password, setPassword] = useState('');
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
    function clearFieldError(field: string) {
        setFieldErrors((errors) => ({ ...errors, [field]: '' }));
    }
    async function submit(event: React.FormEvent) {
        event.preventDefault();
        if (busy) return;
        setError('');
        const input = method === 'bank'
            ? { method, accountName, bankName, accountNumber, password }
            : { method, accountName, destination, password };
        const parsed = affiliatePayoutSchema.safeParse(input);
        if (!parsed.success) {
            const errors: Record<string, string> = {};
            for (const issue of parsed.error.issues) {
                const field = String(issue.path[0]);
                if (!errors[field]) errors[field] = issue.message;
            }
            if (errors.method) errors.method = 'Select a payout method';
            setFieldErrors(errors);
            return;
        }
        setBusy(true);
        setFieldErrors({});
        try {
            await request(`/${affiliateId}/payout-profile`, input);
            onSaved();
        } catch (err) {
            if (err instanceof PortalError && err.fieldErrors) {
                setFieldErrors(err.fieldErrors);
            } else setError(
                err instanceof Error
                    ? err.message
                    : 'Payout profile could not be submitted. Refresh before retrying.',
            );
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
            title='Submit payout destination'
            size='lg'
        >
            <form onSubmit={submit} noValidate>
                <Stack>
                    <Alert color='orange'>
                        Changes require operator verification before new
                        withdrawals. Existing withdrawals keep their original
                        destination. No money is transferred here.
                    </Alert>
                    {error && (
                        <Alert color='red' role='alert'>
                            {error}
                        </Alert>
                    )}
                    <Select
                        pb='xs'
                        label='Payout method'
                        data={[
                            { value: 'mpesa', label: 'M-Pesa' },
                            { value: 'bank', label: 'Bank' },
                        ]}
                        value={method}
                        allowDeselect={false}
                        disabled={busy}
                        error={fieldErrors.method}
                        onChange={(value) => {
                            setMethod(value);
                            setDestination('');
                            setBankName('');
                            setAccountNumber('');
                            clearFieldError('method');
                            clearFieldError('destination');
                            clearFieldError('bankName');
                            clearFieldError('accountNumber');
                        }}
                    />
                    <TextInput
                        pb='xs'
                        label='Account holder name'
                        required
                        maxLength={200}
                        autoComplete='name'
                        value={accountName}
                        error={fieldErrors.accountName}
                        onChange={(event) => {
                            setAccountName(event.currentTarget.value);
                            clearFieldError('accountName');
                        }}
                        disabled={busy}
                    />
                    {method === 'mpesa' ? (
                        <PhoneNumberInput
                            pb='xs'
                            label='Payout phone number'
                            description='Enter a Kenyan Safaricom number registered for M-Pesa.'
                            required
                            value={destination}
                            error={fieldErrors.destination}
                            onChange={(value) => {
                                setDestination(value || '');
                                clearFieldError('destination');
                            }}
                            disabled={busy}
                        />
                    ) : (
                        <>
                            <TextInput
                                pb='xs'
                                label='Bank name'
                                required
                                maxLength={150}
                                value={bankName}
                                error={fieldErrors.bankName}
                                onChange={(event) => {
                                    setBankName(event.currentTarget.value);
                                    clearFieldError('bankName');
                                }}
                                disabled={busy}
                            />
                            <TextInput
                                pb='xs'
                                label='Account number'
                                required
                                maxLength={100}
                                value={accountNumber}
                                error={fieldErrors.accountNumber}
                                onChange={(event) => {
                                    setAccountNumber(event.currentTarget.value);
                                    clearFieldError('accountNumber');
                                }}
                                disabled={busy}
                            />
                        </>
                    )}
                    <PasswordInput
                        pb='xs'
                        label='Confirm your password'
                        autoComplete='current-password'
                        required
                        maxLength={128}
                        value={password}
                        error={fieldErrors.password}
                        onChange={(event) => {
                            setPassword(event.currentTarget.value);
                            clearFieldError('password');
                        }}
                        disabled={busy}
                    />
                    <Group justify='flex-end'>
                        <Button
                            variant='default'
                            onClick={onClose}
                            disabled={busy}
                        >
                            Cancel
                        </Button>
                        <Button type='submit' loading={busy}>
                            Submit for verification
                        </Button>
                    </Group>
                </Stack>
            </form>
        </Modal>
    );
}

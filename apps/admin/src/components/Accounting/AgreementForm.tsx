import {
    Alert,
    Button,
    Checkbox,
    Group,
    Modal,
    MultiSelect,
    NumberInput,
    Stack,
    Text,
} from '@mantine/core';
import { DateTimePicker } from '@mantine/dates';
import { useEffect, useState } from 'react';
import {
    createAgreements,
    listAffiliateScopes,
    type AffiliateScope,
} from '@/lib/accountingApi';
import { decimalUnits } from '@/lib/accountingMoney';
import { fuseOptionsFilter } from '@/lib/fuseOptionsFilter';

export function AgreementForm({
    affiliateId,
    onClose,
    onSaved,
}: {
    affiliateId: string;
    onClose: () => void;
    onSaved: () => void;
}) {
    const [scopes, setScopes] = useState<AffiliateScope[]>([]);
    const [nasIds, setNasIds] = useState<string[]>([]);
    const [accountIds, setAccountIds] = useState<string[]>([]);
    const [rate, setRate] = useState('');
    const [scheduled, setScheduled] = useState(false);
    const [date, setDate] = useState<string | null>(null);
    const [confirmed, setConfirmed] = useState(false);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState('');
    const [revision, setRevision] = useState(0);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    useEffect(() => {
        let cancelled = false;
        setLoading(true);
        setLoadError('');
        setScopes([]);
        setNasIds([]);
        setAccountIds([]);
        void (async () => {
            try {
                const groups = await Promise.all(
                    (['nas', 'service_account'] as const).map(async (scopeType) => {
                        const all: AffiliateScope[] = [];
                        for (let page = 1; ; page++) {
                            const result = await listAffiliateScopes(scopeType, page);
                            if (cancelled) return [];
                            if (!result.success || !result.data) {
                                throw new Error(
                                    result.success
                                        ? 'Could not load assignment scopes.'
                                        : result.message,
                                );
                            }
                            all.push(...result.data.items);
                            if (
                                all.length >= result.data.total ||
                                result.data.items.length === 0
                            )
                                return all;
                        }
                    }),
                );
                if (!cancelled) setScopes(groups.flat());
            } catch (error) {
                if (!cancelled) {
                    setLoadError(
                        error instanceof Error
                            ? error.message
                            : 'Could not load assignment scopes.',
                    );
                }
            } finally {
                if (!cancelled) setLoading(false);
            }
        })();
        return () => {
            cancelled = true;
        };
    }, [revision]);
    async function submit(event: React.FormEvent) {
        event.preventDefault();
        if (busy) return;
        const bps = decimalUnits(rate);
        const selected = [
            ...nasIds.map((scopeId) => ({ scopeType: 'nas' as const, scopeId })),
            ...accountIds.map((scopeId) => ({
                scopeType: 'service_account' as const,
                scopeId,
            })),
        ];
        if (
            loading || loadError || selected.length === 0 ||
            selected.some((selection) => !scopes.some(
                (scope) => scope.id === selection.scopeId &&
                    scope.scopeType === selection.scopeType,
            ))
        ) {
            setError('Select at least one owned NAS device or service account.');
            return;
        }
        if (selected.length > 100) {
            setError(
                'Select up to 100 NAS devices and service accounts per submission.',
            );
            return;
        }
        if (bps === null || bps > 10000n) {
            setError(
                'Commission must be between 0 and 100%, with at most 2 decimal places.',
            );
            return;
        }
        const effective = date ? new Date(date.replace(' ', 'T')) : null;
        if (
            scheduled &&
            (!effective ||
                !Number.isFinite(effective.getTime()) ||
                effective.getTime() <= Date.now())
        ) {
            setError('Choose a future effective date and time.');
            return;
        }
        if (!confirmed) {
            setError('Confirm the prospective scope assignment before saving.');
            return;
        }
        setError('');
        setBusy(true);
        const result = await createAgreements(affiliateId, {
            scopes: selected,
            rateBps: Number(bps),
            basis: 'confirmed_collection_gross',
            ...(scheduled ? { effectiveFrom: effective!.toISOString() } : {}),
        });
        setBusy(false);
        if (!result.success) {
            setError(result.message);
            return;
        }
        onSaved();
    }
    return (
        <Modal
            opened
            onClose={() => !busy && onClose()}
            title={
                <Stack gap={4}>
                    <Text inherit>Add commission agreement</Text>
                    <Text size='sm' c='dimmed'>
                        Replaces each selected scope's prior agreement from its
                        start time, without changing past earnings. Service-account
                        agreements override NAS agreements. Set 0% to stop future
                        commission.
                    </Text>
                </Stack>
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
                    {loadError && (
                        <Alert color='red' role='alert'>
                            {loadError}
                            <Button
                                variant='subtle'
                                onClick={() =>
                                    setRevision((value) => value + 1)
                                }
                            >
                                Retry scopes
                            </Button>
                        </Alert>
                    )}
                    <MultiSelect
                        pb='xs'
                        label='NAS devices'
                        placeholder='Select NAS devices'
                        searchable
                        clearable
                        filter={fuseOptionsFilter}
                        data={scopes
                            .filter((scope) => scope.scopeType === 'nas')
                            .map((scope) => ({
                                value: scope.id,
                                label: scope.label,
                            }))}
                        value={nasIds}
                        onChange={setNasIds}
                        loading={loading}
                        disabled={busy || loading || !!loadError}
                        nothingFoundMessage='No owned scopes match.'
                    />
                    <MultiSelect
                        pb='xs'
                        label='Service accounts (PPPoE)'
                        placeholder='Select service accounts'
                        searchable
                        clearable
                        filter={fuseOptionsFilter}
                        data={scopes
                            .filter((scope) => scope.scopeType === 'service_account')
                            .map((scope) => ({
                                value: scope.id,
                                label: scope.label,
                            }))}
                        value={accountIds}
                        onChange={setAccountIds}
                        loading={loading}
                        disabled={busy || loading || !!loadError}
                        nothingFoundMessage='No owned scopes match.'
                    />
                    <Text size='xs' c='dimmed'>
                        Select at least one NAS device or service account, up to
                        100 total. The same percentage and start time apply to
                        every selection.
                    </Text>
                    <NumberInput
                        pb='xs'
                        label='Commission percentage'
                        required
                        inputMode='decimal'
                        description='Percentage of gross confirmed collections, 0 to 100. Up to 2 decimal places.'
                        descriptionProps={{ mb: 'xs' }}
                        value={rate}
                        onChange={(value) => setRate(String(value))}
                        suffix='%'
                        decimalScale={2}
                        fixedDecimalScale
                        min={0}
                        max={100}
                        allowNegative={false}
                        hideControls
                        disabled={busy}
                    />
                    <Checkbox
                        pb='xs'
                        label='Schedule a future start'
                        checked={scheduled}
                        onChange={(event) =>
                            setScheduled(event.currentTarget.checked)
                        }
                        disabled={busy}
                    />
                    {scheduled && (
                        <DateTimePicker
                            pb='xs'
                            highlightToday
                            label='Effective from'
                            description='Uses this browser’s local timezone; stored as an exact UTC instant.'
                            descriptionProps={{ mb: 'xs' }}
                            value={date}
                            onChange={setDate}
                            minDate={new Date()}
                            disabled={busy}
                            popoverProps={{ withinPortal: false }}
                        />
                    )}
                    <Checkbox
                        pb='xs'
                        label='I confirm the selected scopes, percentage, and prospective start.'
                        checked={confirmed}
                        onChange={(event) =>
                            setConfirmed(event.currentTarget.checked)
                        }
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
                        <Button
                            type='submit'
                            loading={busy}
                            disabled={
                                loading || !!loadError ||
                                nasIds.length + accountIds.length === 0
                            }
                        >
                            {nasIds.length + accountIds.length > 1
                                ? `Add ${nasIds.length + accountIds.length} agreements`
                                : 'Add agreement'}
                        </Button>
                    </Group>
                </Stack>
            </form>
        </Modal>
    );
}

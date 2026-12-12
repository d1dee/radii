import {
    Alert,
    Badge,
    Button,
    Card,
    Checkbox,
    Divider,
    Group,
    Modal,
    MultiSelect,
    NumberInput,
    Stack,
    Switch,
    Text,
    ThemeIcon,
} from '@mantine/core';
import { DateTimePicker } from '@mantine/dates';
import { useEffect, useState } from 'react';
import { MdCalendarToday, MdHandshake } from 'react-icons/md';
import classes from './Accounting.module.css';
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
    const [includeInstallationFee, setIncludeInstallationFee] = useState(true);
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
                    (['nas', 'service_account'] as const).map(
                        async (scopeType) => {
                            const all: AffiliateScope[] = [];
                            for (let page = 1; ; page++) {
                                const result = await listAffiliateScopes(
                                    scopeType,
                                    page,
                                );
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
                        },
                    ),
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
            ...nasIds.map((scopeId) => ({
                scopeType: 'nas' as const,
                scopeId,
            })),
            ...accountIds.map((scopeId) => ({
                scopeType: 'service_account' as const,
                scopeId,
            })),
        ];
        if (
            loading ||
            loadError ||
            selected.length === 0 ||
            selected.some(
                (selection) =>
                    !scopes.some(
                        (scope) =>
                            scope.id === selection.scopeId &&
                            scope.scopeType === selection.scopeType,
                    ),
            )
        ) {
            setError(
                'Select at least one owned NAS device or service account.',
            );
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
            includeInstallationFee,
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
                <Group gap='sm' wrap='nowrap'>
                    <ThemeIcon
                        size={38}
                        radius='md'
                        variant='light'
                        color='blue'
                    >
                        <MdHandshake size={22} aria-hidden />
                    </ThemeIcon>
                    <Stack gap={2}>
                        <Text fw={600}>Add commission agreement</Text>
                        <Text size='xs' c='dimmed'>
                            Set the rate and start time for future earnings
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
                    <Card withBorder radius='md' padding='md'>
                        <Stack gap='md'>
                            <Group justify='space-between' gap='sm'>
                                <Text size='sm' fw={600}>
                                    Assign commission to
                                </Text>
                                <Badge
                                    variant='light'
                                    color={
                                        nasIds.length + accountIds.length > 100
                                            ? 'red'
                                            : 'blue'
                                    }
                                >
                                    {nasIds.length + accountIds.length} / 100
                                    selected
                                </Badge>
                            </Group>
                            <MultiSelect
                                label='NAS devices'
                                placeholder='Select NAS devices'
                                searchable
                                clearable
                                filter={fuseOptionsFilter}
                                data={scopes
                                    .filter(
                                        (scope) => scope.scopeType === 'nas',
                                    )
                                    .map((scope) => ({
                                        value: scope.id,
                                        label: scope.label,
                                    }))}
                                value={nasIds}
                                onChange={setNasIds}
                                loading={loading}
                                disabled={busy || loading || !!loadError}
                                nothingFoundMessage='No owned scopes match.'
                                maxDropdownHeight={200}
                            />
                            <MultiSelect
                                label='Service accounts (PPPoE)'
                                placeholder='Select service accounts'
                                searchable
                                clearable
                                filter={fuseOptionsFilter}
                                data={scopes
                                    .filter(
                                        (scope) =>
                                            scope.scopeType ===
                                            'service_account',
                                    )
                                    .map((scope) => ({
                                        value: scope.id,
                                        label: scope.label,
                                    }))}
                                value={accountIds}
                                onChange={setAccountIds}
                                loading={loading}
                                disabled={busy || loading || !!loadError}
                                nothingFoundMessage='No owned scopes match.'
                                maxDropdownHeight={200}
                            />
                            <Text size='xs' c='dimmed'>
                                Choose at least one device or account. The same
                                rate, installation fee rule and start time apply
                                to every selection.
                                Service-account agreements take priority over
                                NAS agreements.
                            </Text>
                        </Stack>
                    </Card>
                    <Card withBorder radius='md' padding='md'>
                        <Stack gap='md'>
                            <Text size='sm' fw={600}>
                                Rate and effective date
                            </Text>
                            <NumberInput
                                label='Commission percentage'
                                required
                                inputMode='decimal'
                                description='Share of confirmed payments using the installation fee rule below. Set 0% to stop future commission.'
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
                            <Switch
                                label='Include installation fee'
                                description='The one-time PPPoE connection fee uses the same commission percentage.'
                                checked={includeInstallationFee}
                                onChange={(event) => {
                                    setIncludeInstallationFee(
                                        event.currentTarget.checked,
                                    );
                                    setConfirmed(false);
                                }}
                                disabled={busy}
                            />
                            <Text size='xs' c='dimmed' aria-live='polite'>
                                {includeInstallationFee
                                    ? 'Commission is calculated on the package payment plus any installation fee collected.'
                                    : 'Commission is calculated on the package payment only. Installation fees are excluded.'}
                            </Text>
                            <Divider />
                            <Switch
                                label='Schedule a future start'
                                description={
                                    scheduled
                                        ? 'Choose when this rate takes effect.'
                                        : 'Starts immediately when the agreement is saved.'
                                }
                                checked={scheduled}
                                onChange={(event) =>
                                    setScheduled(event.currentTarget.checked)
                                }
                                disabled={busy}
                            />
                            {scheduled && (
                                <DateTimePicker
                                    highlightToday
                                    label='Start date and time'
                                    placeholder='Choose date and time'
                                    required
                                    clearable
                                    valueFormat='DD MMM YYYY HH:mm'
                                    leftSection={
                                        <MdCalendarToday
                                            size={18}
                                            aria-hidden
                                        />
                                    }
                                    description='Uses your browser local timezone. The exact instant is stored in UTC.'
                                    descriptionProps={{ mb: 'xs' }}
                                    value={date}
                                    onChange={setDate}
                                    minDate={new Date()}
                                    disabled={busy}
                                    popoverProps={{
                                        withinPortal: true,
                                        position: 'bottom-start',
                                    }}
                                />
                            )}
                        </Stack>
                    </Card>
                    <Text size='xs' c='dimmed'>
                        Each new agreement replaces the previous rate for its
                        selected device or account from the start time. Past
                        earnings remain unchanged.
                    </Text>
                    <Checkbox
                        className={classes.approvalConfirmation}
                        label='I confirm the selected devices and accounts, commission rate, installation fee rule and start time.'
                        checked={confirmed}
                        onChange={(event) =>
                            setConfirmed(event.currentTarget.checked)
                        }
                        disabled={busy}
                    />
                    <Divider />
                    <Group
                        justify='flex-end'
                        className={classes.approvalActions}
                    >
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
                                loading ||
                                !!loadError ||
                                !confirmed ||
                                nasIds.length + accountIds.length === 0 ||
                                nasIds.length + accountIds.length > 100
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

import '@mantine/dates/styles.css';

import {
    ActionIcon,
    Avatar,
    Badge,
    Button,
    Card,
    Center,
    Checkbox,
    CopyButton,
    Divider,
    Drawer,
    Grid,
    Group,
    Input,
    Modal,
    NumberInput,
    Progress,
    Select,
    Stack,
    Table,
    Tabs,
    Text,
    TextInput,
    Textarea,
    Title,
} from '@mantine/core';
import { DateTimePicker } from '@mantine/dates';
import type { ReactNode } from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
    MdBlock,
    MdAdd,
    MdCheckCircle,
    MdClose,
    MdContentCopy,
    MdDelete,
    MdEdit,
    MdFlag,
    MdHistory,
    MdInventory2,
    MdKey,
    MdLockReset,
    MdOpenInNew,
    MdPowerSettingsNew,
    MdRefresh,
    MdPayments,
    MdSwapHoriz,
    MdVisibility,
    MdVisibilityOff,
    MdWifiTetheringOff,
} from 'react-icons/md';
import { useNavigate } from 'react-router-dom';

import { PaymentRefCell } from '@/components/Payments/PaymentRefCell';
import { AccountingEmptyState } from '@/components/Accounting/AccountingTable';
import { ResourceLoader } from '@/components/Layout/LoadingContent';
import {
    BANDWIDTH_UNITS,
    BandwidthInput,
    bandwidthKbps,
} from '@/components/BandwidthInput';
import { ArchivedPackageBadge } from '@/components/Packages/ArchivedPackageBadge';
import { CustomerAudienceTags } from './CustomerAudienceTags';
import { TablePagination } from '@/components/TablePagination';
import { ThroughputChart } from '@/components/Sessions/ThroughputChart';
import {
    activateActivation,
    addUserFlag,
    banUser,
    createAdminUserActivation,
    deactivateActivation,
    disconnectPppoeAccountSessions,
    getAdminUser,
    getAllAdminPackages,
    getAllNasDevices,
    getUserActivations,
    getUserPayments,
    migratePppoeAccountNas,
    removeUserFlag,
    setPppoeAccountLabel,
    setPppoeAccountStatus,
    setPppoePassword,
    setUserTag,
    unbanUser,
    updateActivation,
    type AdminActivationRow,
    type AdminActivationPaymentMethod,
    type AdminPppoeAccount,
    type AdminUserDetail,
    type NasDeviceRow,
    type PackageRow,
    type PppoeAccountStatus,
    type UserPaymentRow,
} from '@/lib/api';
import { warnBackgroundFailure } from '@/lib/clientError';
import { dayjs } from '@/lib/dayjs';
import { fuseOptionsFilter } from '@/lib/fuseOptionsFilter';
import {
    formatBytes,
    formatDate,
    formatDateTime,
    formatMoney,
    formatPackageRate,
    formatPackageTitle,
    formatPaymentAmount,
    formatSeconds,
} from '@/lib/format';
import { notifyResult } from '@/lib/notify';
import { tableRowNumber, useTablePageSize } from '@/lib/pagination';
import { useAdminSettings } from '@/lib/settings';
import { TableRowActions } from '../TableRowActions';

const PAYMENT_BADGE: Record<string, { color: string; label: string }> = {
    paid: { color: 'green', label: 'Paid' },
    pending: { color: 'orange', label: 'Pending' },
    failed: { color: 'red', label: 'Failed' },
};

const PPPOE_STATUS_BADGE: Record<string, { color: string; label: string }> = {
    active: { color: 'green', label: 'Active' },
    suspended: { color: 'orange', label: 'Suspended' },
    closed: { color: 'gray', label: 'Closed' },
};

const REMAINING_TIME_UNITS = [
    { value: '60', label: 'Minutes', seconds: 60 },
    { value: '3600', label: 'Hours', seconds: 3_600 },
    { value: '86400', label: 'Days', seconds: 86_400 },
    { value: '604800', label: 'Weeks', seconds: 604_800 },
    { value: '2592000', label: 'Months (30 days)', seconds: 2_592_000 },
] as const;

function bestRemainingTimeUnit(totalSeconds: number) {
    for (let index = REMAINING_TIME_UNITS.length - 1; index > 0; index -= 1) {
        const unit = REMAINING_TIME_UNITS[index];
        if (totalSeconds >= unit.seconds && totalSeconds % unit.seconds === 0) {
            return unit;
        }
    }
    return REMAINING_TIME_UNITS[0];
}

function StatCard({
    label,
    value,
    sub,
}: {
    label: string;
    value: ReactNode;
    sub?: string;
}) {
    return (
        <Card withBorder padding='md' radius='md' h='100%'>
            <Text size='xs' c='dimmed'>
                {label}
            </Text>
            <Text size='lg' fw={700} mt={2}>
                {value}
            </Text>
            {sub ? (
                <Text size='xs' c='dimmed' mt={2}>
                    {sub}
                </Text>
            ) : null}
        </Card>
    );
}

export function UserDetailsDrawer({
    userId,
    onClose,
}: {
    userId: string | null;
    onClose: () => void;
}) {
    const { settings, loaded } = useAdminSettings();
    const [activationsPerPage, setActivationsPerPage] = useTablePageSize(
        settings.dashboard.perPage,
        loaded,
    );
    const [paymentsPerPage, setPaymentsPerPage] = useTablePageSize(
        settings.dashboard.perPage,
        loaded,
    );
    const [detail, setDetail] = useState<AdminUserDetail | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [tab, setTab] = useState<string | null>('valuation');
    const [activations, setActivations] = useState<AdminActivationRow[]>([]);
    const [activationsTotal, setActivationsTotal] = useState(0);
    const [activationsPage, setActivationsPage] = useState(1);
    const [activationsLoading, setActivationsLoading] = useState(false);
    const [payments, setPayments] = useState<UserPaymentRow[]>([]);
    const [paymentsTotal, setPaymentsTotal] = useState(0);
    const [paymentsPage, setPaymentsPage] = useState(1);
    const [paymentsLoading, setPaymentsLoading] = useState(false);
    const [busy, setBusy] = useState(false);
    const detailRequest = useRef(0);
    const activationsRequest = useRef(0);
    const paymentsRequest = useRef(0);

    // Modal state.
    const [flagModal, setFlagModal] = useState(false);
    const [flagReason, setFlagReason] = useState('');
    const [flagNote, setFlagNote] = useState('');
    const [banModal, setBanModal] = useState(false);
    const [banReason, setBanReason] = useState('');
    const [expiryEdit, setExpiryEdit] = useState<{
        activationId: string;
        current: Date;
        currentRemainingSeconds: number;
        currentDownloadRate: number | null;
        currentUploadRate: number | null;
    } | null>(null);
    const [expiryValue, setExpiryValue] = useState<Date | null>(null);
    const [remainingTime, setRemainingTime] = useState<number | string>(
        0,
    );
    const [remainingTimeUnit, setRemainingTimeUnit] = useState('60');
    const [downloadBandwidth, setDownloadBandwidth] = useState<number | string>(0);
    const [uploadBandwidth, setUploadBandwidth] = useState<number | string>(0);
    const [downloadBandwidthUnit, setDownloadBandwidthUnit] = useState('mbps');
    const [uploadBandwidthUnit, setUploadBandwidthUnit] = useState('mbps');
    const downloadMultiplier = BANDWIDTH_UNITS.find(
        (unit) => unit.value === downloadBandwidthUnit,
    )!.multiplier;
    const uploadMultiplier = BANDWIDTH_UNITS.find(
        (unit) => unit.value === uploadBandwidthUnit,
    )!.multiplier;
    const downloadRate = bandwidthKbps(downloadBandwidth, downloadMultiplier);
    const uploadRate = bandwidthKbps(uploadBandwidth, uploadMultiplier);
    const bandwidthAvailable = expiryEdit !== null &&
        expiryEdit.currentDownloadRate !== null &&
        expiryEdit.currentUploadRate !== null;
    const [confirmDeactivate, setConfirmDeactivate] = useState<{
        activationId: string;
        packageTitle: string;
    } | null>(null);
    const [selectedPppoeAccountId, setSelectedPppoeAccountId] = useState<
        string | null
    >(null);
    const [pppoeNewPassword, setPppoeNewPassword] = useState('');
    const [showPassword, setShowPassword] = useState(false);
    const [tagModal, setTagModal] = useState(false);
    const [tagName, setTagName] = useState('');
    const [tagLocation, setTagLocation] = useState('');
    const [pppoeNasModal, setPppoeNasModal] =
        useState<AdminPppoeAccount | null>(null);
    const [nasDevices, setNasDevices] = useState<NasDeviceRow[] | null>(null);
    const [pppoeTargetNasId, setPppoeTargetNasId] = useState<string | null>(
        null,
    );
    const [pppoeStatusModal, setPppoeStatusModal] = useState<{
        account: AdminPppoeAccount;
        status: PppoeAccountStatus;
    } | null>(null);
    const [pppoeDisconnectModal, setPppoeDisconnectModal] =
        useState<AdminPppoeAccount | null>(null);
    const [pppoeLabelModal, setPppoeLabelModal] =
        useState<AdminPppoeAccount | null>(null);
    const [pppoeLabelValue, setPppoeLabelValue] = useState('');
    const [activationModal, setActivationModal] = useState(false);
    const [activationPackages, setActivationPackages] = useState<PackageRow[]>([]);
    const [activationPackageId, setActivationPackageId] = useState<string | null>(null);
    const [activationNasId, setActivationNasId] = useState<string | null>(null);
    const [activationPppoeAccountId, setActivationPppoeAccountId] = useState<string | null>(null);
    const [activationPaymentMethod, setActivationPaymentMethod] =
        useState<AdminActivationPaymentMethod>('cash');
    const [activationReference, setActivationReference] = useState('');
    const [activationAmount, setActivationAmount] = useState<number | string>(0);
    const [activationNote, setActivationNote] = useState('');
    const [activationCustom, setActivationCustom] = useState(false);
    const [activationExpiry, setActivationExpiry] = useState<Date | null>(null);
    const [activationTime, setActivationTime] = useState<number | string>(0);
    const [activationTimeUnit, setActivationTimeUnit] = useState('60');
    const [activationLoadingOptions, setActivationLoadingOptions] = useState(false);
    const navigate = useNavigate();

    const loadDetail = useCallback(async (id: string) => {
        const requestId = ++detailRequest.current;
        const res = await getAdminUser(id);
        if (requestId !== detailRequest.current) return;
        if (!res.success) {
            setError(res.message || 'Failed to load user');
            return;
        }
        if (!res.data) {
            setError('Failed to load user');
            return;
        }
        setError(null);
        setDetail(res.data);
    }, []);

    const loadActivations = useCallback(
        async (id: string, page: number, background = false) => {
            const requestId = ++activationsRequest.current;
            if (!background) setActivationsLoading(true);
            const res = await getUserActivations(id, {
                page,
                perPage: activationsPerPage,
            });
            if (requestId !== activationsRequest.current) return;
            setActivationsLoading(false);
            if (res.success && res.data) {
                setActivations(res.data.activations);
                setActivationsTotal(res.data.total);
            } else warnBackgroundFailure('load user activations', res);
        },
        [activationsPerPage],
    );

    const loadPayments = useCallback(
        async (id: string, page: number, background = false) => {
            const requestId = ++paymentsRequest.current;
            if (!background) setPaymentsLoading(true);
            const res = await getUserPayments(id, {
                page,
                perPage: paymentsPerPage,
            });
            if (requestId !== paymentsRequest.current) return;
            setPaymentsLoading(false);
            if (res.success && res.data) {
                setPayments(res.data.payments);
                setPaymentsTotal(res.data.total);
            } else warnBackgroundFailure('load user payments', res);
        },
        [paymentsPerPage],
    );

    useEffect(() => {
        if (!userId) return;
        setDetail(null);
        setError(null);
        setActivations([]);
        setActivationsTotal(0);
        setActivationsPage(1);
        setPayments([]);
        setPaymentsTotal(0);
        setPaymentsPage(1);
        setTab('valuation');
        setShowPassword(false);
        setSelectedPppoeAccountId(null);
        setTagModal(false);
        setPppoeNasModal(null);
        setPppoeStatusModal(null);
        setPppoeDisconnectModal(null);
        setPppoeLabelModal(null);
        setActivationModal(false);
        void loadDetail(userId);
        let refreshing = false;
        const timer = setInterval(async () => {
            if (refreshing) return;
            refreshing = true;
            await loadDetail(userId);
            refreshing = false;
        }, 10_000);
        return () => {
            clearInterval(timer);
            detailRequest.current += 1;
            activationsRequest.current += 1;
            paymentsRequest.current += 1;
        };
    }, [userId, loadDetail]);

    const detailLoaded = detail !== null;
    useEffect(() => {
        if (!userId || !detailLoaded) return;
        let refreshing = false;
        const load = async (background = false) => {
            if (refreshing) return;
            refreshing = true;
            if (tab === 'activations')
                await loadActivations(userId, activationsPage, background);
            if (tab === 'payments')
                await loadPayments(userId, paymentsPage, background);
            refreshing = false;
        };
        void load();
        const timer = setInterval(() => void load(true), 10_000);
        return () => {
            clearInterval(timer);
            activationsRequest.current += 1;
            paymentsRequest.current += 1;
        };
    }, [
        tab,
        userId,
        detailLoaded,
        activationsPage,
        paymentsPage,
        loadActivations,
        loadPayments,
    ]);

    // --- Actions ---------------------------------------------------------------

    const openTagModal = () => {
        setTagName(detail?.tag?.name ?? '');
        setTagLocation(detail?.tag?.location ?? '');
        setTagModal(true);
    };

    const submitTag = async () => {
        if (!userId) return;
        setBusy(true);
        const res = await setUserTag(userId, {
            name: tagName.trim() || null,
            location: tagLocation.trim() || null,
        });
        setBusy(false);
        notifyResult(res, 'Customer tag saved');
        if (res.success) {
            setTagModal(false);
            void loadDetail(userId);
        }
    };

    const submitFlag = async () => {
        if (!userId || !flagReason.trim()) return;
        setBusy(true);
        const res = await addUserFlag(userId, {
            reason: flagReason.trim(),
            note: flagNote.trim() || undefined,
        });
        setBusy(false);
        notifyResult(res, 'Flag added');
        if (res.success) {
            setFlagModal(false);
            setFlagReason('');
            setFlagNote('');
            void loadDetail(userId);
        }
    };

    const removeFlag = async (flagId: string) => {
        if (!userId) return;
        const res = await removeUserFlag(userId, flagId);
        notifyResult(res, 'Flag removed');
        if (res.success) void loadDetail(userId);
    };

    const submitBan = async () => {
        if (!userId) return;
        setBusy(true);
        const res = await banUser(userId, {
            reason: banReason.trim() || undefined,
        });
        setBusy(false);
        notifyResult(res, 'User banned');
        if (res.success) {
            setBanModal(false);
            setBanReason('');
            void loadDetail(userId);
        }
    };

    const submitUnban = async () => {
        if (!userId) return;
        setBusy(true);
        const res = await unbanUser(userId);
        setBusy(false);
        notifyResult(res, 'User unbanned');
        if (res.success) void loadDetail(userId);
    };

    const doActivate = async (activationId: string) => {
        if (!userId) return;
        setBusy(true);
        const res = await activateActivation(activationId);
        setBusy(false);
        notifyResult(res, 'Activation restored');
        if (res.success) {
            void loadActivations(userId, activationsPage);
            void loadDetail(userId);
        }
    };

    const doDeactivate = async (activationId: string) => {
        if (!userId) return;
        setBusy(true);
        const res = await deactivateActivation(activationId);
        setBusy(false);
        setConfirmDeactivate(null);
        notifyResult(
            res,
            res.success && res.data && res.data.sessionsDisconnected > 0
                ? `Package deactivated; ${res.data.sessionsDisconnected} live session(s) disconnected`
                : 'Package deactivated',
        );
        if (res.success) {
            void loadActivations(userId, activationsPage);
            void loadDetail(userId);
        }
    };

    const submitExpiry = async () => {
        if (
            !userId ||
            !expiryEdit ||
            !expiryValue ||
            busy ||
            (bandwidthAvailable && (downloadRate === null || uploadRate === null)) ||
            typeof remainingTime !== 'number' ||
            !Number.isFinite(remainingTime) ||
            remainingTime < 0
        ) {
            return;
        }
        setBusy(true);
        const res = await updateActivation(expiryEdit.activationId, {
            expireAt: expiryValue.toISOString(),
            remainingSeconds: Math.round(remainingTime * Number(remainingTimeUnit)),
            ...(bandwidthAvailable && downloadRate !== null && uploadRate !== null &&
            (downloadRate !== expiryEdit.currentDownloadRate ||
            uploadRate !== expiryEdit.currentUploadRate)
                ? { downloadRate, uploadRate }
                : {}),
        });
        setBusy(false);
        notifyResult(res, 'Activation limits updated');
        if (res.success) {
            setExpiryEdit(null);
            void loadActivations(userId, activationsPage);
            void loadDetail(userId);
        }
    };

    const updateRemainingTime = (
        value: number | string,
        unitValue = remainingTimeUnit,
    ) => {
        setRemainingTime(value);
        if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
            return;
        }
        setExpiryValue(new Date(Date.now() + value * Number(unitValue) * 1000));
    };

    const updateRemainingTimeUnit = (unitValue: string | null) => {
        if (!unitValue) return;
        setRemainingTimeUnit(unitValue);
        updateRemainingTime(remainingTime, unitValue);
    };

    const submitPppoePassword = async () => {
        if (!userId || !selectedPppoeAccountId) return;
        setBusy(true);
        const res = await setPppoePassword(
            selectedPppoeAccountId,
            pppoeNewPassword || undefined,
        );
        setBusy(false);
        notifyResult(
            res,
            res.success && res.data && res.data.sessionsDisconnected > 0
                ? `Password updated; ${res.data.sessionsDisconnected} live session(s) disconnected`
                : 'Password updated',
        );
        if (res.success) {
            setSelectedPppoeAccountId(null);
            setPppoeNewPassword('');
            setShowPassword(true);
            void loadDetail(userId);
        }
    };

    const openNasModal = (account: AdminPppoeAccount) => {
        setPppoeTargetNasId(account.nasDeviceId);
        setPppoeNasModal(account);
        if (!nasDevices) {
            void (async () => {
                const res = await getAllNasDevices();
                if (res.success && res.data) setNasDevices(res.data);
                else warnBackgroundFailure('load user detail NAS options', res);
            })();
        }
    };

    const submitNasMigration = async () => {
        if (!userId || !pppoeNasModal || !pppoeTargetNasId) return;
        setBusy(true);
        const res = await migratePppoeAccountNas(
            pppoeNasModal.id,
            pppoeTargetNasId,
        );
        setBusy(false);
        notifyResult(
            res,
            res.success && res.data && res.data.sessionsDisconnected > 0
                ? `Moved to the new network; ${res.data.sessionsDisconnected} live session(s) disconnected`
                : 'Moved to the new network',
        );
        if (res.success) {
            setPppoeNasModal(null);
            void loadDetail(userId);
        }
    };

    const submitPppoeStatus = async () => {
        if (!userId || !pppoeStatusModal) return;
        setBusy(true);
        const res = await setPppoeAccountStatus(
            pppoeStatusModal.account.id,
            pppoeStatusModal.status,
        );
        setBusy(false);
        const label =
            pppoeStatusModal.status === 'active'
                ? 'Account reactivated'
                : pppoeStatusModal.status === 'suspended'
                  ? 'Account suspended'
                  : 'Account closed';
        notifyResult(
            res,
            res.success && res.data && res.data.sessionsDisconnected > 0
                ? `${label}; ${res.data.sessionsDisconnected} live session(s) disconnected`
                : label,
        );
        if (res.success) {
            setPppoeStatusModal(null);
            void loadDetail(userId);
        }
    };

    const submitPppoeDisconnect = async () => {
        if (!userId || !pppoeDisconnectModal) return;
        setBusy(true);
        const res = await disconnectPppoeAccountSessions(
            pppoeDisconnectModal.id,
        );
        setBusy(false);
        notifyResult(
            res,
            res.success && res.data && res.data.sessionsDisconnected > 0
                ? `${res.data.sessionsDisconnected} live session(s) disconnected`
                : 'No live sessions to disconnect',
        );
        if (res.success) {
            setPppoeDisconnectModal(null);
            void loadDetail(userId);
        }
    };

    const submitPppoeLabel = async () => {
        if (!userId || !pppoeLabelModal) return;
        setBusy(true);
        const res = await setPppoeAccountLabel(
            pppoeLabelModal.id,
            pppoeLabelValue.trim() || null,
        );
        setBusy(false);
        notifyResult(res, 'Label saved');
        if (res.success) {
            setPppoeLabelModal(null);
            void loadDetail(userId);
        }
    };

    const openActivationModal = async () => {
        setActivationModal(true);
        setActivationPackageId(null);
        setActivationNasId(null);
        setActivationPppoeAccountId(null);
        setActivationPaymentMethod('cash');
        setActivationReference('');
        setActivationAmount(0);
        setActivationNote('');
        setActivationCustom(false);
        setActivationExpiry(null);
        setActivationTime(0);
        setActivationTimeUnit('60');
        if (activationPackages.length > 0 && nasDevices !== null) return;
        setActivationLoadingOptions(true);
        const [packagesResult, devicesResult] = await Promise.all([
            getAllAdminPackages({ archived: 'all' }),
            nasDevices === null ? getAllNasDevices() : Promise.resolve(null),
        ]);
        setActivationLoadingOptions(false);
        if (packagesResult.success && packagesResult.data) {
            setActivationPackages(packagesResult.data);
        } else {
            warnBackgroundFailure('load activation package options', packagesResult);
        }
        if (devicesResult?.success && devicesResult.data) {
            setNasDevices(devicesResult.data);
        } else if (devicesResult && !devicesResult.success) {
            warnBackgroundFailure('load activation NAS options', devicesResult);
        }
    };

    const selectedActivationPackage = activationPackages.find(
        (pkg) => pkg.id === activationPackageId,
    );
    const activationNasOptions = (nasDevices ?? [])
        .filter((device) =>
            selectedActivationPackage?.nasDeviceIds.includes(device.id),
        )
        .map((device) => ({
            value: device.id,
            label: device.location
                ? `${device.name} · ${device.location}`
                : device.name,
        }));
    const activationPppoeOptions = detail?.pppoeAccounts
        .filter(
            (account) =>
                account.status === 'active' &&
                account.nasDeviceId === activationNasId,
        )
        .map((account) => ({
            value: account.id,
            label: account.label
                ? `${account.label} · ${account.username}`
                : account.username,
        })) ?? [];

    const selectActivationPackage = (packageId: string | null) => {
        setActivationPackageId(packageId);
        setActivationNasId(null);
        setActivationPppoeAccountId(null);
        const pkg = activationPackages.find((row) => row.id === packageId);
        if (!pkg) return;
        setActivationAmount(Number(pkg.price));
        setActivationTime(pkg.sessionLength);
        setActivationTimeUnit('60');
        setActivationExpiry(
            new Date(Date.now() + pkg.sessionLength * 60 * 1000),
        );
    };

    const submitAdminActivation = async () => {
        if (
            !userId ||
            !activationPackageId ||
            !activationNasId ||
            typeof activationAmount !== 'number' ||
            (activationPaymentMethod !== 'free' && !activationReference.trim()) ||
            (selectedActivationPackage?.type === 'pppoe' &&
                !activationPppoeAccountId) ||
            (activationCustom &&
                (!activationExpiry ||
                    typeof activationTime !== 'number' ||
                    activationTime < 0))
        ) {
            return;
        }
        setBusy(true);
        const result = await createAdminUserActivation(userId, {
            packageId: activationPackageId,
            nasDeviceId: activationNasId,
            ...(activationPppoeAccountId
                ? { pppoeServiceAccountId: activationPppoeAccountId }
                : {}),
            paymentMethod: activationPaymentMethod,
            paymentReference:
                activationPaymentMethod === 'free'
                    ? undefined
                    : activationReference.trim(),
            amount:
                activationPaymentMethod === 'free' ? 0 : activationAmount,
            note: activationNote.trim() || undefined,
            ...(activationCustom && activationExpiry
                ? {
                      expireAt: activationExpiry.toISOString(),
                      remainingSeconds: Math.round(
                          (activationTime as number) *
                              Number(activationTimeUnit),
                      ),
                  }
                : {}),
        });
        setBusy(false);
        notifyResult(
            result,
            activationPaymentMethod === 'free'
                ? 'Free package granted and recorded'
                : 'Package activated and payment recorded',
        );
        if (!result.success) return;
        setActivationModal(false);
        setTab('activations');
        void loadDetail(userId);
        void loadActivations(userId, 1);
        setActivationsPage(1);
        if (payments.length > 0 || tab === 'payments') {
            void loadPayments(userId, 1);
            setPaymentsPage(1);
        }
    };

    // Deep-links into the payments / sessions logs pre-filtered to one
    // account; closes the drawer so the destination page is visible.
    const viewPppoePayments = (account: AdminPppoeAccount) => {
        navigate(`/payments?pppoeAccountId=${account.id}`);
    };

    const viewPppoeSessions = (account: AdminPppoeAccount) => {
        navigate(`/sessions?q=${encodeURIComponent(account.username)}`);
    };

    const avgPerPurchase =
        detail && detail.payments.paid > 0
            ? detail.payments.revenue / detail.payments.paid
            : 0;
    const displayName = detail?.tag?.name || detail?.name || detail?.phoneNumber;
    const identitySubtitle = detail
        ? [
              detail.phoneNumber !== displayName ? detail.phoneNumber : null,
              detail.tag?.location,
          ].filter(Boolean).join(' · ')
        : '';
    const activePppoeAccounts = detail?.pppoeAccounts.filter(
        (account) => account.status === 'active',
    ).length ?? 0;
    const hasHotspot = (detail?.activations.hotspot ?? 0) > 0;
    const hasPppoe = (detail?.activations.pppoe ?? 0) > 0 ||
        (detail?.pppoeAccounts.length ?? 0) > 0;
    // Ordered by operational importance; only the first four applicable badges show.
    const summaryBadges = detail ? [
        {
            key: 'banned',
            show: detail.banned,
            color: 'red',
            label: 'Banned',
        },
        {
            key: 'fup',
            show: detail.activations.underFup > 0,
            color: 'orange',
            label: `Under FUP${detail.activations.underFup > 1 ? ` (${detail.activations.underFup})` : ''}`,
        },
        {
            key: 'flags',
            show: detail.flags.length > 0,
            color: 'orange',
            label: `${detail.flags.length} flag${detail.flags.length === 1 ? '' : 's'}`,
        },
        {
            key: 'online',
            show: detail.online,
            color: 'green',
            label: 'Online',
        },
        {
            key: 'never-connected',
            show: !detail.online && detail.usage.sessions === 0 &&
                !detail.usage.lastSeen &&
                !detail.pppoeAccounts.some((account) => account.lastUsedAt),
            color: 'gray',
            label: 'Never connected',
        },
        {
            key: 'pppoe-accounts',
            show: activePppoeAccounts > 1,
            color: 'blue',
            label: `${activePppoeAccounts} active PPPoE accounts`,
        },
        {
            key: 'services',
            show: hasHotspot || hasPppoe,
            color: 'grape',
            label: hasHotspot && hasPppoe ? 'Hotspot + PPPoE' : hasHotspot ? 'Hotspot' : 'PPPoE',
        },
        {
            key: 'last-paid',
            show: Boolean(detail.payments.lastAt),
            color: 'gray',
            label: detail.payments.lastAt
                ? `Last paid ${dayjs(detail.payments.lastAt).fromNow()}`
                : '',
        },
    ].filter((badge) => badge.show).slice(0, 4) : [];

    return (
        <Drawer
            opened={userId !== null}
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
                    {detail ? (
                        <Avatar src={detail.image} radius='xl' size='md'>
                            {displayName?.slice(0, 1).toUpperCase()}
                        </Avatar>
                    ) : null}
                    <Stack
                        gap={0}
                        style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}
                    >
                        <Title component='span' order={4}>
                            {displayName || 'User details'}
                        </Title>
                        {identitySubtitle ? (
                            <Text size='xs' c='dimmed'>
                                {identitySubtitle}
                            </Text>
                        ) : null}
                    </Stack>
                    {detail ? (
                        <Group gap='xs' wrap='nowrap' style={{ flexShrink: 0 }}>
                            <Button
                                size='xs'
                                px='xs'
                                leftSection={<MdAdd size={14} />}
                                onClick={() => void openActivationModal()}
                            >
                                Activate package
                            </Button>
                            <Button
                                size='xs'
                                px='xs'
                                variant='light'
                                aria-label={
                                    detail.tag?.name || detail.tag?.location
                                        ? 'Edit customer labels and audience tags'
                                        : 'Add customer labels and audience tags'
                                }
                                leftSection={<MdEdit size={14} />}
                                onClick={openTagModal}
                            >
                                Edit
                            </Button>
                            <Button
                                size='xs'
                                px='xs'
                                variant='light'
                                color='orange'
                                aria-label='Flag user'
                                leftSection={<MdFlag size={14} />}
                                onClick={() => setFlagModal(true)}
                            >
                                Flag
                            </Button>
                            {detail.banned ? (
                                <Button
                                    size='xs'
                                    px='xs'
                                    variant='light'
                                    color='green'
                                    leftSection={<MdCheckCircle size={14} />}
                                    loading={busy}
                                    onClick={() => void submitUnban()}
                                >
                                    Unban
                                </Button>
                            ) : (
                                <Button
                                    size='xs'
                                    px='xs'
                                    variant='light'
                                    color='red'
                                    leftSection={<MdBlock size={14} />}
                                    onClick={() => setBanModal(true)}
                                >
                                    Ban
                                </Button>
                            )}
                        </Group>
                    ) : null}
                </Group>
            }
        >
            {error && !detail ? (
                <Text c='red'>{error}</Text>
            ) : !detail ? (
                <Center py='xl'>
                    <ResourceLoader label='Loading user details' />
                </Center>
            ) : (
                <Stack gap='md'>
                    {summaryBadges.length > 0 ? (
                        <Group gap='xs'>
                            {summaryBadges.map((badge) => (
                                <Badge
                                    key={badge.key}
                                    color={badge.color}
                                    variant={badge.key === 'fup' ? 'filled' : 'light'}
                                >
                                    {badge.label}
                                </Badge>
                            ))}
                        </Group>
                    ) : null}

                    {detail.banned && detail.banReason ? (
                        <Text size='sm' c='red'>
                            Ban reason: {detail.banReason}
                        </Text>
                    ) : null}

                    {detail.pinResetOtp ? (
                        <Card withBorder padding='sm' radius='md'>
                            <Group justify='space-between' wrap='wrap'>
                                <Group gap='xs'>
                                    <MdLockReset size={16} color='orange' />
                                    <Text size='sm' fw={600}>
                                        Pending PIN reset code
                                    </Text>
                                    <Badge
                                        color='orange'
                                        variant='light'
                                        size='sm'
                                    >
                                        debug
                                    </Badge>
                                </Group>
                                <Group gap={4}>
                                    <Text size='lg' fw={700}>
                                        {detail.pinResetOtp}
                                    </Text>
                                    <CopyButton value={detail.pinResetOtp}>
                                        {({ copy }) => (
                                            <ActionIcon
                                                variant='subtle'
                                                aria-label='Copy PIN reset code'
                                                onClick={copy}
                                            >
                                                <MdContentCopy size={14} />
                                            </ActionIcon>
                                        )}
                                    </CopyButton>
                                </Group>
                            </Group>
                            <Text size='xs' c='dimmed' mt={4}>
                                SMS delivery is not integrated yet — give this
                                code to the customer so they can complete the
                                forget-PIN flow. Expires{' '}
                                {detail.pinResetOtpExpiresAt
                                    ? dayjs(
                                          detail.pinResetOtpExpiresAt,
                                      ).fromNow()
                                    : 'soon'}
                                .
                            </Text>
                        </Card>
                    ) : null}

                    {userId ? <ThroughputChart key={userId} kind='customer' id={userId} /> : null}

                    <Tabs value={tab} onChange={setTab}>
                        <Tabs.List>
                            <Tabs.Tab value='valuation'>Valuation</Tabs.Tab>
                            <Tabs.Tab value='activations'>
                                Activations ({detail.activations.total})
                            </Tabs.Tab>
                            <Tabs.Tab value='payments'>
                                Payments ({detail.payments.total})
                            </Tabs.Tab>
                            <Tabs.Tab value='pppoe'>PPPoE</Tabs.Tab>
                        </Tabs.List>

                        {/* --- Valuation ------------------------------------- */}
                        <Tabs.Panel value='valuation' pt='md'>
                            <Stack gap='md'>
                                <Grid>
                                    <Grid.Col span={{ base: 12, xs: 6, sm: 4 }}>
                                        <StatCard
                                            label='Lifetime spend'
                                            value={formatMoney(
                                                detail.payments.revenue,
                                            )}
                                            sub={`avg ${formatMoney(avgPerPurchase)} per purchase`}
                                        />
                                    </Grid.Col>
                                    <Grid.Col span={{ base: 12, xs: 6, sm: 4 }}>
                                        <StatCard
                                            label='Paid purchases'
                                            value={detail.payments.paid}
                                            sub={`${detail.payments.pending} pending · ${detail.payments.failed} failed`}
                                        />
                                    </Grid.Col>
                                    <Grid.Col span={{ base: 12, xs: 6, sm: 4 }}>
                                        <StatCard
                                            label='Active activations'
                                            value={detail.activations.active}
                                            sub={`${detail.activations.hotspot} hotspot · ${detail.activations.pppoe} pppoe${detail.activations.underFup > 0 ? ` · ${detail.activations.underFup} under FUP` : ''}`}
                                        />
                                    </Grid.Col>
                                    <Grid.Col span={{ base: 12, xs: 6, sm: 4 }}>
                                        <StatCard
                                            label='First purchase'
                                            value={
                                                detail.payments.firstAt
                                                    ? formatDate(
                                                          detail.payments
                                                              .firstAt,
                                                      )
                                                    : '—'
                                            }
                                        />
                                    </Grid.Col>
                                    <Grid.Col span={{ base: 12, xs: 6, sm: 4 }}>
                                        <StatCard
                                            label='Last payment'
                                            value={
                                                detail.payments.lastAt
                                                    ? dayjs(
                                                          detail.payments
                                                              .lastAt,
                                                      ).fromNow()
                                                    : '—'
                                            }
                                        />
                                    </Grid.Col>
                                    <Grid.Col span={{ base: 12, xs: 6, sm: 4 }}>
                                        <StatCard
                                            label='Data used'
                                            value={formatBytes(
                                                detail.usage.octets,
                                            )}
                                            sub={`${detail.usage.sessions} sessions · ${formatSeconds(detail.usage.seconds)} online`}
                                        />
                                    </Grid.Col>
                                    <Grid.Col span={{ base: 12, sm: 6 }}>
                                        <StatCard
                                            label='Registered'
                                            value={formatDate(detail.createdAt)}
                                        />
                                    </Grid.Col>
                                    <Grid.Col span={{ base: 12, sm: 6 }}>
                                        <StatCard
                                            label='Last seen'
                                            value={
                                                detail.usage.lastSeen
                                                    ? dayjs(
                                                          detail.usage.lastSeen,
                                                      ).fromNow()
                                                    : 'Never connected'
                                            }
                                        />
                                    </Grid.Col>
                                </Grid>

                                <Divider
                                    label={
                                        <Title order={5}>
                                            {`Flags (${detail.flags.length})`}
                                        </Title>
                                    }
                                    labelPosition='left'
                                />
                                {detail.flags.length === 0 ? (
                                    <AccountingEmptyState
                                        icon={<MdFlag size={28} aria-hidden />}
                                        title='No flags'
                                        description='No flags have been added to this customer.'
                                    />
                                ) : (
                                    <Stack gap='xs'>
                                        {detail.flags.map((flag) => (
                                            <Card
                                                key={flag.id}
                                                withBorder
                                                padding='sm'
                                                radius='md'
                                            >
                                                <Group justify='space-between'>
                                                    <Group gap='xs'>
                                                        <MdFlag color='orange' />
                                                        <Text
                                                            size='sm'
                                                            fw={600}
                                                        >
                                                            {flag.reason}
                                                        </Text>
                                                    </Group>
                                                    <ActionIcon
                                                        variant='subtle'
                                                        color='red'
                                                        aria-label='Remove flag'
                                                        onClick={() =>
                                                            void removeFlag(
                                                                flag.id,
                                                            )
                                                        }
                                                    >
                                                        <MdDelete size={16} />
                                                    </ActionIcon>
                                                </Group>
                                                {flag.note ? (
                                                    <Text
                                                        size='xs'
                                                        c='dimmed'
                                                        mt={4}
                                                    >
                                                        {flag.note}
                                                    </Text>
                                                ) : null}
                                                <Text
                                                    size='xs'
                                                    c='dimmed'
                                                    mt={4}
                                                >
                                                    {formatDateTime(
                                                        flag.createdAt,
                                                    )}
                                                    {flag.creatorName
                                                        ? ` · by ${flag.creatorName}`
                                                        : ''}
                                                </Text>
                                            </Card>
                                        ))}
                                    </Stack>
                                )}
                            </Stack>
                        </Tabs.Panel>

                        {/* --- Activations ----------------------------------- */}
                        <Tabs.Panel value='activations' pt='md'>
                            {activationsLoading ? (
                                <Center py='md'>
                                    <ResourceLoader label='Loading user activations' />
                                </Center>
                            ) : activations.length === 0 ? (
                                <AccountingEmptyState
                                    icon={<MdInventory2 size={28} aria-hidden />}
                                    title='No package activations'
                                    description='Package activations for this customer will appear here.'
                                />
                            ) : (
                                <Table.ScrollContainer
                                    minWidth={780}
                                    aria-label='User activations'
                                >
                                    <Table striped stickyHeader>
                                        <Table.Thead>
                                            <Table.Tr>
                                                <Table.Th>#</Table.Th>
                                                <Table.Th w={180}>
                                                    Package
                                                </Table.Th>
                                                <Table.Th w={130}>
                                                    Status
                                                </Table.Th>
                                                <Table.Th>Usage</Table.Th>
                                                <Table.Th>Expires</Table.Th>
                                                <Table.Th
                                                    ta='right'
                                                    className='admin-table-actions'
                                                >
                                                    Actions
                                                </Table.Th>
                                            </Table.Tr>
                                        </Table.Thead>
                                        <Table.Tbody>
                                            {activations.map((a, i) => (
                                                <Table.Tr key={a.activationId}>
                                                    <Table.Td>
                                                        {tableRowNumber(
                                                            activationsPage,
                                                            activationsPerPage,
                                                            i,
                                                        )}
                                                    </Table.Td>
                                                    <Table.Td>
                                                        <Group gap={4} wrap='nowrap' maw={360} className='admin-package-label'>
                                                            <Text
                                                                size='sm'
                                                                fw={500}
                                                                truncate
                                                                maw={220}
                                                                style={{ minWidth: 0, flexShrink: 1 }}
                                                                title={formatPackageTitle(a.packageTitle, a.packageCategory)}
                                                            >
                                                                {formatPackageTitle(a.packageTitle, a.packageCategory)}
                                                            </Text>
                                                            <ArchivedPackageBadge
                                                                archivedAt={
                                                                    a.packageArchivedAt
                                                                }
                                                            />
                                                            {a.adminProvisioning ? (
                                                                <Badge
                                                                    color={
                                                                        a.adminProvisioning.free
                                                                            ? 'orange'
                                                                            : 'violet'
                                                                    }
                                                                    variant='light'
                                                                    size='xs'
                                                                >
                                                                    {a.adminProvisioning.free
                                                                        ? 'Free grant'
                                                                        : 'Admin issued'}
                                                                </Badge>
                                                            ) : null}
                                                        </Group>
                                                        <Text
                                                            size='xs'
                                                            c='dimmed'
                                                        >
                                                            {a.packageType} ●{' '}
                                                            {a.username}
                                                        </Text>
                                                        {a.adminProvisioning ? (
                                                            <Text
                                                                size='xs'
                                                                c='dimmed'
                                                            >
                                                                {a.adminProvisioning.paymentMethod ===
                                                                'mpesa'
                                                                    ? 'M-Pesa'
                                                                    : a.adminProvisioning.paymentMethod}
                                                                {a.adminProvisioning.paymentReference
                                                                    ? ` · ${a.adminProvisioning.paymentReference}`
                                                                    : ''}
                                                            </Text>
                                                        ) : null}
                                                    </Table.Td>
                                                    <Table.Td>
                                                        <Group gap={4}>
                                                            {a.online ? (
                                                                <Badge
                                                                    color='green'
                                                                    variant='light'
                                                                    size='sm'
                                                                >
                                                                    Online
                                                                </Badge>
                                                            ) : null}
                                                            <Badge
                                                                color={
                                                                    a.deactivated
                                                                        ? 'red'
                                                                        : a.expired
                                                                          ? 'gray'
                                                                          : 'blue'
                                                                }
                                                                variant='light'
                                                                size='sm'
                                                            >
                                                                {a.deactivated
                                                                    ? 'Deactivated'
                                                                    : a.expired
                                                                      ? 'Expired'
                                                                      : 'Active'}
                                                            </Badge>
                                                            {a.fairUsage
                                                                ?.throttled ? (
                                                                <Badge
                                                                    color='orange'
                                                                    variant='filled'
                                                                    size='sm'
                                                                >
                                                                    Under FUP
                                                                </Badge>
                                                            ) : a.fairUsage ? (
                                                                <Badge
                                                                    color='cyan'
                                                                    variant='light'
                                                                    size='sm'
                                                                >
                                                                    FUP
                                                                    monitored
                                                                </Badge>
                                                            ) : null}
                                                        </Group>
                                                    </Table.Td>
                                                    <Table.Td>
                                                        <Text size='xs'>
                                                            {formatSeconds(
                                                                a.usedSeconds,
                                                            )}{' '}
                                                            /{' '}
                                                            {formatSeconds(
                                                                a.sessionLimitSeconds,
                                                            )}
                                                        </Text>
                                                        <Text
                                                            size='xs'
                                                            c='dimmed'
                                                        >
                                                            {formatSeconds(
                                                                a.remainingSeconds ??
                                                                    0,
                                                            )}{' '}
                                                            remaining ●{' '}
                                                            {formatBytes(
                                                                a.octetsUsed,
                                                            )}{' '}
                                                            {a.octetsLimit
                                                                ? ` / ${formatBytes(a.octetsLimit)}`
                                                                : ''}
                                                        </Text>{' '}
                                                        {a.fairUsage ? (
                                                            <Stack
                                                                gap={3}
                                                                mt={5}
                                                            >
                                                                <Progress
                                                                    aria-label={`Fair usage for ${formatPackageTitle(a.packageTitle, a.packageCategory)}`}
                                                                    value={Math.min(
                                                                        100,
                                                                        (a
                                                                            .fairUsage
                                                                            .usedBytes /
                                                                            a
                                                                                .fairUsage
                                                                                .limitBytes) *
                                                                            100,
                                                                    )}
                                                                    color={
                                                                        a
                                                                            .fairUsage
                                                                            .throttled
                                                                            ? 'orange'
                                                                            : 'cyan'
                                                                    }
                                                                    size='sm'
                                                                />
                                                                <Text
                                                                    size='xs'
                                                                    c={
                                                                        a
                                                                            .fairUsage
                                                                            .throttled
                                                                            ? 'orange'
                                                                            : 'dimmed'
                                                                    }
                                                                    fw={
                                                                        a
                                                                            .fairUsage
                                                                            .throttled
                                                                            ? 600
                                                                            : 400
                                                                    }
                                                                >
                                                                    {formatBytes(
                                                                        a
                                                                            .fairUsage
                                                                            .usedBytes,
                                                                    )}{' '}
                                                                    /{' '}
                                                                    {formatBytes(
                                                                        a
                                                                            .fairUsage
                                                                            .limitBytes,
                                                                    )}{' '}
                                                                    in{' '}
                                                                    {a.fairUsage
                                                                        .windowUnit ===
                                                                    'session'
                                                                        ? 'this session'
                                                                        : `${a.fairUsage.windowValue} ${a.fairUsage.windowUnit}`}
                                                                </Text>
                                                                {a.fairUsage
                                                                    .throttled ? (
                                                                    <Text
                                                                        size='xs'
                                                                        c='dimmed'
                                                                    >
                                                                        Throttled
                                                                        to{' '}
                                                                        {formatPackageRate(
                                                                            a
                                                                                .fairUsage
                                                                                .uploadRate,
                                                                        )}{' '}
                                                                        /{' '}
                                                                        {formatPackageRate(
                                                                            a
                                                                                .fairUsage
                                                                                .downloadRate,
                                                                        )}{' '}
                                                                        up/down
                                                                    </Text>
                                                                ) : (
                                                                    <Text
                                                                        size='xs'
                                                                        c='dimmed'
                                                                    >
                                                                        {formatBytes(
                                                                            a
                                                                                .fairUsage
                                                                                .remainingBytes,
                                                                        )}{' '}
                                                                        remaining
                                                                    </Text>
                                                                )}
                                                            </Stack>
                                                        ) : null}
                                                    </Table.Td>
                                                    <Table.Td>
                                                        <Text size='xs'>
                                                            {formatDateTime(
                                                                a.expireAt,
                                                            )}
                                                        </Text>
                                                        <Text
                                                            size='xs'
                                                            c='dimmed'
                                                        >
                                                            {a.deactivatedAt
                                                                ? `Deactivated ${dayjs(a.deactivatedAt).fromNow()}`
                                                                : `Activated ${dayjs(a.activatedAt).fromNow()}`}
                                                        </Text>
                                                    </Table.Td>
                                                    <Table.Td className='admin-table-actions'>
                                                        <TableRowActions
                                                            actions={[
                                                                ...(a.deactivated
                                                                    ? [{
                                                                          label: 'Reactivate with current limits',
                                                                          ariaLabel: 'Activate',
                                                                          icon: <MdPowerSettingsNew size={16} />,
                                                                          color: 'green',
                                                                          loading: busy,
                                                                          onClick: () => void doActivate(a.activationId),
                                                                      }]
                                                                    : !a.expired
                                                                      ? [{
                                                                            label: 'Deactivate client package',
                                                                            ariaLabel: `Deactivate ${formatPackageTitle(a.packageTitle, a.packageCategory)}`,
                                                                            icon: <MdBlock size={16} />,
                                                                            color: 'red',
                                                                            onClick: () =>
                                                                                setConfirmDeactivate({
                                                                                    activationId:
                                                                                        a.activationId,
                                                                                    packageTitle:
                                                                                        formatPackageTitle(a.packageTitle, a.packageCategory),
                                                                                }),
                                                                        }]
                                                                      : []),
                                                                {
                                                                    label: 'Edit expiry, time and bandwidth',
                                                                    ariaLabel: 'Edit activation limits',
                                                                    icon: <MdEdit size={16} />,
                                                                    onClick: () => {
                                                                        setExpiryEdit(
                                                                            {
                                                                                activationId:
                                                                                    a.activationId,
                                                                                current:
                                                                                    new Date(
                                                                                        a.expireAt,
                                                                                    ),
                                                                                currentRemainingSeconds:
                                                                                    a.remainingSeconds ??
                                                                                    0,
                                                                                currentDownloadRate: a.bandwidth?.downloadRate ?? null,
                                                                                currentUploadRate: a.bandwidth?.uploadRate ?? null,
                                                                            },
                                                                        );
                                                                        setExpiryValue(
                                                                            new Date(
                                                                                a.expireAt,
                                                                            ),
                                                                        );
                                                                        setDownloadBandwidth(a.bandwidth ? a.bandwidth.downloadRate / 1_000 : '');
                                                                        setUploadBandwidth(a.bandwidth ? a.bandwidth.uploadRate / 1_000 : '');
                                                                        setDownloadBandwidthUnit('mbps');
                                                                        setUploadBandwidthUnit('mbps');
                                                                        const unit =
                                                                            bestRemainingTimeUnit(
                                                                                a.remainingSeconds ??
                                                                                    0,
                                                                            );
                                                                        setRemainingTimeUnit(
                                                                            unit.value,
                                                                        );
                                                                        setRemainingTime(
                                                                            (a.remainingSeconds ??
                                                                                0) /
                                                                                unit.seconds,
                                                                        );
                                                                    },
                                                                },
                                                            ]}
                                                        />
                                                    </Table.Td>
                                                </Table.Tr>
                                            ))}
                                        </Table.Tbody>
                                    </Table>
                                </Table.ScrollContainer>
                            )}
                            <TablePagination
                                page={activationsPage}
                                perPage={activationsPerPage}
                                total={activationsTotal}
                                onChange={setActivationsPage}
                                onPerPageChange={(value) => {
                                    setActivationsPerPage(value);
                                    setActivationsPage(1);
                                }}
                                rowsLabel='Activations rows per page'
                                loading={activationsLoading}
                            />
                        </Tabs.Panel>

                        {/* --- Payments -------------------------------------- */}
                        <Tabs.Panel value='payments' pt='md'>
                            {paymentsLoading ? (
                                <Center py='md'>
                                    <ResourceLoader label='Loading user payments' />
                                </Center>
                            ) : payments.length === 0 ? (
                                <AccountingEmptyState
                                    icon={<MdPayments size={28} aria-hidden />}
                                    title='No payments yet'
                                    description='Payments recorded for this customer will appear here.'
                                />
                            ) : (
                                <Table.ScrollContainer
                                    minWidth={680}
                                    aria-label='User payments'
                                >
                                    <Table striped stickyHeader>
                                        <Table.Thead>
                                            <Table.Tr>
                                                <Table.Th>#</Table.Th>
                                                <Table.Th>Date</Table.Th>
                                                <Table.Th>Package</Table.Th>
                                                <Table.Th>Amount</Table.Th>
                                                <Table.Th>Status</Table.Th>
                                                <Table.Th>Reference</Table.Th>
                                            </Table.Tr>
                                        </Table.Thead>
                                        <Table.Tbody>
                                            {payments.map((p, i) => (
                                                <Table.Tr key={p.id}>
                                                    <Table.Td>
                                                        {tableRowNumber(
                                                            paymentsPage,
                                                            paymentsPerPage,
                                                            i,
                                                        )}
                                                    </Table.Td>
                                                    <Table.Td>
                                                        <Text size='xs'>
                                                            {formatDateTime(
                                                                p.createdAt,
                                                            )}
                                                        </Text>
                                                    </Table.Td>
                                                    <Table.Td>
                                                        <Group gap={4} wrap='nowrap' maw={300} className='admin-package-label'>
                                                            <Text
                                                                size='sm'
                                                                truncate
                                                                maw={220}
                                                                style={{ minWidth: 0, flexShrink: 1 }}
                                                                title={formatPackageTitle(p.packageTitle, p.packageCategory)}
                                                            >
                                                                {formatPackageTitle(p.packageTitle, p.packageCategory)}
                                                            </Text>
                                                            <ArchivedPackageBadge
                                                                archivedAt={
                                                                    p.packageArchivedAt
                                                                }
                                                            />
                                                        </Group>
                                                        <Text
                                                            size='xs'
                                                            c='dimmed'
                                                        >
                                                            {p.packageType}
                                                        </Text>
                                                    </Table.Td>
                                                    <Table.Td>
                                                        {formatPaymentAmount(
                                                            p.amount,
                                                        )}
                                                    </Table.Td>
                                                    <Table.Td>
                                                        <Badge
                                                            size='sm'
                                                            variant='light'
                                                            color={
                                                                PAYMENT_BADGE[
                                                                    p.status
                                                                ]?.color ??
                                                                'gray'
                                                            }
                                                        >
                                                            {PAYMENT_BADGE[
                                                                p.status
                                                            ]?.label ??
                                                                p.status}
                                                        </Badge>
                                                    </Table.Td>
                                                    <Table.Td>
                                                        <PaymentRefCell
                                                            provider={
                                                                p.provider
                                                            }
                                                            providerTransactionId={
                                                                p.providerTransactionId
                                                            }
                                                        />
                                                    </Table.Td>
                                                </Table.Tr>
                                            ))}
                                        </Table.Tbody>
                                    </Table>
                                </Table.ScrollContainer>
                            )}
                            <TablePagination
                                page={paymentsPage}
                                perPage={paymentsPerPage}
                                total={paymentsTotal}
                                onChange={setPaymentsPage}
                                onPerPageChange={(value) => {
                                    setPaymentsPerPage(value);
                                    setPaymentsPage(1);
                                }}
                                rowsLabel='Payments rows per page'
                                loading={paymentsLoading}
                            />
                        </Tabs.Panel>

                        {/* --- PPPoE ----------------------------------------- */}
                        <Tabs.Panel value='pppoe' pt='md'>
                            {detail.activations.pppoe === 0 &&
                            detail.pppoeAccounts.length === 0 ? (
                                <AccountingEmptyState
                                    icon={<MdHistory size={28} aria-hidden />}
                                    title='No PPPoE history'
                                    description='This customer has no PPPoE activations or provisioned accounts.'
                                />
                            ) : detail.pppoeAccounts.length === 0 ? (
                                <AccountingEmptyState
                                    icon={<MdKey size={28} aria-hidden />}
                                    title='No PPPoE credentials'
                                    description='This customer has PPPoE activation history, but no account credentials have been provisioned.'
                                />
                            ) : (
                                <Stack gap='md'>
                                    {detail.pppoeAccounts.map((account) => {
                                        const status =
                                            PPPOE_STATUS_BADGE[account.status];

                                        return (
                                            <Card
                                                key={account.id}
                                                withBorder
                                                padding='md'
                                                radius='md'
                                            >
                                                <Stack gap='sm'>
                                                    <Group
                                                        justify='space-between'
                                                        align='flex-start'
                                                        wrap='wrap'
                                                    >
                                                        <Stack gap={2}>
                                                            <Text fw={600}>
                                                                {account.label ||
                                                                    'PPPoE account'}
                                                            </Text>
                                                            <Text
                                                                size='xs'
                                                                c='dimmed'
                                                            >
                                                                Network:{' '}
                                                                {account.nasName ??
                                                                    'Unassigned'}
                                                            </Text>
                                                            <Text
                                                                size='xs'
                                                                c='dimmed'
                                                            >
                                                                Last used:{' '}
                                                                {account.lastUsedAt
                                                                    ? formatDateTime(
                                                                          account.lastUsedAt,
                                                                      )
                                                                    : 'Never'}
                                                            </Text>
                                                        </Stack>
                                                        <Badge
                                                            color={
                                                                status?.color ??
                                                                'gray'
                                                            }
                                                            variant='light'
                                                        >
                                                            {status?.label ??
                                                                account.status}
                                                        </Badge>
                                                    </Group>

                                                    <TextInput
                                                        label='PPPoE username'
                                                        value={account.username}
                                                        readOnly
                                                        rightSection={
                                                            <CopyButton
                                                                value={
                                                                    account.username
                                                                }
                                                            >
                                                                {({ copy }) => (
                                                                    <ActionIcon
                                                                        variant='subtle'
                                                                        aria-label={`Copy username for ${account.label || account.username}`}
                                                                        onClick={
                                                                            copy
                                                                        }
                                                                    >
                                                                        <MdContentCopy
                                                                            size={
                                                                                14
                                                                            }
                                                                        />
                                                                    </ActionIcon>
                                                                )}
                                                            </CopyButton>
                                                        }
                                                    />
                                                    <TextInput
                                                        label='PPPoE password'
                                                        type={
                                                            showPassword
                                                                ? 'text'
                                                                : 'password'
                                                        }
                                                        value={
                                                            account.password ??
                                                            ''
                                                        }
                                                        placeholder='Not provisioned'
                                                        readOnly
                                                        rightSectionWidth={68}
                                                        rightSection={
                                                            <Group gap={2}>
                                                                <ActionIcon
                                                                    variant='subtle'
                                                                    aria-label={`${showPassword ? 'Hide' : 'Show'} password for ${account.label || account.username}`}
                                                                    disabled={
                                                                        !account.password
                                                                    }
                                                                    onClick={() =>
                                                                        setShowPassword(
                                                                            (
                                                                                v,
                                                                            ) =>
                                                                                !v,
                                                                        )
                                                                    }
                                                                >
                                                                    {showPassword ? (
                                                                        <MdVisibilityOff
                                                                            size={
                                                                                14
                                                                            }
                                                                        />
                                                                    ) : (
                                                                        <MdVisibility
                                                                            size={
                                                                                14
                                                                            }
                                                                        />
                                                                    )}
                                                                </ActionIcon>
                                                                <CopyButton
                                                                    value={
                                                                        account.password ??
                                                                        ''
                                                                    }
                                                                >
                                                                    {({
                                                                        copy,
                                                                    }) => (
                                                                        <ActionIcon
                                                                            variant='subtle'
                                                                            aria-label={`Copy password for ${account.label || account.username}`}
                                                                            disabled={
                                                                                !account.password
                                                                            }
                                                                            onClick={
                                                                                copy
                                                                            }
                                                                        >
                                                                            <MdContentCopy
                                                                                size={
                                                                                    14
                                                                                }
                                                                            />
                                                                        </ActionIcon>
                                                                    )}
                                                                </CopyButton>
                                                            </Group>
                                                        }
                                                    />
                                                    <Stack gap={6}>
                                                        <Group
                                                            gap='xs'
                                                            wrap='wrap'
                                                        >
                                                            <Button
                                                                size='xs'
                                                                variant='light'
                                                                leftSection={
                                                                    <MdLockReset
                                                                        size={
                                                                            14
                                                                        }
                                                                    />
                                                                }
                                                                onClick={() => {
                                                                    setPppoeNewPassword(
                                                                        '',
                                                                    );
                                                                    setSelectedPppoeAccountId(
                                                                        account.id,
                                                                    );
                                                                }}
                                                            >
                                                                Change / rotate
                                                                password
                                                            </Button>
                                                            <Button
                                                                size='xs'
                                                                variant='light'
                                                                leftSection={
                                                                    <MdSwapHoriz
                                                                        size={
                                                                            14
                                                                        }
                                                                    />
                                                                }
                                                                onClick={() =>
                                                                    openNasModal(
                                                                        account,
                                                                    )
                                                                }
                                                            >
                                                                Reassign network
                                                            </Button>
                                                            <Button
                                                                size='xs'
                                                                variant='light'
                                                                leftSection={
                                                                    <MdEdit
                                                                        size={
                                                                            14
                                                                        }
                                                                    />
                                                                }
                                                                onClick={() => {
                                                                    setPppoeLabelValue(
                                                                        account.label ??
                                                                            '',
                                                                    );
                                                                    setPppoeLabelModal(
                                                                        account,
                                                                    );
                                                                }}
                                                            >
                                                                Edit label
                                                            </Button>
                                                            <Button
                                                                size='xs'
                                                                variant='light'
                                                                leftSection={
                                                                    <MdWifiTetheringOff
                                                                        size={
                                                                            14
                                                                        }
                                                                    />
                                                                }
                                                                onClick={() =>
                                                                    setPppoeDisconnectModal(
                                                                        account,
                                                                    )
                                                                }
                                                            >
                                                                Disconnect
                                                                sessions
                                                            </Button>
                                                            {account.status ===
                                                            'active' ? (
                                                                <>
                                                                    <Button
                                                                        size='xs'
                                                                        variant='light'
                                                                        color='orange'
                                                                        leftSection={
                                                                            <MdBlock
                                                                                size={
                                                                                    14
                                                                                }
                                                                            />
                                                                        }
                                                                        onClick={() =>
                                                                            setPppoeStatusModal(
                                                                                {
                                                                                    account,
                                                                                    status: 'suspended',
                                                                                },
                                                                            )
                                                                        }
                                                                    >
                                                                        Suspend
                                                                    </Button>
                                                                    <Button
                                                                        size='xs'
                                                                        variant='light'
                                                                        color='red'
                                                                        leftSection={
                                                                            <MdClose
                                                                                size={
                                                                                    14
                                                                                }
                                                                            />
                                                                        }
                                                                        onClick={() =>
                                                                            setPppoeStatusModal(
                                                                                {
                                                                                    account,
                                                                                    status: 'closed',
                                                                                },
                                                                            )
                                                                        }
                                                                    >
                                                                        Close
                                                                    </Button>
                                                                </>
                                                            ) : (
                                                                <Button
                                                                    size='xs'
                                                                    variant='light'
                                                                    color='green'
                                                                    leftSection={
                                                                        <MdCheckCircle
                                                                            size={
                                                                                14
                                                                            }
                                                                        />
                                                                    }
                                                                    onClick={() =>
                                                                        setPppoeStatusModal(
                                                                            {
                                                                                account,
                                                                                status: 'active',
                                                                            },
                                                                        )
                                                                    }
                                                                >
                                                                    Reactivate
                                                                </Button>
                                                            )}
                                                            <Button
                                                                size='xs'
                                                                variant='subtle'
                                                                rightSection={
                                                                    <MdOpenInNew
                                                                        size={
                                                                            14
                                                                        }
                                                                    />
                                                                }
                                                                onClick={() =>
                                                                    viewPppoePayments(
                                                                        account,
                                                                    )
                                                                }
                                                            >
                                                                View payments
                                                            </Button>
                                                            <Button
                                                                size='xs'
                                                                variant='subtle'
                                                                rightSection={
                                                                    <MdOpenInNew
                                                                        size={
                                                                            14
                                                                        }
                                                                    />
                                                                }
                                                                onClick={() =>
                                                                    viewPppoeSessions(
                                                                        account,
                                                                    )
                                                                }
                                                            >
                                                                View sessions
                                                            </Button>
                                                        </Group>
                                                        <Text
                                                            size='xs'
                                                            c='dimmed'
                                                        >
                                                            Rotating the
                                                            password,
                                                            reassigning the
                                                            network, suspending
                                                            or closing the
                                                            account all
                                                            disconnect its live
                                                            PPP sessions.
                                                        </Text>
                                                    </Stack>
                                                </Stack>
                                            </Card>
                                        );
                                    })}
                                </Stack>
                            )}
                        </Tabs.Panel>
                    </Tabs>
                </Stack>
            )}

            {/* --- Modals ------------------------------------------------------ */}

            <Modal
                opened={activationModal}
                onClose={() => setActivationModal(false)}
                title='Activate package for customer'
                centered
                size='lg'
            >
                {activationLoadingOptions ? (
                    <Center py='xl'>
                        <ResourceLoader label='Loading package activation options' />
                    </Center>
                ) : (
                    <Stack gap='md'>
                        <Text size='sm' c='dimmed'>
                            The activation and its payment trail are recorded
                            immediately. Free grants are marked separately and
                            remain visible in payment and activation history.
                        </Text>
                        <Select
                            label='Package'
                            placeholder='Select any package'
                            data={activationPackages.map((pkg) => ({
                                value: pkg.id,
                                label: `${formatPackageTitle(pkg.title, pkg.category)} · ${pkg.type}${pkg.archivedAt ? ' · archived' : ''}`,
                            }))}
                            value={activationPackageId}
                            onChange={selectActivationPackage}
                            searchable
                            filter={fuseOptionsFilter}
                            nothingFoundMessage='No packages found'
                            required
                        />
                        <Select
                            label='NAS device'
                            description='Only networks explicitly linked to the selected package are available.'
                            placeholder='Select the activation network'
                            data={activationNasOptions}
                            value={activationNasId}
                            onChange={(value) => {
                                setActivationNasId(value);
                                setActivationPppoeAccountId(null);
                            }}
                            searchable
                            filter={fuseOptionsFilter}
                            disabled={!selectedActivationPackage}
                            nothingFoundMessage='This package has no linked NAS devices'
                            required
                        />
                        {selectedActivationPackage?.type === 'pppoe' ? (
                            <Select
                                label='PPPoE account'
                                description='The package is applied to this customer line.'
                                placeholder='Select an active PPPoE account'
                                data={activationPppoeOptions}
                                value={activationPppoeAccountId}
                                onChange={setActivationPppoeAccountId}
                                disabled={!activationNasId}
                                nothingFoundMessage='No active PPPoE account exists on this network'
                                required
                            />
                        ) : null}
                        <Select
                            label='Payment method'
                            data={[
                                { value: 'cash', label: 'Cash' },
                                { value: 'mpesa', label: 'M-Pesa' },
                                { value: 'cheque', label: 'Cheque' },
                                { value: 'free', label: 'Free grant' },
                            ]}
                            value={activationPaymentMethod}
                            onChange={(value) =>
                                value &&
                                setActivationPaymentMethod(
                                    value as AdminActivationPaymentMethod,
                                )
                            }
                            allowDeselect={false}
                            required
                        />
                        {activationPaymentMethod === 'free' ? (
                            <Card withBorder padding='sm' radius='md'>
                                <Text size='sm' fw={600} c='orange'>
                                    Free package grant
                                </Text>
                                <Text size='xs' c='dimmed'>
                                    Amount is recorded as zero with the issuing
                                    administrator and an automatic grant reference.
                                </Text>
                            </Card>
                        ) : (
                            <>
                                <NumberInput
                                    label='Amount received'
                                    min={0}
                                    decimalScale={2}
                                    fixedDecimalScale
                                    value={activationAmount}
                                    onChange={setActivationAmount}
                                    required
                                />
                                <TextInput
                                    label='Payment reference'
                                    description='Receipt, M-Pesa transaction code, or cheque number.'
                                    value={activationReference}
                                    onChange={(event) =>
                                        setActivationReference(
                                            event.currentTarget.value,
                                        )
                                    }
                                    maxLength={120}
                                    required
                                />
                            </>
                        )}
                        <Textarea
                            label='Audit note (optional)'
                            placeholder='Reason, collector, cheque bank, or other context'
                            value={activationNote}
                            onChange={(event) =>
                                setActivationNote(event.currentTarget.value)
                            }
                            maxLength={1000}
                            rows={2}
                        />
                        <Checkbox
                            label='Use customer-specific activation limits'
                            description='Override the package expiry and usable online-time balance for this customer only.'
                            checked={activationCustom}
                            onChange={(event) =>
                                setActivationCustom(event.currentTarget.checked)
                            }
                        />
                        {activationCustom ? (
                            <>
                                <DateTimePicker
                                    label='Custom expiry'
                                    value={activationExpiry}
                                    valueFormat='DD MMM YYYY HH:mm'
                                    onChange={(value) =>
                                        setActivationExpiry(
                                            value ? new Date(value) : null,
                                        )
                                    }
                                    required
                                />
                                <NumberInput
                                    label='Usable time balance'
                                    min={0}
                                    allowDecimal={false}
                                    value={activationTime}
                                    onChange={setActivationTime}
                                    required
                                />
                                <Select
                                    label='Balance unit'
                                    data={[
                                        { value: '60', label: 'Minutes' },
                                        { value: '3600', label: 'Hours' },
                                        { value: '86400', label: 'Days' },
                                        { value: '604800', label: 'Weeks' },
                                    ]}
                                    value={activationTimeUnit}
                                    onChange={(value) =>
                                        value && setActivationTimeUnit(value)
                                    }
                                    allowDeselect={false}
                                />
                            </>
                        ) : null}
                        <Group justify='flex-end'>
                            <Button
                                variant='default'
                                onClick={() => setActivationModal(false)}
                            >
                                Cancel
                            </Button>
                            <Button
                                loading={busy}
                                disabled={
                                    !activationPackageId ||
                                    !activationNasId ||
                                    (selectedActivationPackage?.type ===
                                        'pppoe' &&
                                        !activationPppoeAccountId) ||
                                    (activationPaymentMethod !== 'free' &&
                                        (!activationReference.trim() ||
                                            typeof activationAmount !==
                                                'number')) ||
                                    (activationCustom &&
                                        (!activationExpiry ||
                                            typeof activationTime !== 'number'))
                                }
                                onClick={() => void submitAdminActivation()}
                            >
                                {activationPaymentMethod === 'free'
                                    ? 'Grant free package'
                                    : 'Record payment and activate'}
                            </Button>
                        </Group>
                    </Stack>
                )}
            </Modal>

            <Modal
                opened={flagModal}
                onClose={() => setFlagModal(false)}
                title='Flag user'
                centered
            >
                <Stack>
                    <TextInput
                        label='Reason'
                        placeholder='e.g. payment dispute, abuse, suspicious activity'
                        value={flagReason}
                        onChange={(e) => setFlagReason(e.currentTarget.value)}
                        required
                    />
                    <Textarea
                        label='Note (optional)'
                        placeholder='Extra context for other admins'
                        value={flagNote}
                        onChange={(e) => setFlagNote(e.currentTarget.value)}
                        rows={3}
                    />
                    <Button
                        onClick={() => void submitFlag()}
                        disabled={!flagReason.trim()}
                        loading={busy}
                    >
                        Add flag
                    </Button>
                </Stack>
            </Modal>

            <Modal
                opened={banModal}
                onClose={() => setBanModal(false)}
                title='Ban user'
                centered
            >
                <Stack>
                    <Text size='sm' c='dimmed'>
                        Banned users cannot log in to the portals until
                        unbanned.
                    </Text>
                    <Textarea
                        label='Reason (optional)'
                        value={banReason}
                        onChange={(e) => setBanReason(e.currentTarget.value)}
                        rows={2}
                    />
                    <Button
                        color='red'
                        onClick={() => void submitBan()}
                        loading={busy}
                    >
                        Ban user
                    </Button>
                </Stack>
            </Modal>

            <Modal
                opened={expiryEdit !== null}
                onClose={() => setExpiryEdit(null)}
                title='Edit activation limits'
                centered
            >
                <Stack>
                    <Text size='sm' c='dimmed'>
                        Current expiry:{' '}
                        {expiryEdit ? formatDateTime(expiryEdit.current) : ''}
                    </Text>
                    <DateTimePicker
                        label='New expiry'
                        value={expiryValue}
                        onChange={(v) => setExpiryValue(v ? new Date(v) : null)}
                        valueFormat='DD MMM YYYY HH:mm'
                        clearable
                    />
                    <Input.Wrapper
                        label='Time remaining'
                        descriptionProps={{ pb: 'xs' }}
                        description={
                            expiryEdit
                                ? `Currently ${formatSeconds(expiryEdit.currentRemainingSeconds)}`
                                : undefined
                        }
                    >
                        <Group gap='xs' wrap='nowrap'>
                            <NumberInput
                                aria-label='Time remaining'
                                min={0}
                                allowDecimal={false}
                                value={remainingTime}
                                onChange={updateRemainingTime}
                                style={{ flex: 1, minWidth: 0 }}
                            />
                            <Select
                                aria-label='Time remaining unit'
                                data={REMAINING_TIME_UNITS.map(
                                    ({ value, label }) => ({ value, label }),
                                )}
                                value={remainingTimeUnit}
                                onChange={updateRemainingTimeUnit}
                                allowDeselect={false}
                                w={165}
                                style={{ flexShrink: 0 }}
                            />
                        </Group>
                    </Input.Wrapper>
                    <Divider
                        label={<Title order={5}>Bandwidth</Title>}
                        labelPosition='left'
                    />
                    <Text size='sm' c='dimmed'>
                        Sets the normal speeds for this activation, including
                        future connections. Package FUP rules still apply.
                        Session-specific bandwidth overrides take priority.
                    </Text>
                    {!bandwidthAvailable ? (
                        <Text size='sm' c='orange'>
                            Bandwidth settings are unavailable in this API
                            response. Update the API, apply database migrations,
                            then reopen this modal. Expiry and time can still be
                            saved without changing bandwidth.
                        </Text>
                    ) : null}
                    <BandwidthInput
                        label='Download bandwidth'
                        value={downloadBandwidth}
                        unit={downloadBandwidthUnit}
                        disabled={busy || !bandwidthAvailable}
                        onChange={setDownloadBandwidth}
                        onUnitChange={(next) => {
                            if (typeof downloadBandwidth === 'number') {
                                setDownloadBandwidth(
                                    downloadBandwidth * downloadMultiplier /
                                    BANDWIDTH_UNITS.find((unit) => unit.value === next)!.multiplier,
                                );
                            }
                            setDownloadBandwidthUnit(next);
                        }}
                    />
                    <BandwidthInput
                        label='Upload bandwidth'
                        value={uploadBandwidth}
                        unit={uploadBandwidthUnit}
                        disabled={busy || !bandwidthAvailable}
                        onChange={setUploadBandwidth}
                        onUnitChange={(next) => {
                            if (typeof uploadBandwidth === 'number') {
                                setUploadBandwidth(
                                    uploadBandwidth * uploadMultiplier /
                                    BANDWIDTH_UNITS.find((unit) => unit.value === next)!.multiplier,
                                );
                            }
                            setUploadBandwidthUnit(next);
                        }}
                    />
                    {bandwidthAvailable && (downloadRate === null || uploadRate === null) ? (
                        <Text size='xs' c='dimmed'>
                            Enter both rates between 0 and 2,147,483,647 Kbps.
                            Positive rates must be at least 1 Kbps.
                        </Text>
                    ) : null}
                    <Button
                        onClick={() => void submitExpiry()}
                        disabled={
                            !expiryValue ||
                            (bandwidthAvailable && (downloadRate === null || uploadRate === null)) ||
                            typeof remainingTime !== 'number' ||
                            !Number.isFinite(remainingTime) ||
                            remainingTime < 0
                        }
                        loading={busy}
                    >
                        Save limits
                    </Button>
                </Stack>
            </Modal>

            <Modal
                opened={confirmDeactivate !== null}
                onClose={() => setConfirmDeactivate(null)}
                title='Deactivate client package'
                centered
            >
                <Stack>
                    <Text size='sm'>
                        Deactivate{' '}
                        <Text span fw={600}>
                            {confirmDeactivate?.packageTitle}
                        </Text>
                        ? This removes the RADIUS provisioning and terminates
                        every live session of this activation. Expiry and
                        remaining time are preserved, but the package is hidden
                        from the customer until it is reactivated.
                    </Text>
                    <Group justify='flex-end'>
                        <Button
                            variant='default'
                            onClick={() => setConfirmDeactivate(null)}
                        >
                            Cancel
                        </Button>
                        <Button
                            color='red'
                            loading={busy}
                            leftSection={<MdRefresh size={14} />}
                            onClick={() =>
                                confirmDeactivate &&
                                void doDeactivate(
                                    confirmDeactivate.activationId,
                                )
                            }
                        >
                            Deactivate package
                        </Button>
                    </Group>
                </Stack>
            </Modal>

            <Modal
                opened={tagModal}
                onClose={() => setTagModal(false)}
                title='Customer labels and audience tags'
                centered
            >
                <Stack>
                    <Text size='sm' c='dimmed'>
                        Private labels only visible to you. The customer's
                        phone-number identity is unchanged; both fields are
                        optional and can be updated later.
                    </Text>
                    <TextInput
                        label='Name'
                        placeholder='e.g. Jane Mwangi'
                        value={tagName}
                        onChange={(e) => setTagName(e.currentTarget.value)}
                        maxLength={80}
                    />
                    <TextInput
                        label='Location'
                        placeholder='e.g. Riverside Apartments, House 4B'
                        value={tagLocation}
                        onChange={(e) => setTagLocation(e.currentTarget.value)}
                        maxLength={120}
                    />
                    <Button onClick={() => void submitTag()} loading={busy}>
                        Save name / location
                    </Button>
                    <Divider />
                    {tagModal && userId ? <CustomerAudienceTags key={userId} userId={userId} /> : null}
                </Stack>
            </Modal>

            <Modal
                opened={selectedPppoeAccountId !== null}
                onClose={() => setSelectedPppoeAccountId(null)}
                title='Change PPPoE password'
                centered
            >
                <Stack>
                    <TextInput
                        label='New password (optional)'
                        description='Leave empty to generate a random one. Min 6 characters.'
                        value={pppoeNewPassword}
                        onChange={(e) =>
                            setPppoeNewPassword(e.currentTarget.value)
                        }
                    />
                    <Button
                        onClick={() => void submitPppoePassword()}
                        disabled={
                            pppoeNewPassword.length > 0 &&
                            pppoeNewPassword.length < 6
                        }
                        loading={busy}
                    >
                        Save password
                    </Button>
                </Stack>
            </Modal>

            <Modal
                opened={pppoeNasModal !== null}
                onClose={() => setPppoeNasModal(null)}
                title='Reassign PPPoE network'
                centered
            >
                <Stack>
                    <Text size='sm' c='dimmed'>
                        The account keeps its username, password and package
                        history, but dials through the new router. Live PPP
                        sessions are cut so the customer reconnects on the new
                        network.
                    </Text>
                    <Select
                        label='NAS device'
                        placeholder={
                            nasDevices === null
                                ? 'Loading devices…'
                                : 'Pick a network'
                        }
                        data={(nasDevices ?? []).map((device) => ({
                            value: device.id,
                            label: device.location
                                ? `${device.name} — ${device.location}`
                                : device.name,
                        }))}
                        value={pppoeTargetNasId}
                        onChange={setPppoeTargetNasId}
                        searchable
                        filter={fuseOptionsFilter}
                    />
                    <Group justify='flex-end'>
                        <Button
                            variant='default'
                            onClick={() => setPppoeNasModal(null)}
                        >
                            Cancel
                        </Button>
                        <Button
                            loading={busy}
                            disabled={
                                !pppoeTargetNasId ||
                                pppoeTargetNasId === pppoeNasModal?.nasDeviceId
                            }
                            onClick={() => void submitNasMigration()}
                        >
                            Move account
                        </Button>
                    </Group>
                </Stack>
            </Modal>

            <Modal
                opened={pppoeStatusModal !== null}
                onClose={() => setPppoeStatusModal(null)}
                title={
                    pppoeStatusModal?.status === 'active'
                        ? 'Reactivate PPPoE account'
                        : pppoeStatusModal?.status === 'suspended'
                          ? 'Suspend PPPoE account'
                          : 'Close PPPoE account'
                }
                centered
            >
                <Stack>
                    <Text size='sm'>
                        {pppoeStatusModal?.status === 'active'
                            ? 'The account can dial in and buy packages again. Nothing is reconnected automatically — the customer re-dials with the same credentials.'
                            : pppoeStatusModal?.status === 'suspended'
                              ? 'The account is rejected at RADIUS and hidden from portal purchases until you reactivate it. Live PPP sessions are disconnected now. Use this for temporary blocks (e.g. payment disputes).'
                              : 'The account is rejected at RADIUS and hidden from portal purchases. Closing is meant to be permanent — prefer suspend for temporary blocks. Live PPP sessions are disconnected now.'}
                    </Text>
                    <Group justify='flex-end'>
                        <Button
                            variant='default'
                            onClick={() => setPppoeStatusModal(null)}
                        >
                            Cancel
                        </Button>
                        <Button
                            loading={busy}
                            color={
                                pppoeStatusModal?.status === 'active'
                                    ? 'green'
                                    : pppoeStatusModal?.status === 'suspended'
                                      ? 'orange'
                                      : 'red'
                            }
                            onClick={() => void submitPppoeStatus()}
                        >
                            {pppoeStatusModal?.status === 'active'
                                ? 'Reactivate'
                                : pppoeStatusModal?.status === 'suspended'
                                  ? 'Suspend'
                                  : 'Close'}
                        </Button>
                    </Group>
                </Stack>
            </Modal>

            <Modal
                opened={pppoeDisconnectModal !== null}
                onClose={() => setPppoeDisconnectModal(null)}
                title='Disconnect PPPoE sessions'
                centered
            >
                <Stack>
                    <Text size='sm'>
                        Sends a RADIUS Disconnect-Request for every live session
                        of {pppoeDisconnectModal?.username}. The account and its
                        packages are untouched; the customer can re-dial
                        immediately.
                    </Text>
                    <Group justify='flex-end'>
                        <Button
                            variant='default'
                            onClick={() => setPppoeDisconnectModal(null)}
                        >
                            Cancel
                        </Button>
                        <Button
                            color='red'
                            loading={busy}
                            onClick={() => void submitPppoeDisconnect()}
                        >
                            Disconnect
                        </Button>
                    </Group>
                </Stack>
            </Modal>

            <Modal
                opened={pppoeLabelModal !== null}
                onClose={() => setPppoeLabelModal(null)}
                title='Edit PPPoE account label'
                centered
            >
                <Stack>
                    <Text size='sm' c='dimmed'>
                        Private name for this line, only visible to you. Leave
                        empty to clear it.
                    </Text>
                    <TextInput
                        label='Label'
                        placeholder='e.g. Home line, Shop router'
                        value={pppoeLabelValue}
                        onChange={(e) =>
                            setPppoeLabelValue(e.currentTarget.value)
                        }
                        maxLength={80}
                    />
                    <Button
                        onClick={() => void submitPppoeLabel()}
                        loading={busy}
                    >
                        Save label
                    </Button>
                </Stack>
            </Modal>
        </Drawer>
    );
}

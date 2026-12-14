import {
    type AdminSettings,
    type AdminSettingsInput,
    type ApiEnvelope,
    type GenerateSetupScriptInput,
    type NasDeviceOs,
    type NasDeviceStatus,
    type PageSize,
    type PackageAudienceConditions,
    type PackageEligibility,
} from '@shared/index';
import { ApiErrorType } from '@shared/consts/errors';

import { getErrorDiagnostic } from '@/lib/clientError';
import { adminLogger } from '@/lib/logging';

export type {
    AdminSettings,
    GenerateSetupScriptInput,
    NasDeviceOs,
    NasDeviceStatus,
} from '@shared/index';

const BASE = import.meta.env.VITE_API_URL + '/api';
const apiLogger = adminLogger.getChild('api');
const apiErrorTypes = new Set<string>(Object.values(ApiErrorType));

function isApiEnvelope<T>(value: unknown): value is ApiEnvelope<T> {
    if (typeof value !== 'object' || value === null || !('success' in value)) {
        return false;
    }
    const envelope = value as Record<string, unknown>;
    if (envelope.success === true) return true;
    return (
        envelope.success === false &&
        typeof envelope.message === 'string' &&
        envelope.message.trim().length > 0 &&
        typeof envelope.type === 'string' &&
        apiErrorTypes.has(envelope.type)
    );
}

function safePath(path: string): string {
    return path.split(/[?#]/, 1)[0] || '/';
}

function invalidResponse<T>(): ApiEnvelope<T> {
    return {
        success: false,
        message: 'The server returned an invalid response. Try again.',
        type: ApiErrorType.NETWORK_ERROR,
    };
}

export async function request<T>(
    path: string,
    body?: unknown,
    opts?: RequestInit,
): Promise<ApiEnvelope<T>> {
    const method = (opts?.method ?? 'GET').toUpperCase();
    const logContext = { method, path: safePath(path) };
    let res: Response;
    try {
        res = await fetch(`${BASE}${path}`, {
            method: 'GET',
            credentials: 'include',
            headers: { 'Content-Type': 'application/json' },
            ...(body !== undefined && opts?.method !== 'GET'
                ? { body: JSON.stringify(body) }
                : {}),
            ...opts,
        });
    } catch (error) {
        apiLogger.error('API transport failure', {
            ...logContext,
            ...getErrorDiagnostic(error),
        });
        return {
            success: false,
            message:
                'Could not reach the server. Check your connection and try again.',
            type: ApiErrorType.NETWORK_ERROR,
        };
    }

    const responseContext = {
        ...logContext,
        status: res.status,
        requestId: res.headers.get('x-request-id') ?? undefined,
    };
    let value: unknown;
    try {
        value = await res.json();
    } catch (error) {
        apiLogger.error('API response was not valid JSON', {
            ...responseContext,
            ...getErrorDiagnostic(error),
        });
        return invalidResponse<T>();
    }

    if (!isApiEnvelope<T>(value)) {
        apiLogger.error('API response had an invalid envelope', responseContext);
        return invalidResponse<T>();
    }

    if (!res.ok && value.success) {
        apiLogger.error(
            'API returned a successful envelope with a failing HTTP status',
            responseContext,
        );
        return invalidResponse<T>();
    }

    if (!value.success) {
        if (res.status >= 500) {
            apiLogger.error('API request failed on the server', {
                ...responseContext,
                errorType: value.type,
            });
        }
        return {
            success: false,
            message: value.message,
            type: value.type,
            data: value.data,
        };
    }
    return value;
}

export function register(body: {
    phoneNumber: string;
    pin: string;
    verifyPin: string;
}) {
    return request('/hotspot/register', body, { method: 'POST' });
}

export function login(body: { phoneNumber: string; pin: string }) {
    return request('/hotspot/login', body, { method: 'POST' });
}

export type PackageType = 'hotspot' | 'pppoe';
export type FairUsageWindowUnit = 'session' | 'days' | 'weeks' | 'months';
export type PaginationQuery = { page?: number; perPage?: PageSize };
export type SortDirection = 'asc' | 'desc';

function paginationSearchParams(query: PaginationQuery): URLSearchParams {
    const params = new URLSearchParams();
    if (query.page) params.set('page', String(query.page));
    if (query.perPage) params.set('perPage', String(query.perPage));
    return params;
}

// Raw package row as returned by the admin endpoints.
export type PackageRow = {
    id: string;
    title: string;
    type: PackageType;
    category: string;
    categorySortOrder: number | null;
    sortOrder: number | null;
    sessionLength: number;
    price: string;
    maxDevices: number;
    noExpiry: boolean;
    description: string | null;
    note: string | null;
    uploadRate: number;
    downloadRate: number;
    downloadQuota: number;
    uploadQuota: number;
    fairUsageLimit: number;
    fairUsageWindowValue: number;
    fairUsageWindowUnit: FairUsageWindowUnit;
    fairUsageUploadRate: number;
    fairUsageDownloadRate: number;
    burstUploadRate: number;
    burstDownloadRate: number;
    burstUploadThreshold: number;
    burstDownloadThreshold: number;
    burstTime: number;
    // NAS devices the package is available on; empty means hidden.
    nasDeviceIds: string[];
    audienceId: string | null;
    eligibility: PackageEligibility | null;
    isActive: boolean;
    archivedAt: string | null;
    createdAt: string;
};

export type CreatePackageInput = {
    title: string;
    type: PackageType;
    category: string;
    sessionLength: number;
    price: number;
    maxDevices: number;
    noExpiry: boolean;
    description?: string;
    note?: string;
    uploadRate: number;
    downloadRate: number;
    downloadQuota: number;
    uploadQuota: number;
    fairUsageLimit: number;
    fairUsageWindowValue: number;
    fairUsageWindowUnit: FairUsageWindowUnit;
    fairUsageUploadRate: number;
    fairUsageDownloadRate: number;
    burstUploadRate: number;
    burstDownloadRate: number;
    burstUploadThreshold: number;
    burstDownloadThreshold: number;
    burstTime: number;
    // NAS devices the package is available on; at least one is required.
    nasDeviceIds: string[];
    audienceId?: string | null;
    eligibility?: PackageEligibility | null;
};

export type PackageAudienceRow = {
    id: string;
    ownerId: string;
    name: string;
    description: string | null;
    conditions: PackageAudienceConditions;
    createdAt: string;
    updatedAt: string;
};

export type PackageAudienceInput = {
    name: string;
    description?: string;
    conditions: PackageAudienceConditions;
};

export type AdminPackageList = {
    total: number;
    page: number;
    perPage: PageSize;
    packages: PackageRow[];
};

export type ListAdminPackagesQuery = PaginationQuery & {
    type?: PackageType;
    categories?: string[];
    q?: string;
    archived?: 'current' | 'archived' | 'all';
    sortBy?: PackageSortKey;
    sortDirection?: SortDirection;
};

export type PackageSortKey =
    | 'title'
    | 'category'
    | 'price'
    | 'sessionLength'
    | 'maxDevices'
    | 'isActive';

export function getAdminPackages(query: ListAdminPackagesQuery = {}) {
    const params = new URLSearchParams();
    if (query.type) params.set('type', query.type);
    for (const category of query.categories ?? []) {
        params.append('category', category);
    }
    if (query.q) params.set('q', query.q);
    if (query.archived) params.set('archived', query.archived);
    if (query.sortBy) params.set('sortBy', query.sortBy);
    if (query.sortDirection) params.set('sortDirection', query.sortDirection);
    if (query.page) params.set('page', String(query.page));
    if (query.perPage) params.set('perPage', String(query.perPage));
    const qs = params.toString();
    return request<AdminPackageList>(`/admin/packages${qs ? `?${qs}` : ''}`);
}

export async function getAllAdminPackages(
    query: Omit<ListAdminPackagesQuery, keyof PaginationQuery> = {},
) {
    const packages: PackageRow[] = [];
    let page = 1;
    while (true) {
        const response = await getAdminPackages({ ...query, page, perPage: 100 });
        if (!response.success || !response.data) {
            return {
                success: false,
                message: response.success
                    ? 'The server returned an invalid response. Try again.'
                    : response.message,
                type: response.success
                    ? ApiErrorType.NETWORK_ERROR
                    : response.type,
            } satisfies ApiEnvelope<PackageRow[]>;
        }
        packages.push(...response.data.packages);
        if (packages.length >= response.data.total) break;
        page += 1;
    }
    return { success: true, data: packages } satisfies ApiEnvelope<PackageRow[]>;
}

export function getAdminPackage(id: string) {
    return request<PackageRow>(`/admin/packages/${id}`);
}

export function getPackageAudiences() {
    return request<{ audiences: PackageAudienceRow[] }>('/admin/package-audiences');
}

export function createPackageAudience(body: PackageAudienceInput) {
    return request<{ audience: PackageAudienceRow }>('/admin/package-audiences', body, {
        method: 'POST',
    });
}

export function updatePackageAudience(id: string, body: PackageAudienceInput) {
    return request<{ audience: PackageAudienceRow }>(`/admin/package-audiences/${id}`, body, {
        method: 'PUT',
    });
}

export function deletePackageAudience(id: string) {
    return request<{ ok: true }>(`/admin/package-audiences/${id}`, undefined, {
        method: 'DELETE',
    });
}

export function previewPackageEligibility(id: string, userId: string) {
    return request<{ eligible: boolean; reasons: string[] }>(
        `/admin/packages/${id}/eligibility`,
        { userId },
        { method: 'POST' },
    );
}

export type PackagePaymentStatus = 'pending' | 'paid' | 'failed';

export type PackageAnalytics = {
    payments: {
        total: number;
        pending: number;
        paid: number;
        failed: number;
        revenue: number;
    };
    buyers: {
        unique: number;
        repeat: number;
    };
    activations: {
        total: number;
        active: number;
    };
    recentPayments: {
        total: number;
        page: number;
        perPage: PageSize;
        payments: Array<{
            id: string;
            phoneNumber: string;
            amount: string;
            status: PackagePaymentStatus;
            createdAt: string;
        }>;
    };
};

export function getPackageAnalytics(id: string, query: PaginationQuery = {}) {
    const params = paginationSearchParams(query);
    const qs = params.toString();
    return request<PackageAnalytics>(
        `/admin/packages/${id}/analytics${qs ? `?${qs}` : ''}`,
    );
}

export function createPackage(body: CreatePackageInput) {
    return request<PackageRow>('/admin/packages', body, { method: 'POST' });
}

export function updateAdminPackage(id: string, body: CreatePackageInput) {
    return request<PackageRow>(`/admin/packages/${id}`, body, {
        method: 'PUT',
    });
}

export function archiveAdminPackage(id: string) {
    return request<{ message?: string }>(`/admin/packages/${id}`, undefined, {
        method: 'DELETE',
    });
}

export function restoreAdminPackage(id: string) {
    return request<{ message?: string }>(
        `/admin/packages/${id}/restore`,
        undefined,
        { method: 'POST' },
    );
}

export type PackageLayoutCategory = {
    name: string;
    packageIds: string[];
};

export function savePackageLayout(body: {
    type: PackageType;
    categories: PackageLayoutCategory[];
}) {
    return request<{ saved: true }>('/admin/packages/layout', body, {
        method: 'PUT',
    });
}

// Raw NAS device row as returned by the admin endpoints.
export type NasDeviceRow = {
    id: string;
    name: string;
    ipAddress: string;
    macAddress: string | null;
    model: string | null;
    serialNumber: string | null;
    firmwareVersion: string | null;
    location: string | null;
    ownerId: string;
    status: NasDeviceStatus;
    metadata: Record<string, unknown> | null;
    online: boolean;
    lastSeen: string | null;
    // WireGuard tunnel details from the device's setup script (null when no
    // setup script has been generated).
    wgClientIp: string | null;
    wgPublicKey: string | null;
    createdAt: string;
    updatedAt: string;
};

export type CreateNasDeviceInput = {
    name: string;
    os: NasDeviceOs;
    ipAddress: string;
    macAddress: string;
    model: string;
    serialNumber: string;
    firmwareVersion: string;
    location: string;
    status: NasDeviceStatus;
};

export type AdminNasDeviceList = {
    total: number;
    onlineTotal: number;
    page: number;
    perPage: PageSize;
    nasDevices: NasDeviceRow[];
};

export type ListNasDevicesQuery = PaginationQuery & {
    q?: string;
    status?: NasDeviceStatus;
    online?: boolean;
    sortBy?: NasDeviceSortKey;
    sortDirection?: SortDirection;
};

export type NasDeviceSortKey =
    | 'name'
    | 'ipAddress'
    | 'model'
    | 'serialNumber'
    | 'firmwareVersion'
    | 'location'
    | 'online'
    | 'lastSeen'
    | 'status';

export function getNasDevices(query: ListNasDevicesQuery = {}) {
    const params = paginationSearchParams(query);
    if (query.q) params.set('q', query.q);
    if (query.status) params.set('status', query.status);
    if (query.online !== undefined) {
        params.set('online', query.online ? '1' : '0');
    }
    if (query.sortBy) params.set('sortBy', query.sortBy);
    if (query.sortDirection) params.set('sortDirection', query.sortDirection);
    const qs = params.toString();
    return request<AdminNasDeviceList>(
        `/admin/nas-devices${qs ? `?${qs}` : ''}`,
    );
}

export async function getAllNasDevices() {
    const nasDevices: NasDeviceRow[] = [];
    let page = 1;
    while (true) {
        const response = await getNasDevices({ page, perPage: 100 });
        if (!response.success || !response.data) {
            return {
                success: false,
                message: response.success
                    ? 'The server returned an invalid response. Try again.'
                    : response.message,
                type: response.success
                    ? ApiErrorType.NETWORK_ERROR
                    : response.type,
            } satisfies ApiEnvelope<NasDeviceRow[]>;
        }
        nasDevices.push(...response.data.nasDevices);
        if (nasDevices.length >= response.data.total) break;
        page += 1;
    }
    return { success: true, data: nasDevices } satisfies ApiEnvelope<
        NasDeviceRow[]
    >;
}

export function getNasDevice(id: string) {
    return request<NasDeviceRow>(`/admin/nas-devices/${id}`);
}

export function createNasDevice(body: CreateNasDeviceInput) {
    return request<NasDeviceRow>('/admin/nas-devices', body, {
        method: 'POST',
    });
}

export function updateNasDevice(id: string, body: CreateNasDeviceInput) {
    return request<NasDeviceRow>(`/admin/nas-devices/${id}`, body, {
        method: 'PUT',
    });
}

export function deleteNasDevice(id: string, confirmationName: string) {
    return request<{ accountsClosed: number; sessionsDisconnected: number }>(
        `/admin/nas-devices/${id}`,
        { warningAcknowledged: true, confirmationName },
        { method: 'DELETE' },
    );
}

export type NasDeviceAnalytics = {
    packages: {
        total: number;
        active: number;
    };
    payments: {
        total: number;
        pending: number;
        paid: number;
        failed: number;
        revenue: number;
    };
    buyers: {
        unique: number;
        repeat: number;
    };
    activations: {
        total: number;
        active: number;
    };
    sessions: {
        total: number;
        active: number;
    };
    recentPayments: {
        total: number;
        page: number;
        perPage: PageSize;
        payments: Array<{
            id: string;
            phoneNumber: string;
            amount: string;
            status: PackagePaymentStatus;
            packageTitle: string;
            packageCategory: string;
            packageArchivedAt: string | null;
            createdAt: string;
        }>;
    };
};

export function getNasDeviceAnalytics(id: string, query: PaginationQuery = {}) {
    const params = paginationSearchParams(query);
    const qs = params.toString();
    return request<NasDeviceAnalytics>(
        `/admin/nas-devices/${id}/analytics${qs ? `?${qs}` : ''}`,
    );
}

// --- Users (hotspot + PPPoE management) ------------------------------------

export type AdminCustomerOption = {
    value: string;
    label: string;
    displayName: string;
    internalName: string | null;
    location: string | null;
    phoneNumber: string;
    summary: {
        spend30Days: number;
        dataUsageBytes30Days: number | null;
        dataUsageBytes30DaysLowerBound: number;
        dataUsageBytes30DaysComplete: boolean;
        services: ('hotspot' | 'pppoe')[];
    };
};

export function getAdminCustomerOptions(
    query: { q?: string; ids?: string[] } = {},
): Promise<ApiEnvelope<AdminCustomerOption[]>> {
    if (query.ids?.length === 0) return Promise.resolve({ success: true, data: [] });
    const params = new URLSearchParams();
    if (query.q !== undefined) params.set('q', query.q);
    for (const id of query.ids ?? []) params.append('ids', id);
    const qs = params.toString();
    return request<AdminCustomerOption[]>(`/admin/customer-options${qs ? `?${qs}` : ''}`);
}

export type AdminUserRow = {
    id: string;
    // True for PPPoE accounts provisioned by phone that no customer has
    // claimed yet; they have no user record, only the pending credentials.
    pendingClaim: boolean;
    name: string;
    email: string | null;
    phoneNumber: string;
    image: string | null;
    role: string | null;
    banned: boolean;
    banReason: string | null;
    createdAt: string;
    flags: number;
    online: boolean;
    eligibilitySummary?: {
        spend30Days: number;
        dataUsageBytes30Days: number | null;
        dataUsageBytes30DaysLowerBound: number;
        dataUsageBytes30DaysComplete: boolean;
        services: ('hotspot' | 'pppoe')[];
    };
    payments: {
        total: number;
        paid: number;
        pending: number;
        failed: number;
        revenue: number;
    };
    activations: {
        total: number;
        active: number;
        hotspot: number;
        pppoe: number;
        underFup: number;
    };
    lastPaymentAt: string | null;
    // Per-admin CRM tag (friendly name + location); null when untagged.
    tag: AdminUserTag | null;
    // Present for pending-claim rows only.
    pppoe?: {
        username: string;
        label: string | null;
        status: 'active' | 'suspended' | 'closed';
        nasName: string | null;
    } | null;
};

export type AdminUserTag = {
    name: string | null;
    location: string | null;
};

export function setUserTag(
    id: string,
    body: { name?: string | null; location?: string | null },
) {
    return request<AdminUserTag>(`/admin/users/${id}/tag`, body, {
        method: 'PUT',
    });
}

export type AdminUserList = {
    total: number;
    page: number;
    perPage: PageSize;
    users: AdminUserRow[];
};

export type AdminUserFlagRow = {
    id: string;
    reason: string;
    note: string | null;
    createdAt: string;
    createdBy: string | null;
    creatorName: string | null;
};

export type AdminPppoeAccount = {
    id: string;
    label: string | null;
    status: 'active' | 'suspended' | 'closed';
    username: string;
    password: string | null;
    nasDeviceId: string | null;
    nasName: string | null;
    lastUsedAt: string | null;
};

export type AdminUserDetail = {
    id: string;
    name: string;
    email: string;
    phoneNumber: string;
    image: string | null;
    role: string | null;
    banned: boolean;
    banReason: string | null;
    createdAt: string;
    flags: AdminUserFlagRow[];
    payments: {
        total: number;
        paid: number;
        pending: number;
        failed: number;
        revenue: number;
        firstAt: string | null;
        lastAt: string | null;
    };
    activations: {
        total: number;
        active: number;
        hotspot: number;
        pppoe: number;
        underFup: number;
    };
    usage: {
        sessions: number;
        seconds: number;
        octets: number;
        lastSeen: string | null;
    };
    online: boolean;
    tag: AdminUserTag | null;
    pppoeAccounts: AdminPppoeAccount[];
    // Debug aid until SMS delivery is integrated: the customer's pending
    // forget-PIN OTP (plain-text) and when it expires.
    pinResetOtp: string | null;
    pinResetOtpExpiresAt: string | null;
};

export type ListAdminUsersQuery = {
    q?: string;
    type?: PackageType;
    flagged?: boolean;
    eligibilitySummary?: boolean;
    page?: number;
    perPage?: PageSize;
    sortBy?: AdminUserSortKey;
    sortDirection?: SortDirection;
};

export type AdminUserSortKey =
    | 'name'
    | 'revenue'
    | 'payments'
    | 'activations'
    | 'lastPaymentAt'
    | 'createdAt';

export function getAdminUsers(query: ListAdminUsersQuery = {}) {
    const params = new URLSearchParams();
    if (query.q) params.set('q', query.q);
    if (query.type) params.set('type', query.type);
    if (query.flagged) params.set('flagged', '1');
    if (query.eligibilitySummary) params.set('eligibilitySummary', '1');
    if (query.page) params.set('page', String(query.page));
    if (query.perPage) params.set('perPage', String(query.perPage));
    if (query.sortBy) params.set('sortBy', query.sortBy);
    if (query.sortDirection) params.set('sortDirection', query.sortDirection);
    const qs = params.toString();
    return request<AdminUserList>(`/admin/users${qs ? `?${qs}` : ''}`);
}

export function getAdminUser(id: string) {
    return request<AdminUserDetail>(`/admin/users/${id}`);
}

export type ThroughputObservation = {
    intervalStartedAt: string | null;
    observedAt: string;
    inputOctets: string;
    outputOctets: string;
};

export type ThroughputRange = 'hour' | 'day' | 'month';

export type ThroughputDateRange = { from: string; to: string };

export type NasThroughput = {
    bucketSeconds: number;
    points: { at: number; Upload: number | null; Download: number | null }[];
};

export function getNasThroughput(
    id: string,
    range: ThroughputRange | ThroughputDateRange,
) {
    const params = new URLSearchParams(
        typeof range === 'string' ? { range } : range,
    );
    return request<NasThroughput>(
        `/admin/nas-devices/${encodeURIComponent(id)}/throughput?${params}`,
    );
}

export function getThroughputObservations(
    kind: 'customer' | 'session',
    id: string,
    range: ThroughputRange,
) {
    const path = kind === 'customer' ? 'users' : 'radius/sessions';
    return request<ThroughputObservation[]>(
        `/admin/${path}/${encodeURIComponent(id)}/throughput?range=${range}`,
    );
}

export function deleteAdminUser(id: string) {
    return request<{ message?: string }>(`/admin/users/${id}`, undefined, {
        method: 'DELETE',
    });
}

export function addUserFlag(
    id: string,
    body: { reason: string; note?: string },
) {
    return request<AdminUserFlagRow>(`/admin/users/${id}/flags`, body, {
        method: 'POST',
    });
}

export function removeUserFlag(id: string, flagId: string) {
    return request<{ message?: string }>(
        `/admin/users/${id}/flags/${flagId}`,
        undefined,
        {
            method: 'DELETE',
        },
    );
}

export function banUser(
    id: string,
    body: { reason?: string; expiresAt?: string | null } = {},
) {
    return request<{ message?: string }>(`/admin/users/${id}/ban`, body, {
        method: 'POST',
    });
}

export function unbanUser(id: string) {
    return request<{ message?: string }>(`/admin/users/${id}/ban`, undefined, {
        method: 'DELETE',
    });
}

// --- User payments / activations / PPPoE credentials -------------------------

export type AdminPaymentRow = {
    id: string;
    userId: string;
    userName: string | null;
    phoneNumber: string;
    customerLocation: string | null;
    amount: string;
    status: PackagePaymentStatus;
    packageTitle: string | null;
    packageCategory: string | null;
    packageType: PackageType | null;
    packageArchivedAt: string | null;
    nasDeviceName: string;
    provider: string | null;
    providerTransactionId: string | null;
    providerReference: string | null;
    failureReason: string | null;
    failureSummary: string | null;
    createdAt: string;
    updatedAt: string;
};

export type AdminPaymentList = {
    total: number;
    summary: {
        paid: number;
        pending: number;
        failed: number;
        revenue: number;
    };
    page: number;
    perPage: PageSize;
    payments: AdminPaymentRow[];
};

export type AdminPaymentEvent = {
    id: string;
    provider: string;
    eventType: string;
    providerRequestId: string | null;
    providerConversationId: string | null;
    resultCode: string | null;
    message: string | null;
    amount: number | null;
    receipt: string | null;
    transactionDate: string | null;
    transactionStatus: string | null;
    createdAt: string;
};

export type AdminPaymentDetail = {
    id: string;
    userName: string | null;
    phoneNumber: string;
    amount: string;
    status: PackagePaymentStatus;
    packageTitle: string;
    packageCategory: string;
    packageType: PackageType;
    packageArchivedAt: string | null;
    nasDeviceName: string;
    provider: string | null;
    providerTransactionId: string | null;
    providerReference: string | null;
    transactionStatus: string | null;
    currency: string | null;
    description: string | null;
    createdAt: string;
    updatedAt: string;
    events: AdminPaymentEvent[];
    canQueryStatus: boolean;
};

export type UserPaymentRow = {
    id: string;
    amount: string;
    status: PackagePaymentStatus;
    phoneNumber: string;
    packageTitle: string;
    packageCategory: string;
    packageType: PackageType;
    packageArchivedAt: string | null;
    provider: string | null;
    providerTransactionId: string | null;
    providerReference: string | null;
    createdAt: string;
    updatedAt: string;
};

export type UserPaymentList = {
    total: number;
    page: number;
    perPage: PageSize;
    payments: UserPaymentRow[];
};

export function getUserPayments(id: string, query: PaginationQuery = {}) {
    const params = paginationSearchParams(query);
    const qs = params.toString();
    return request<UserPaymentList>(
        `/admin/users/${id}/payments${qs ? `?${qs}` : ''}`,
    );
}

export type AdminActivationPaymentMethod =
    | 'cash'
    | 'mpesa'
    | 'cheque'
    | 'free';

export type CreateAdminActivationInput = {
    packageId: string;
    nasDeviceId: string;
    pppoeServiceAccountId?: string;
    paymentMethod: AdminActivationPaymentMethod;
    paymentReference?: string;
    amount: number;
    note?: string;
    expireAt?: string;
    remainingSeconds?: number;
};

export function createAdminUserActivation(
    userId: string,
    body: CreateAdminActivationInput,
) {
    return request<{
        paymentId: string;
        activationId: string;
        expireAt: string | null;
        free: boolean;
    }>(`/admin/users/${userId}/activations`, body, { method: 'POST' });
}

// Mirrors the API's ActivationStatus (apps/api/src/lib/radius/client.ts).
export type AdminActivationRow = {
    bandwidth?: {
        uploadRate: number;
        downloadRate: number;
        overridden: boolean;
    };
    activationId: string;
    userId: string;
    username: string;
    packageId: string;
    packageTitle: string;
    packageCategory: string;
    packageType: PackageType;
    packageArchivedAt: string | null;
    paymentId: string;
    activatedAt: string;
    expireAt: string;
    expired: boolean;
    deactivated: boolean;
    deactivatedAt: string | null;
    noExpiry: boolean;
    maxDevices: number;
    sessionLimitSeconds: number;
    usedSeconds: number;
    remainingSeconds: number | null;
    octetsUsed: number;
    octetsLimit: number | null;
    remainingOctets: number | null;
    adminProvisioning: {
        free: boolean;
        paymentMethod: string;
        paymentReference: string | null;
    } | null;
    fairUsage: {
        limitBytes: number;
        usedBytes: number;
        remainingBytes: number;
        throttled: boolean;
        windowStart: string | null;
        windowValue: number;
        windowUnit: FairUsageWindowUnit;
        uploadRate: number;
        downloadRate: number;
    } | null;
    online: boolean;
    liveSessions: SessionInfo[];
    avgSpeedBps: number;
    lastActive: string | null;
};

export type SessionInfo = {
    radacctId: string;
    acctSessionId: string;
    username: string;
    nasIpAddress: string;
    callingStationId: string | null;
    framedIpAddress: string | null;
    startedAt: string | null;
    updatedAt: string | null;
    stoppedAt: string | null;
    live: boolean;
    seconds: number;
    inputOctets: number;
    outputOctets: number;
    totalOctets: number;
    terminateCause: string | null;
    avgSpeedBps: number;
    fupWindowStart: string | null;
    fupRateLimit: string | null;
    fupUsedBytes: number;
    fupThresholdReached: boolean;
    fupEvaluatedAt: string | null;
};

export type SessionTypeFilter = 'hotspot' | 'pppoe';

export type AdminSessionRow = SessionInfo & {
    sessionType: SessionTypeFilter;
    nasName: string | null;
    customer: {
        id: string | null;
        name: string | null;
        phoneNumber: string | null;
        location: string | null;
    };
};

export type AdminActivationList = {
    total: number;
    page: number;
    perPage: PageSize;
    activations: AdminActivationRow[];
};

export function getUserActivations(id: string, query: PaginationQuery = {}) {
    const params = paginationSearchParams(query);
    const qs = params.toString();
    return request<AdminActivationList>(
        `/admin/users/${id}/activations${qs ? `?${qs}` : ''}`,
    );
}

export function setPppoePassword(accountId: string, password?: string) {
    return request<{
        username: string;
        password: string;
        sessionsDisconnected: number;
    }>(
        `/admin/pppoe-accounts/${accountId}/password`,
        { password },
        { method: 'POST' },
    );
}

export type ProvisionedPppoeAccount = {
    accountId: string;
    phoneNumber: string;
    label: string | null;
    username: string;
    password: string;
    claimCode: string | null;
    nasDeviceId: string | null;
    nasName: string | null;
    linked: boolean;
};

export type PendingPppoeSignup = {
    id: string;
    phoneNumber: string;
    nasDeviceId: string;
    nasName: string;
    createdAt: string;
};

export function getPendingPppoeSignups() {
    return request<PendingPppoeSignup[]>('/admin/pppoe-signups');
}

export function provisionPppoeAccount(body: {
    phoneNumber: string;
    nasDeviceId: string;
    label?: string;
    name?: string;
    location?: string;
}) {
    return request<ProvisionedPppoeAccount>(
        '/admin/pppoe-accounts/provision',
        body,
        { method: 'POST' },
    );
}

export type PppoeAccountDetail = {
    id: string;
    phoneNumber: string;
    label: string | null;
    username: string;
    password: string | null;
    status: 'active' | 'suspended' | 'closed';
    awaitingClaim: boolean;
    claimCodePending: boolean;
    customer: { id: string; name: string } | null;
    nasDeviceId: string | null;
    nasName: string | null;
    lastUsedAt: string | null;
    createdAt: string;
};

export function getPppoeAccount(id: string) {
    return request<PppoeAccountDetail>(`/admin/pppoe-accounts/${id}`);
}

// Moves an account to another NAS device of this admin; live sessions are cut
// so the customer re-dials through the new router.
export function migratePppoeAccountNas(accountId: string, nasDeviceId: string) {
    return request<{ username: string; sessionsDisconnected: number }>(
        `/admin/pppoe-accounts/${accountId}/nas`,
        { nasDeviceId },
        { method: 'PUT' },
    );
}

export type PppoeAccountStatus = 'active' | 'suspended' | 'closed';

// Status toggle: suspended/closed accounts are rejected at RADIUS authorize
// and their live sessions are cut immediately; active restores normal dialing.
export function setPppoeAccountStatus(
    accountId: string,
    status: PppoeAccountStatus,
) {
    return request<{
        username: string;
        status: PppoeAccountStatus;
        sessionsDisconnected: number;
    }>(
        `/admin/pppoe-accounts/${accountId}/status`,
        { status },
        { method: 'PUT' },
    );
}

// Force-cuts live PPP sessions without changing status or credentials.
export function disconnectPppoeAccountSessions(accountId: string) {
    return request<{ username: string; sessionsDisconnected: number }>(
        `/admin/pppoe-accounts/${accountId}/disconnect`,
        undefined,
        { method: 'POST' },
    );
}

// Renames the admin's private label on the account (null clears it).
export function setPppoeAccountLabel(accountId: string, label: string | null) {
    return request<{ id: string; label: string | null }>(
        `/admin/pppoe-accounts/${accountId}/label`,
        { label },
        { method: 'PUT' },
    );
}

// --- Payment log ---------------------------------------------------------------

export type ListPaymentsQuery = {
    status?: PackagePaymentStatus;
    type?: PackageType;
    q?: string;
    pppoeAccountId?: string;
    from?: string;
    to?: string;
    page?: number;
    perPage?: PageSize;
    sortBy?: PaymentSortKey;
    sortDirection?: SortDirection;
};

export type PaymentSortKey =
    | 'createdAt'
    | 'customer'
    | 'package'
    | 'amount'
    | 'status';

export function getAdminPayments(query: ListPaymentsQuery = {}) {
    const params = new URLSearchParams();
    if (query.status) params.set('status', query.status);
    if (query.type) params.set('type', query.type);
    if (query.q) params.set('q', query.q);
    if (query.pppoeAccountId) {
        params.set('pppoeAccountId', query.pppoeAccountId);
    }
    if (query.from) params.set('from', query.from);
    if (query.to) params.set('to', query.to);
    if (query.page) params.set('page', String(query.page));
    if (query.perPage) params.set('perPage', String(query.perPage));
    if (query.sortBy) params.set('sortBy', query.sortBy);
    if (query.sortDirection) params.set('sortDirection', query.sortDirection);
    const qs = params.toString();
    return request<AdminPaymentList>(`/admin/payments${qs ? `?${qs}` : ''}`);
}

export function getAdminPayment(id: string) {
    return request<AdminPaymentDetail>(`/admin/payments/${id}`);
}

export function reconcileAdminPayment(id: string) {
    return request<AdminPaymentDetail>(`/admin/payments/${id}/reconcile`, undefined, {
        method: 'POST',
    });
}

// --- Reports ---------------------------------------------------------------------

export type AdminReports = {
    totals: {
        payments: number;
        revenue: number;
        buyers: number;
        newUsers: number;
        newActivations: number;
        newActivationsByType: { pppoe: number; hotspot: number };
    };
    daily: Array<{
        day: string;
        paid: number;
        pending: number;
        failed: number;
        revenue: number;
    }>;
    revenueTimeline: {
        unit: 'minute' | 'hour' | 'day' | 'week';
        items: Array<{ start: string; hotspot: number; pppoe: number }>;
    };
    packageRevenue: Array<{
        packageId: string;
        title: string;
        type: PackageType;
        category: string;
        archivedAt: string | null;
        paid: number;
        revenue: number;
    }>;
    topPackages: PaginatedItems<{
        packageId: string;
        title: string;
        category: string;
        type: PackageType;
        archivedAt: string | null;
        paid: number;
        revenue: number;
    }>;
    topUsers: PaginatedItems<{
        userId: string;
        userName: string;
        phoneNumber: string;
        location: string | null;
        paid: number;
        revenue: number;
    }>;
    heavyUsers: PaginatedItems<{
        username: string;
        userId: string;
        userName: string;
        phoneNumber: string;
        location: string | null;
        sessions: number;
        seconds: number;
        octets: number;
    }>;
};

export type PaginatedItems<T> = {
    total: number;
    page: number;
    perPage: PageSize;
    items: T[];
};

export type AdminReportsQuery = {
    topPackagesPage?: number;
    topPackagesPerPage?: PageSize;
    topUsersPage?: number;
    topUsersPerPage?: PageSize;
    heavyUsersPage?: number;
    heavyUsersPerPage?: PageSize;
};

export function getAdminReports(
    from: string,
    to: string,
    query: AdminReportsQuery = {},
) {
    const params = new URLSearchParams({ from, to });
    for (const [key, value] of Object.entries(query)) {
        if (value !== undefined) params.set(key, String(value));
    }
    return request<AdminReports>(`/admin/reports?${params.toString()}`);
}

// --- Activation & session management -------------------------------------------

export function activateActivation(id: string) {
    return request<{
        ok: boolean;
        message: string;
        expireAt: string | null;
    }>(`/admin/activations/${id}/activate`, undefined, { method: 'POST' });
}

export function deactivateActivation(id: string) {
    return request<{
        ok: boolean;
        message: string;
        sessionsFound: number;
        sessionsDisconnected: number;
    }>(`/admin/radius/activations/${id}/deactivate`, undefined, {
        method: 'POST',
    });
}

export function updateActivation(
    id: string,
    body: {
        expireAt: string;
        remainingSeconds: number;
        uploadRate?: number;
        downloadRate?: number;
    },
) {
    return request<{ ok: boolean; message: string }>(
        `/admin/activations/${id}`,
        body,
        { method: 'PUT' },
    );
}

export type AdminSessionList = {
    total: number;
    page: number;
    perPage: PageSize;
    sessions: AdminSessionRow[];
};

export type ListRadiusSessionsQuery = PaginationQuery & {
    q?: string;
    live?: boolean;
    sessionType?: SessionTypeFilter;
    from?: string;
    to?: string;
    sortBy?: SessionSortKey;
    sortDirection?: SortDirection;
};

export type SessionSortKey =
    | 'username'
    | 'nasIpAddress'
    | 'live'
    | 'startedAt'
    | 'stoppedAt'
    | 'seconds'
    | 'totalOctets'
    | 'avgSpeedBps';

export function getRadiusSessions(query: ListRadiusSessionsQuery = {}) {
    const params = paginationSearchParams(query);
    if (query.q) params.set('q', query.q);
    if (query.live !== undefined) params.set('live', query.live ? '1' : '0');
    if (query.sessionType) params.set('type', query.sessionType);
    if (query.from) params.set('from', query.from);
    if (query.to) params.set('to', query.to);
    if (query.sortBy) params.set('sortBy', query.sortBy);
    if (query.sortDirection) params.set('sortDirection', query.sortDirection);
    const qs = params.toString();
    return request<AdminSessionList>(
        `/admin/radius/sessions${qs ? `?${qs}` : ''}`,
    );
}

export type AdminSessionDetail = {
    adjustments: {
        bandwidth?: {
            uploadRate: number;
            downloadRate: number;
            overridden: boolean;
        };
        remainingSeconds: number | null;
        timeBank: boolean;
        bonusRemainingSeconds: number;
        bankRemainingSeconds: number | null;
        fairUsage: {
            available: boolean;
            active: boolean;
            forced: boolean;
            uploadRate: number;
            downloadRate: number;
        };
    };
    session: SessionInfo & {
        acctUniqueId: string;
        realm: string | null;
        nasPortId: string | null;
        nasPortType: string | null;
        serviceType: string | null;
        framedProtocol: string | null;
        calledStationId: string | null;
        connectInfoStart: string | null;
        connectInfoStop: string | null;
    };
    nasDevice: {
        id: string;
        name: string;
        ipAddress: string;
        model: string | null;
        location: string | null;
    };
    activation: {
        id: string;
        activatedAt: string;
        expireAt: string;
        deactivatedAt: string | null;
        timeAllowanceSeconds: number | null;
        balance: {
            mode: 'calendar' | 'cumulative';
            totalSeconds: number;
            usedSeconds: number;
            remainingSeconds: number;
        };
        events: Array<{
            id: string;
            type:
                | 'created'
                | 'reactivated'
                | 'deactivated'
                | 'limits_adjusted'
                | 'session_timeout_adjusted'
                | 'session_fup_activated'
                | 'session_bandwidth_adjusted'
                | 'session_bonus_added';
            actor: {
                type: 'admin' | 'customer' | 'system';
                id: string | null;
                label: string;
            };
            source: string;
            metadata: Record<string, unknown>;
            createdAt: string;
        }>;
        consumption: Array<{
            radacctId: string;
            acctSessionId: string;
            startedAt: string;
            stoppedAt: string | null;
            live: boolean;
            seconds: number;
            bankChargedSeconds: number;
            bankWaivedSeconds: number;
            inputOctets: number;
            outputOctets: number;
            totalOctets: number;
            callingStationId: string | null;
            framedIpAddress: string | null;
            terminateCause: string | null;
        }>;
    } | null;
    customer: {
        id: string;
        name: string;
        phoneNumber: string;
    } | null;
    serviceAccount: {
        id: string;
        username: string;
        label: string | null;
        status: 'active' | 'suspended' | 'closed';
        lastUsedAt: string | null;
    } | null;
    payment: {
        id: string;
        status: PackagePaymentStatus;
        amount: string;
        createdAt: string;
    } | null;
    package: {
        id: string;
        title: string;
        type: PackageType;
        category: string;
        archivedAt: string | null;
    } | null;
};

export function getAdminSession(id: string) {
    return request<AdminSessionDetail>(`/admin/radius/sessions/${id}`);
}

// Mirrors the API's NetworkUsage (apps/api/src/lib/radius/client.ts).
export type NetworkUsage = {
    sessions: number;
    sessionsByType: { pppoe: number; hotspot: number };
    pppoeAccounts: { withActivity: number; withoutActivity: number };
    octets: number;
    averageThroughputBps: number;
    avgSessionSeconds: number;
};

export function getRadiusSummary(from: string, to: string) {
    const params = new URLSearchParams({ from, to });
    return request<NetworkUsage>(
        `/admin/radius/summary?${params}`,
    );
}

export function disconnectSession(radacctId: string) {
    return request<{ ok: boolean; message: string }>(
        `/admin/radius/sessions/${radacctId}/disconnect`,
        undefined,
        { method: 'POST' },
    );
}

export function editSessionTimeout(radacctId: string, sessionTimeout: number) {
    return request<{ ok: boolean; message: string }>(
        `/admin/radius/sessions/${radacctId}`,
        { sessionTimeout },
        { method: 'PUT' },
    );
}

export function activateSessionFup(radacctId: string) {
    return request<{ ok: boolean; message: string }>(
        `/admin/radius/sessions/${radacctId}/fup`,
        undefined,
        { method: 'POST' },
    );
}

export function editSessionBandwidth(
    radacctId: string,
    rates: { uploadRate: number; downloadRate: number },
) {
    return request<{ ok: boolean; message: string }>(
        `/admin/radius/sessions/${radacctId}/bandwidth`,
        rates,
        { method: 'PUT' },
    );
}

export function addSessionBonus(radacctId: string, additionalSeconds: number) {
    return request<{ ok: boolean; message: string }>(
        `/admin/radius/sessions/${radacctId}/bonus`,
        { additionalSeconds },
        { method: 'POST' },
    );
}

export type NasSetupScriptStatus = 'pending' | 'applied' | 'failed';

// Generated RouterOS setup script stored on the server.
export type NasSetupScriptRow = {
    id: string;
    nasDeviceId: string;
    script: string;
    wgPublicKey: string | null;
    wgClientIp: string;
    // Hotspot options used when the script was generated; null for rows
    // generated before the options were persisted.
    hotspotInterface: string | null;
    hotspotNetwork: string | null;
    hotspotDnsName: string | null;
    brandName: string | null;
    // PPPoE options used when the script was generated; null for rows
    // generated before the options were persisted.
    pppoeInterface: string | null;
    pppoeNetwork: string | null;
    // Whether management services were locked down to the WireGuard subnet;
    // null for rows generated before the option was persisted.
    ipLockdown: boolean | null;
    wgKeyReportedAt: string | null;
    status: NasSetupScriptStatus;
    generatedAt: string;
    createdAt: string;
    updatedAt: string;
};

export function getNasSetupScript(deviceId: string) {
    return request<NasSetupScriptRow>(
        `/admin/nas-devices/${deviceId}/setup-script`,
    );
}

export function getNasBootstrapScript(deviceId: string) {
    return request<NasSetupScriptRow | null>(
        `/admin/nas-devices/${deviceId}/setup-script/bootstrap`,
        {},
        { method: 'POST' },
    );
}

export function generateNasSetupScript(
    deviceId: string,
    input?: GenerateSetupScriptInput,
) {
    return request<NasSetupScriptRow>(
        `/admin/nas-devices/${deviceId}/setup-script`,
        input ?? {},
        { method: 'POST' },
    );
}

// --- Per-admin console settings ----------------------------------------------

export function getAdminSettings() {
    return request<AdminSettings>('/admin/settings');
}

export function updateAdminSettings(body: AdminSettingsInput) {
    return request<AdminSettings>('/admin/settings', body, { method: 'PUT' });
}

export type WhatsAppStatus = 'DISABLED' | 'NOT_CREATED' | 'STOPPED' | 'STARTING'
    | 'SCAN_QR_CODE' | 'WORKING' | 'FAILED' | 'PASSKEY_REQUIRED'
    | 'PASSKEY_CONFIRMATION_REQUIRED';
export type WhatsAppSession = { configured: boolean; status: WhatsAppStatus };
export type WhatsAppAction = 'create' | 'start' | 'restart' | 'logout' | 'delete';

export type WhatsAppConfig = {
    baseUrl: string;
    useGlobalConfig: boolean;
    hasApiKey: boolean;
    apiKeyPreview: string | null;
    globalConfigured: boolean;
    configured: boolean;
    safety: WhatsAppSafetySettings;
};
export type WhatsAppSafetySettings = {
    minDelaySeconds: number;
    maxDelaySeconds: number;
    perContactHourlyLimit: number;
};
export type WhatsAppConfigInput = {
    useGlobalConfig: boolean;
    baseUrl?: string;
    apiKey?: string;
    clearApiKey?: boolean;
    safety?: WhatsAppSafetySettings;
};

export function getWhatsAppConfig(signal: AbortSignal) {
    return request<WhatsAppConfig>('/admin/whatsapp/config', undefined, { signal, cache: 'no-store' });
}

export function updateWhatsAppConfig(body: WhatsAppConfigInput, signal: AbortSignal) {
    return request<WhatsAppConfig>('/admin/whatsapp/config', body, { method: 'PUT', signal, cache: 'no-store' });
}

export function getWhatsAppSession(signal: AbortSignal) {
    return request<WhatsAppSession>('/admin/whatsapp/session', undefined, { signal, cache: 'no-store' });
}

export function getWhatsAppQr(signal: AbortSignal) {
    return request<{ mimetype: 'image/png'; data: string }>('/admin/whatsapp/session/qr', undefined, { signal, cache: 'no-store' });
}

export function controlWhatsAppSession(action: WhatsAppAction, signal: AbortSignal) {
    const suffix = action === 'create' || action === 'delete' ? '' : `/${action}`;
    return request<{ ok: true }>(`/admin/whatsapp/session${suffix}`, undefined, {
        method: action === 'delete' ? 'DELETE' : 'POST', signal,
    });
}

export type WhatsAppOutboxJob = {
    id: string; batchId: string; phone: string;
    status: 'queued' | 'processing' | 'accepted' | 'failed' | 'uncertain' | 'cancelled';
    createdAt: number; expiresAt: number; startedAt?: number; result?: string;
    preview?: string; sentAt?: number; ack?: number; receiptCheckedAt?: number;
};
export type WhatsAppOutbox = {
    paused: boolean; nextAt: number; waitingReason?: string;
    jobs: WhatsAppOutboxJob[]; batchJobs: WhatsAppOutboxJob[];
    page: number; pageSize: number; total: number;
    counts: { accepted: number; pending: number; queued: number };
};

export function getWhatsAppOutbox(signal: AbortSignal, page = 1, pageSize = 20) {
    return request<WhatsAppOutbox>(`/admin/whatsapp/outbox?page=${page}&pageSize=${pageSize}`, undefined, { signal, cache: 'no-store' });
}

export function cancelWhatsAppOutbox(signal: AbortSignal) {
    return request<{ ok: true }>('/admin/whatsapp/outbox', undefined, { method: 'DELETE', signal });
}

export function resumeWhatsAppOutbox(signal: AbortSignal) {
    return request<{ ok: true }>('/admin/whatsapp/outbox/resume', undefined, { method: 'POST', signal });
}

export function sendWhatsAppText(body: { phones: string[]; text: string; requestId: string }, signal: AbortSignal) {
    return request<{ ok: true; queued: true; batchId: string }>('/admin/whatsapp/send-text', body, { method: 'POST', signal });
}

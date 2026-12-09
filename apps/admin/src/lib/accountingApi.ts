import { request } from '@/lib/api';

export type Affiliate = {
    id: string;
    tenantAdminId: string;
    name: string;
    phone: string | null;
    notes: string | null;
    status: 'active' | 'archived';
    createdAt: string;
};
export type AffiliateInput = { name: string; phone?: string; notes?: string };
export type AccountingPage<T> = {
    items: T[];
    total: number;
    page: number;
    perPage: number;
};
export type AffiliateAgreement = {
    id: string;
    affiliateId: string;
    actorAdminId: string;
    scopeType: 'nas' | 'service_account';
    scopeId: string;
    rateBps: number;
    basis: 'confirmed_collection_gross';
    includeInstallationFee: boolean;
    effectiveFrom: string;
    createdAt: string;
};
export type AgreementInput = Pick<
    AffiliateAgreement,
    'scopeType' | 'scopeId' | 'rateBps' | 'basis' | 'includeInstallationFee'
> & { effectiveFrom?: string };
export type AgreementsInput = Omit<AgreementInput, 'scopeType' | 'scopeId'> & {
    scopes: Pick<AffiliateAgreement, 'scopeType' | 'scopeId'>[];
};
export type AffiliateAgreementDetail = AffiliateAgreement & {
    effectiveTo: string | null;
    isCurrent: boolean;
    scopeLabel: string | null;
    scopeDetail: string | null;
    actorName: string | null;
    actorEmail: string | null;
};
export type AffiliateScope = {
    id: string;
    scopeType: AffiliateAgreement['scopeType'];
    label: string;
};
export type AffiliateBalance = {
    currency: string;
    available: string;
    reserved: string;
    paid: string;
    earned: string;
};
export type AffiliateSummary = Affiliate & {
    email: string | null;
    balances: AffiliateBalance[];
    currentAgreementCount: number;
};
export type AffiliateJournal = {
    id: string;
    currency: string;
    kind: 'accrual' | 'reserve' | 'release' | 'paid';
    amount: string;
    debitAccount: string;
    creditAccount: string;
    collectionId: string | null;
    withdrawalId: string | null;
    snapshot: Record<string, unknown>;
    createdAt: string;
    collection: {
        amount: string;
        currency: string;
        provider: string;
        reference: string | null;
        recordedAt: string;
        customerName: string | null;
        customerPhone: string | null;
        nasName: string | null;
        serviceLabel: string | null;
        serviceUsername: string | null;
    } | null;
    withdrawal: {
        amount: string;
        currency: string;
        status: AffiliateWithdrawal['status'];
        reference: string | null;
        createdAt: string;
        note: string | null;
    } | null;
};
export type AffiliateStatement = AccountingPage<AffiliateJournal> & {
    balances: AffiliateBalance[];
};
export type AffiliateWithdrawal = {
    id: string;
    affiliateId: string;
    amount: string;
    currency: string;
    idempotencyKey: string;
    note: string | null;
    status: 'reserved' | 'approved' | 'rejected' | 'paid';
    reference: string | null;
    evidence: string | null;
    createdAt: string;
    updatedAt: string;
    payoutSnapshot?: {
        profileId: string;
        method: 'mpesa' | 'bank';
        accountName: string;
        destination: string;
        verifiedAt: string;
        verifiedBy: string;
    } | null;
};
export type WithdrawalEvent = {
    id: string;
    status: AffiliateWithdrawal['status'];
    actorAdminId?: string | null;
    actorAffiliateUserId?: string | null;
    reason: string | null;
    reference: string | null;
    evidence: string | null;
    createdAt: string;
};
export type WithdrawalDetail = {
    withdrawal: AffiliateWithdrawal;
    events: WithdrawalEvent[];
};
export type WithdrawalIntent = {
    id: string;
    amount: string;
    currency: string;
    note: string | null;
    withdrawalId: string | null;
};

const root = '/admin/affiliates';
const affiliatePath = (id: string) => `${root}/${encodeURIComponent(id)}`;
export const listAffiliates = (page = 1) =>
    request<AccountingPage<AffiliateSummary>>(`${root}?page=${page}&perPage=100`);
export const listAffiliateScopes = (
    scopeType: AffiliateScope['scopeType'],
    page: number,
) =>
    request<AccountingPage<AffiliateScope>>(
        `${root}/scopes?scopeType=${scopeType}&page=${page}&perPage=100`,
    );
export const getAffiliate = (id: string) => request<Affiliate>(affiliatePath(id));
export const createAffiliate = (body: AffiliateInput) =>
    request<Affiliate>(root, body, { method: 'POST' });
export const updateAffiliate = (
    id: string,
    body: Partial<AffiliateInput> & { status?: Affiliate['status'] },
) => request<Affiliate>(affiliatePath(id), body, { method: 'PUT' });
export const listAgreements = (id: string, page: number) =>
    request<AccountingPage<AffiliateAgreementDetail>>(
        `${affiliatePath(id)}/agreements?page=${page}&perPage=10`,
    );
export const createAgreement = (id: string, body: AgreementInput) =>
    request<AffiliateAgreement>(`${affiliatePath(id)}/agreements`, body, {
        method: 'POST',
    });
export const createAgreements = (id: string, body: AgreementsInput) =>
    request<AffiliateAgreement[]>(`${affiliatePath(id)}/agreements/batch`, body, {
        method: 'POST',
    });
export const getAffiliateStatement = (id: string, page: number) =>
    request<AffiliateStatement>(
        `${affiliatePath(id)}/statement?page=${page}&perPage=10`,
    );
export const listWithdrawals = (id: string, page: number) =>
    request<AccountingPage<AffiliateWithdrawal>>(
        `${affiliatePath(id)}/withdrawals?page=${page}&perPage=10`,
    );
export const createWithdrawal = (
    id: string,
    body: { intentId: string },
) =>
    request<AffiliateWithdrawal>(`${affiliatePath(id)}/withdrawals`, body, {
        method: 'POST',
    });
export const getWithdrawalIntent = (id: string) =>
    request<{ intent: WithdrawalIntent | null; previousIntentId: string | null }>(
        `${affiliatePath(id)}/withdrawal-intent`,
    );
export const createWithdrawalIntent = (
    id: string,
    body: {
        amount: string;
        currency: string;
        note?: string;
        previousIntentId: string | null;
    },
) =>
    request<{ intent: WithdrawalIntent; previousIntentId: string | null }>(
        `${affiliatePath(id)}/withdrawal-intent`, body, { method: 'POST' },
    );
export const acknowledgeWithdrawalIntent = (id: string, intentId: string) =>
    request(
        `${affiliatePath(id)}/withdrawal-intent/${encodeURIComponent(intentId)}/acknowledge`,
        {}, { method: 'POST' },
    );
export const cancelWithdrawalIntent = (id: string, intentId: string) =>
    request(
        `${affiliatePath(id)}/withdrawal-intent/${encodeURIComponent(intentId)}/cancel`,
        {}, { method: 'POST' },
    );
export const getWithdrawal = (id: string, withdrawalId: string) =>
    request<WithdrawalDetail>(
        `${affiliatePath(id)}/withdrawals/${encodeURIComponent(withdrawalId)}`,
    );
export const decideWithdrawal = (
    id: string,
    withdrawalId: string,
    action: 'approve' | 'reject' | 'paid',
    body: { reason?: string; reference?: string; evidence?: string },
) =>
    request<AffiliateWithdrawal>(
        `${affiliatePath(id)}/withdrawals/${encodeURIComponent(withdrawalId)}/${action}`,
        body,
        { method: 'POST' },
    );

export type AffiliatePortalMembership = {
    id: string;
    affiliateId: string;
    tenantAdminId: string;
    userId: string;
    status: 'active' | 'revoked';
    email: string;
    name: string;
    createdAt: string;
    updatedAt: string;
};
export type AffiliatePayoutProfile = {
    id: string;
    membershipId: string;
    method: 'mpesa' | 'bank';
    accountName: string;
    destination: string;
    verifiedAt: string | null;
    verifiedBy: string | null;
    verifiedByName?: string | null;
    verificationEvidence: string | null;
    createdAt: string;
};
export type AffiliatePortalAccess = {
    membership: AffiliatePortalMembership | null;
    payoutProfile: AffiliatePayoutProfile | null;
};
export const getAffiliatePortalAccess = (id: string) =>
    request<AffiliatePortalAccess>(`${affiliatePath(id)}/portal-membership`);
export const linkAffiliatePortalAccess = (id: string, email: string) =>
    request<Omit<AffiliatePortalMembership, 'email' | 'name'>>(
        `${affiliatePath(id)}/portal-membership`,
        { email },
        { method: 'POST' },
    );
export const revokeAffiliatePortalAccess = (id: string) =>
    request<Omit<AffiliatePortalMembership, 'email' | 'name'>>(
        `${affiliatePath(id)}/portal-membership/revoke`,
        {},
        { method: 'POST' },
    );
export const verifyAffiliatePayoutProfile = (
    id: string,
    profileId: string,
    evidence: string,
) =>
    request<AffiliatePayoutProfile>(
        `${affiliatePath(id)}/portal-membership/payout-profiles/${encodeURIComponent(profileId)}/verify`,
        { evidence },
        { method: 'POST' },
    );

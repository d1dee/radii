import type { AffiliateWithdrawal, WithdrawalIntent } from './accountingApi';
import { decimalUnits } from './accountingMoney';

export function matchesWithdrawalValues(
    intent: WithdrawalIntent,
    values: { amount: string; currency: string; note?: string | null },
) {
    const amount = decimalUnits(intent.amount);
    return amount !== null && amount === decimalUnits(values.amount) &&
        intent.currency === values.currency &&
        (intent.note ?? '') === (values.note ?? '');
}

export function matchesWithdrawalReceipt(
    affiliateId: string,
    intent: WithdrawalIntent,
    receipt: AffiliateWithdrawal,
) {
    return typeof receipt.id === 'string' && receipt.id.length > 0 &&
        receipt.affiliateId === affiliateId && receipt.idempotencyKey === intent.id &&
        (!intent.withdrawalId || receipt.id === intent.withdrawalId) &&
        matchesWithdrawalValues(intent, receipt);
}

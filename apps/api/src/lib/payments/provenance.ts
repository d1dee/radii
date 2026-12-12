import { z } from 'zod';

// Server-issued snapshot of the provider instance used at initiation. Never
// infer this from callback payloads, provider names or current tenant settings.
const paymentProvenanceSchema = z.object({
    version: z.literal(1),
    provider: z.string().min(1),
    environment: z.enum(['sandbox', 'production']),
    sourceAccountFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();

export type PaymentProvenance = Readonly<z.infer<typeof paymentProvenanceSchema>>;

export function paymentProvenance(value: unknown, provider: string): PaymentProvenance | null {
    const parsed = paymentProvenanceSchema.safeParse(value);
    return parsed.success && parsed.data.provider === provider ? parsed.data : null;
}

export function isProductionPayment(value: unknown, provider: string): boolean {
    return paymentProvenance(value, provider)?.environment === 'production';
}

export function matchesPaymentProvenance(value: unknown, provider: string, current: unknown): boolean {
    const original = paymentProvenance(value, provider);
    const resolved = paymentProvenance(current, provider);
    return !!original && !!resolved && original.environment === resolved.environment &&
        original.sourceAccountFingerprint === resolved.sourceAccountFingerprint;
}

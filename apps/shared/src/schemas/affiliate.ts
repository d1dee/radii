import { z } from 'zod';
import { parseServiceProvider } from '../utils/serviceProvider';
import { zPhoneNumber } from './auth';

const fields = {
    accountName: z.string().trim().min(1, 'Enter the account holder name').max(200, 'Use no more than 200 characters'),
    password: z.string().min(1, 'Enter your current password').max(128, 'Use no more than 128 characters'),
};

export const affiliatePayoutSchema = z.discriminatedUnion('method', [
    z.object({
        ...fields,
        method: z.literal('mpesa'),
        destination: zPhoneNumber.refine(
            value => parseServiceProvider(value)?.name === 'safaricom',
            'Enter a Safaricom M-Pesa phone number',
        ),
    }).strict(),
    z.object({
        ...fields,
        method: z.literal('bank'),
        bankName: z.string().trim().min(1, 'Enter the bank name').max(150, 'Use no more than 150 characters'),
        accountNumber: z.string().trim().min(1, 'Enter the account number').max(100, 'Use no more than 100 characters'),
    }).strict(),
]).transform(input => input.method === 'bank' ? {
    method: input.method,
    accountName: input.accountName,
    password: input.password,
    destination: `${input.bankName} - ${input.accountNumber}`,
} : input);

// Admin and external-affiliate transactional email through Resend. Customer
// phone+PIN accounts remain separate and never receive these emails.
//
// When RESEND_API_KEY is not set, delivery is skipped and logged without
// exposing the recipient or one-time code unless DEBUG_LOG_OTP=true.

import { env } from '../env';
import { apiLogger, logOtpForDebug } from '../logging';

const logger = apiLogger.getChild('email');

export interface AdminOtpEmailInput {
    email: string;
    otp: string;
    type:
        | 'email-verification'
        | 'sign-in'
        | 'forget-password'
        | 'change-email';
}

function subjectFor(type: AdminOtpEmailInput['type']): string {
    switch (type) {
        case 'forget-password':
            return 'Your Radii admin password reset code';
        case 'sign-in':
            return 'Your Radii admin sign-in code';
        default:
            return 'Verify your Radii admin email';
    }
}

// Minimal standalone 2FA-style template: one large code, expiry, and a
// security notice. No shared branding/components with customer-facing mail.
function htmlFor({ email, otp, type }: AdminOtpEmailInput): string {
    const heading =
        type === 'forget-password'
            ? 'Password reset code'
            : type === 'sign-in'
              ? 'Sign-in code'
              : 'Email verification code';
    return `<!doctype html>
<html>
  <body style="margin:0;padding:24px;background:#0f172a;font-family:ui-sans-serif,system-ui,-apple-system,sans-serif;color:#e2e8f0;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
      <tr>
        <td align="center">
          <table role="presentation" width="480" cellpadding="0" cellspacing="0" style="background:#1e293b;border-radius:12px;padding:32px;max-width:480px;">
            <tr><td>
              <p style="margin:0 0 4px;font-size:13px;letter-spacing:.08em;text-transform:uppercase;color:#94a3b8;">Radii Admin Console</p>
              <h1 style="margin:0 0 16px;font-size:20px;">${heading}</h1>
              <p style="margin:0 0 20px;font-size:14px;color:#cbd5e1;">
                Enter this one-time code to continue as <strong>${email}</strong>.
                It expires in 5 minutes.
              </p>
              <p style="margin:0 0 20px;font-size:34px;font-weight:700;letter-spacing:.35em;font-family:ui-monospace,monospace;">${otp}</p>
              <p style="margin:0;font-size:12px;color:#64748b;">
                If you did not request this, you can safely ignore this email —
                but consider changing your admin password if this happens repeatedly.
              </p>
            </td></tr>
          </table>
          <p style="margin:16px 0 0;font-size:12px;color:#64748b;">
            This is a security code for administrators only. Customer portal
            accounts never receive these emails.
          </p>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}

export async function sendAdminOtpEmail(
    input: AdminOtpEmailInput,
): Promise<void> {
    logOtpForDebug('admin', input.type, input.otp);
    if (!env.resend.apiKey) {
        logger.warn('Admin OTP email delivery skipped; Resend is not configured', {
            otpType: input.type,
        });
        return;
    }

    try {
        const res = await fetch('https://api.resend.com/emails', {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${env.resend.apiKey}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                from: env.resend.from,
                to: input.email,
                subject: subjectFor(input.type),
                html: htmlFor(input),
            }),
        });
        if (!res.ok) {
            logger.error('Resend rejected admin OTP email', {
                status: res.status,
            });
        }
    } catch (err) {
        logger.error('Could not reach Resend', { error: err });
    }
}

export async function sendAffiliateOtpEmail(input: AdminOtpEmailInput): Promise<void> {
    logOtpForDebug('affiliate', input.type, input.otp);
    if (!env.resend.apiKey) {
        logger.warn('Affiliate OTP email delivery unavailable; Resend is not configured', { otpType: input.type });
        return;
    }
    try {
        const res = await fetch('https://api.resend.com/emails', {
            method: 'POST', headers: { Authorization: `Bearer ${env.resend.apiKey}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ from: env.resend.from, to: input.email,
                subject: input.type === 'forget-password' ? 'Your Radii affiliate password reset code' : 'Verify your Radii affiliate email',
                text: `Radii Affiliate Portal\n\nYour ${input.type === 'forget-password' ? 'password reset' : 'email verification'} code is ${input.otp}. It expires in 5 minutes.\n\nIf you did not request this, ignore this email. Never share this code.`,
            }),
        });
        if (!res.ok) logger.error('Resend rejected affiliate OTP email', { status: res.status });
    } catch (error) { logger.error('Could not deliver affiliate OTP email', { error }); }
}

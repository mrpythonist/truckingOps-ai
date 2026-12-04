import { config } from '../config';
import { logger } from '../logger';

export interface OutgoingEmail {
  to: string;
  subject: string;
  body: string;
}

/**
 * Email sender. In development (EMAIL_MODE=log) messages are logged and
 * never sent; the reset/verification link is returned to the caller only
 * in test and development flows. Production SMTP is a Phase 2 integration
 * and must not be faked here.
 */
export async function sendEmail(email: OutgoingEmail): Promise<void> {
  if (config.EMAIL_MODE === 'log') {
    logger.info(
      { to: email.to, subject: email.subject },
      '[email:log] Email not sent (EMAIL_MODE=log). Body logged at debug level only.',
    );
    logger.debug(
      { to: email.to, subject: email.subject, body: email.body },
      '[email:log] Email body',
    );
    return;
  }
  throw new Error('EMAIL_MODE=smtp is not configured yet; no mail provider is wired in Phase 1');
}

export function passwordResetEmail(to: string, resetLink: string): OutgoingEmail {
  return {
    to,
    subject: 'Reset your TruckingOps AI password',
    body: `You asked to reset your TruckingOps AI password. Use this link within 1 hour:\n\n${resetLink}\n\nIf you did not ask for this, ignore this email.`,
  };
}

export function emailVerificationEmail(to: string, verifyLink: string): OutgoingEmail {
  return {
    to,
    subject: 'Verify your TruckingOps AI email',
    body: `Welcome to TruckingOps AI. Verify your email within 24 hours:\n\n${verifyLink}`,
  };
}

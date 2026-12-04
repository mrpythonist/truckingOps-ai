import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { requireAuth } from '../../middleware/auth';
import { publicAuthRateLimit, publicRegisterRateLimit } from '../../middleware/rateLimit';
import { validateBody } from '../../middleware/validate';
import {
  disableMfa,
  enableMfa,
  getMe,
  login,
  loginSchema,
  logout,
  passwordResetRequestSchema,
  passwordResetSchema,
  refresh,
  register,
  registerSchema,
  requestPasswordReset,
  resetPassword,
  setupMfa,
  verifyEmail,
} from '../../services/authService';
import { unauthorized } from '../../errors';

export const authRouter = Router();

const refreshSchema = z.object({ refresh_token: z.string().min(1) });
const logoutSchema = z.object({ refresh_token: z.string().min(1).optional() });
const verifyEmailSchema = z.object({ token: z.string().min(1) });
const mfaEnableSchema = z.object({ code: z.string().length(6) });
const mfaDisableSchema = z.object({ password: z.string().min(1) });

authRouter.post(
  '/register',
  publicRegisterRateLimit,
  validateBody(registerSchema),
  async (req: Request, res: Response) => {
    const result = await register(req.body, req.ip);
    res.status(201).json({
      user: {
        id: result.user.id,
        email: result.user.email,
        role: result.user.role_name,
        organization_id: result.user.organization_id,
        email_verified_at: result.user.email_verified_at,
      },
      tokens: result.tokens,
      // Returned only because EMAIL_MODE=log means no email is actually sent
      // in development. Production must not return this; it goes by email.
      verification_token: result.verification_token,
    });
  },
);

authRouter.post(
  '/login',
  publicAuthRateLimit,
  validateBody(loginSchema),
  async (req: Request, res: Response) => {
    const result = await login(req.body, req.ip);
    if (result.mfa_required) {
      res.status(200).json({ mfa_required: true, message: 'Authenticator code required' });
      return;
    }
    res.status(200).json({
      user: {
        id: result.user.id,
        email: result.user.email,
        role: result.user.role_name,
        organization_id: result.user.organization_id,
        email_verified_at: result.user.email_verified_at,
      },
      tokens: result.tokens,
    });
  },
);

authRouter.post('/refresh', validateBody(refreshSchema), async (req: Request, res: Response) => {
  const tokens = await refresh(req.body.refresh_token, req.ip);
  res.status(200).json({ tokens });
});

authRouter.post(
  '/logout',
  requireAuth,
  validateBody(logoutSchema),
  async (req: Request, res: Response) => {
    await logout(req.body.refresh_token, req.user!, req.ip);
    res.status(200).json({ ok: true });
  },
);

authRouter.get('/me', requireAuth, async (req: Request, res: Response) => {
  const me = await getMe(req.user!);
  res.status(200).json(me);
});

authRouter.post(
  '/password/reset-request',
  publicAuthRateLimit,
  validateBody(passwordResetRequestSchema),
  async (req: Request, res: Response) => {
    const result = await requestPasswordReset(req.body.email);
    // Same response whether the email exists or not.
    // The token is returned only in development log mode.
    res.status(200).json({
      message: 'If an account exists for that email, a reset link has been sent.',
      reset_token: result.reset_token,
    });
  },
);

authRouter.post(
  '/password/reset',
  publicAuthRateLimit,
  validateBody(passwordResetSchema),
  async (req: Request, res: Response) => {
    await resetPassword(req.body.token, req.body.password, req.ip);
    res.status(200).json({ ok: true });
  },
);

authRouter.post(
  '/verify-email',
  validateBody(verifyEmailSchema),
  async (req: Request, res: Response) => {
    await verifyEmail(req.body.token);
    res.status(200).json({ ok: true });
  },
);

authRouter.post('/mfa/setup', requireAuth, async (req: Request, res: Response) => {
  const result = await setupMfa(req.user!);
  res.status(200).json(result);
});

authRouter.post(
  '/mfa/enable',
  requireAuth,
  validateBody(mfaEnableSchema),
  async (req: Request, res: Response) => {
    await enableMfa(req.user!, req.body.code);
    res.status(200).json({ ok: true });
  },
);

authRouter.post(
  '/mfa/disable',
  requireAuth,
  validateBody(mfaDisableSchema),
  async (req: Request, res: Response) => {
    await disableMfa(req.user!, req.body.password);
    res.status(200).json({ ok: true });
  },
);

export function assertAuthenticated(req: Request): void {
  if (!req.user) throw unauthorized();
}

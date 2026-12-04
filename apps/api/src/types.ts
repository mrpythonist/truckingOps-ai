export interface AuthUser {
  id: string;
  organization_id: string;
  email: string;
  role_id: string;
  role_name: string;
  permissions: string[];
  email_verified_at: string | null;
  totp_enabled: boolean;
}

export interface AuthRequestUser extends AuthUser {
  is_platform_admin: boolean;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      requestId: string;
      user?: AuthRequestUser;
    }
  }
}

-- v0.9.6 Security Audit (Phase 9).
--
-- Failed-login lockout (SECURITY.md section 1 requires it; only the
-- per-account rate limit existed before this migration). Two columns
-- on users: a consecutive-failure counter and the lock expiry. A
-- successful login resets the counter; five consecutive password
-- failures lock the account for 15 minutes. TOTP failures do NOT count
-- toward the lockout: a TOTP code is 6 digits in a 30-second window and
-- is already throttled by the per-account auth rate limit (20/15min),
-- while counting window-flip flakes would lock accounts that typed a
-- correct code at the wrong second. TOTP failures are still audited.

ALTER TABLE users ADD COLUMN failed_login_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN locked_until TIMESTAMPTZ;
CREATE INDEX users_locked_until_idx ON users (locked_until) WHERE locked_until IS NOT NULL;

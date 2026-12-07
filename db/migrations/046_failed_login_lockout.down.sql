-- Down migration for 046_failed_login_lockout.sql (v0.9.6).
DROP INDEX IF EXISTS users_locked_until_idx;
ALTER TABLE users DROP COLUMN IF EXISTS locked_until;
ALTER TABLE users DROP COLUMN IF EXISTS failed_login_attempts;

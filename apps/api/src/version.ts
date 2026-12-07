/**
 * Platform version reported by /health and used in audit/log context.
 * This is the product version from CHANGELOG.md / PROJECT_STATUS.md
 * (currently 0.9.9, the version being built), NOT the npm workspace
 * version in apps/api/package.json (0.2.0, unchanged since Phase 1).
 * Bump it in the same commit that closes each version.
 */
export const PLATFORM_VERSION = '0.9.9';

import { jasApiHeaders, type PlatformClientContext } from "./client-context.js";
import { log } from "./logger.js";

export interface UserIdentity {
  email: string;
  groups: string[];
}

export interface UserIdentityCacheOptions extends PlatformClientContext {
  ttlMs: number;
}

const ADMIN_ELIGIBLE_GROUPS = new Set([
  "role_ja_admin",
  "role_ja_platform_devops",
]);

/** Default TTL for a cached user identity entry. */
const DEFAULT_IDENTITY_TTL_MS = 5 * 60 * 1000;

/**
 * Returns true if the user is eligible to use admin mode.
 */
export function isAdminEligible(groups: string[]): boolean {
  return groups.some((g) => ADMIN_ELIGIBLE_GROUPS.has(g));
}

/**
 * Resolves a user's identity and the admin mode the agent should run with.
 *
 * Single source of truth for the auto-enable policy every adapter applies
 * before {@link runAgent}: admin-eligible users (role_ja_admin /
 * role_ja_platform_devops) get admin mode automatically and the enable is
 * logged once; non-eligible users never do. Returns both the identity (for the
 * user's groups, fed to the system prompt) and the resolved admin flag so the
 * slack and linear handlers stop re-implementing this fetch/eligibility/log
 * trio inline.
 */
export async function resolveAgentIdentity(
  cache: UserIdentityCache,
  email: string
): Promise<{ identity: UserIdentity; adminMode: boolean }> {
  const identity = await cache.get(email);
  const adminMode = isAdminEligible(identity.groups);
  if (adminMode) {
    log.info(`[agent] auto-enabling admin mode for eligible user ${email}`);
  }
  return { identity, adminMode };
}

interface CacheEntry {
  identity: UserIdentity;
  expiresAt: number;
}

/**
 * Caches user identity (email + Okta groups) fetched from /api/v1/me.
 * Per-email cache with TTL. Identity is keyed on email.
 */
export class UserIdentityCache {
  private cache = new Map<string, CacheEntry>();
  private readonly opts: UserIdentityCacheOptions;

  constructor(opts: UserIdentityCacheOptions) {
    this.opts = opts;
  }

  async get(email: string): Promise<UserIdentity> {
    const cached = this.cache.get(email);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.identity;
    }

    const res = await fetch(`${this.opts.apiUrl}/api/v1/me`, {
      headers: jasApiHeaders(this.opts, { onBehalfOf: email }),
    });

    if (!res.ok) {
      throw new Error(`Failed to fetch user identity: ${res.status}`);
    }

    const identity = (await res.json()) as UserIdentity;
    this.cache.set(email, {
      identity,
      expiresAt: Date.now() + this.opts.ttlMs,
    });

    return identity;
  }
}

/**
 * Build a {@link UserIdentityCache} with the standard adapter cache TTL.
 * Centralizes the default {@link DEFAULT_IDENTITY_TTL_MS} so the slack and
 * linear bootstraps share one source of truth; callers pass only the
 * connection params (and may still override the TTL).
 */
export function createUserIdentityCache(
  opts: Omit<UserIdentityCacheOptions, "ttlMs"> & { ttlMs?: number }
): UserIdentityCache {
  const { ttlMs = DEFAULT_IDENTITY_TTL_MS, ...rest } = opts;
  return new UserIdentityCache({ ...rest, ttlMs });
}

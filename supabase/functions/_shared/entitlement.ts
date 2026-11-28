// Who may use what, decided in one place for every billing-related function.
//
// Gateway access, in priority order:
//   1. Unlimited plan active (unlimited_expires_at in the future) — no credits used.
//   2. Credits (sessions_balance minus held_credits) — 1 credit = 1 hour.
//   3. Free trial (TRIAL_LIMIT_SECONDS of total use).
// Own Account (byok_expires_at) is separate: those sessions answer through the
// user's own AI accounts and get an stt-only gateway token.

export const TRIAL_LIMIT_SECONDS = 600;

export interface EntitlementProfile {
  sessions_balance?: number | string | null;
  trial_seconds_used?: number | null;
  held_credits?: number | string | null;
  unlimited_expires_at?: string | null;
  byok_expires_at?: string | null;
}

export type GatewayTier = 'unlimited' | 'paid' | 'trial' | 'none';

export interface Entitlement {
  tier: GatewayTier;
  canUseGateway: boolean;
  unlimited: boolean;
  unlimitedUntil: string | null;
  ownAccount: boolean;
  ownAccountUntil: string | null;
  credits: number;
  effectiveCredits: number;
  trialRemainingSeconds: number;
}

function activeUntil(iso: string | null | undefined, now: Date): string | null {
  if (!iso) return null;
  const t = new Date(iso).getTime();
  return Number.isFinite(t) && t > now.getTime() ? new Date(t).toISOString() : null;
}

export function resolveEntitlement(profile: EntitlementProfile, now = new Date()): Entitlement {
  const unlimitedUntil = activeUntil(profile.unlimited_expires_at, now);
  const ownAccountUntil = activeUntil(profile.byok_expires_at, now);
  const credits = Number(profile.sessions_balance ?? 0) || 0;
  const held = Number(profile.held_credits ?? 0) || 0;
  const effectiveCredits = Math.max(0, credits - held);
  const trialRemainingSeconds = Math.max(0, TRIAL_LIMIT_SECONDS - (profile.trial_seconds_used ?? 0));

  const tier: GatewayTier = unlimitedUntil
    ? 'unlimited'
    : effectiveCredits > 0
      ? 'paid'
      : trialRemainingSeconds > 0
        ? 'trial'
        : 'none';

  return {
    tier,
    canUseGateway: tier !== 'none',
    unlimited: !!unlimitedUntil,
    unlimitedUntil,
    ownAccount: !!ownAccountUntil,
    ownAccountUntil,
    credits,
    effectiveCredits,
    trialRemainingSeconds,
  };
}

/**
 * True when a session of `durationSeconds` that ended at `now` started while the
 * Unlimited plan was active. Such a session is not billed even if the plan expired
 * before it ended — the plan covers sessions it started (product decision 2026-11-28).
 * A one-minute grace absorbs clock skew between the app and the server.
 */
export function unlimitedCoveredSession(
  profile: Pick<EntitlementProfile, 'unlimited_expires_at'>,
  durationSeconds: number,
  now = new Date(),
): boolean {
  if (!profile.unlimited_expires_at) return false;
  const expiry = new Date(profile.unlimited_expires_at).getTime();
  if (!Number.isFinite(expiry)) return false;
  const sessionStart = now.getTime() - Math.max(0, durationSeconds) * 1000 - 60_000;
  return expiry > sessionStart;
}

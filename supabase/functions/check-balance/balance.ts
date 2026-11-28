import { resolveEntitlement, type EntitlementProfile, type GatewayTier } from '../_shared/entitlement.ts'

export interface BalanceProfile extends EntitlementProfile {
  credits_used_total?: number | string | null
}

export interface BalanceResult {
  allowed: boolean
  reason: 'insufficient_balance' | null
  tier: GatewayTier
  sessions_balance: number
  effective_balance: number
  held_credits: number
  credits_used_total: number
  trial_seconds_used: number | null | undefined
  unlimited_expires_at: string | null
  byok_expires_at: string | null
}

/**
 * Whether the caller may start a Gateway session. An active Unlimited plan allows it
 * regardless of credits/trial; otherwise spendable credits (balance minus held) or
 * remaining trial time. The pre-existing fields keep their meaning for old app builds.
 */
export function balanceResult(profile: BalanceProfile, now = new Date()): BalanceResult {
  const e = resolveEntitlement(profile, now)
  return {
    allowed: e.canUseGateway,
    reason: e.canUseGateway ? null : 'insufficient_balance',
    tier: e.tier,
    sessions_balance: e.credits,
    effective_balance: e.effectiveCredits,
    held_credits: Number(profile.held_credits ?? 0) || 0,
    credits_used_total: Number(profile.credits_used_total ?? 0) || 0,
    trial_seconds_used: profile.trial_seconds_used,
    unlimited_expires_at: e.unlimitedUntil,
    byok_expires_at: e.ownAccountUntil,
  }
}

// Run (from supabase/functions): deno test --no-check _shared/entitlement.test.ts
import { assertEquals } from 'jsr:@std/assert@1';
import { resolveEntitlement, unlimitedCoveredSession, TRIAL_LIMIT_SECONDS } from './entitlement.ts';

const NOW = new Date('2026-11-28T10:00:00.000Z');
const inDays = (d: number) => new Date(NOW.getTime() + d * 86_400_000).toISOString();

Deno.test('unlimited: active plan unlocks the gateway with 0 credits and the trial spent', () => {
  const e = resolveEntitlement({ unlimited_expires_at: inDays(5), sessions_balance: 0, trial_seconds_used: TRIAL_LIMIT_SECONDS }, NOW);
  assertEquals(e.unlimited, true);
  assertEquals(e.canUseGateway, true);
  assertEquals(e.tier, 'unlimited');
});

Deno.test('unlimited wins over credits, so credits are kept for after it ends', () => {
  const e = resolveEntitlement({ unlimited_expires_at: inDays(5), sessions_balance: 3 }, NOW);
  assertEquals(e.tier, 'unlimited');
  assertEquals(e.credits, 3);
});

Deno.test('expired unlimited falls back to credits, then trial, then nothing', () => {
  assertEquals(resolveEntitlement({ unlimited_expires_at: inDays(-1), sessions_balance: 2 }, NOW).tier, 'paid');
  assertEquals(resolveEntitlement({ unlimited_expires_at: inDays(-1), sessions_balance: 0, trial_seconds_used: 100 }, NOW).tier, 'trial');
  const none = resolveEntitlement({ unlimited_expires_at: inDays(-1), sessions_balance: 0, trial_seconds_used: TRIAL_LIMIT_SECONDS }, NOW);
  assertEquals(none.tier, 'none');
  assertEquals(none.canUseGateway, false);
});

Deno.test('held credits are not spendable', () => {
  const e = resolveEntitlement({ sessions_balance: 1, held_credits: 1, trial_seconds_used: TRIAL_LIMIT_SECONDS }, NOW);
  assertEquals(e.effectiveCredits, 0);
  assertEquals(e.canUseGateway, false);
});

Deno.test('own account is reported independently of the gateway tier', () => {
  const e = resolveEntitlement({ byok_expires_at: inDays(3), sessions_balance: 0, trial_seconds_used: TRIAL_LIMIT_SECONDS }, NOW);
  assertEquals(e.ownAccount, true);
  assertEquals(e.canUseGateway, false);
});

Deno.test('garbage dates count as no plan', () => {
  assertEquals(resolveEntitlement({ unlimited_expires_at: 'not-a-date' }, NOW).unlimited, false);
});

Deno.test('unlimitedCoveredSession: a session that started while Unlimited was active is not billed, even if it expired mid-session', () => {
  // Plan ended 10 min ago; a 30 min session started 20 min before the plan ended.
  const expiredTenMinAgo = new Date(NOW.getTime() - 10 * 60_000).toISOString();
  assertEquals(unlimitedCoveredSession({ unlimited_expires_at: expiredTenMinAgo }, 30 * 60, NOW), true);
});

Deno.test('unlimitedCoveredSession: a session that started after the plan ended is billed', () => {
  const expiredOneHourAgo = new Date(NOW.getTime() - 60 * 60_000).toISOString();
  assertEquals(unlimitedCoveredSession({ unlimited_expires_at: expiredOneHourAgo }, 30 * 60, NOW), false);
  assertEquals(unlimitedCoveredSession({}, 30 * 60, NOW), false);
});

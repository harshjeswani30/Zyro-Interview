// Run (from supabase/functions/check-balance): deno test --no-check balance.test.ts
import { assertEquals } from 'jsr:@std/assert@1';
import { balanceResult } from './balance.ts';

const NOW = new Date('2026-11-28T10:00:00.000Z');
const inDays = (d: number) => new Date(NOW.getTime() + d * 86_400_000).toISOString();

Deno.test('unlimited user with 0 credits and the trial spent may start a session', () => {
  const r = balanceResult({ unlimited_expires_at: inDays(3), sessions_balance: 0, trial_seconds_used: 600 }, NOW);
  assertEquals(r.allowed, true);
  assertEquals(r.reason, null);
  assertEquals(r.tier, 'unlimited');
  assertEquals(r.unlimited_expires_at, inDays(3));
});

Deno.test('credits and trial keep their existing behaviour', () => {
  assertEquals(balanceResult({ sessions_balance: 2, held_credits: 1, trial_seconds_used: 600 }, NOW).allowed, true);
  assertEquals(balanceResult({ sessions_balance: 0, trial_seconds_used: 100 }, NOW).allowed, true);
  const blocked = balanceResult({ sessions_balance: 1, held_credits: 1, trial_seconds_used: 600 }, NOW);
  assertEquals(blocked.allowed, false);
  assertEquals(blocked.reason, 'insufficient_balance');
});

Deno.test('existing response fields are unchanged for old app versions', () => {
  const r = balanceResult({ sessions_balance: 3, held_credits: 1, trial_seconds_used: 50, credits_used_total: 7 }, NOW);
  assertEquals(r.sessions_balance, 3);
  assertEquals(r.effective_balance, 2);
  assertEquals(r.held_credits, 1);
  assertEquals(r.credits_used_total, 7);
  assertEquals(r.trial_seconds_used, 50);
});

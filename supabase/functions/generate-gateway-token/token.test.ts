// deno-lint-ignore-file
// @ts-nocheck
/**
 * Run (from supabase/functions/generate-gateway-token):
 *   deno test --no-check --allow-env --allow-net token.test.ts
 */
import { assert, assertEquals } from 'jsr:@std/assert@1';

const SUPA = 'https://test-project.supabase.co';
const TEST_ENV = {
  SUPABASE_URL: SUPA,
  GATEWAY_HMAC_SECRET: 'test-hmac-secret',
  SUPABASE_ANON_KEY: 'anon',
};

const state = { profile: {} as Record<string, unknown> };

const realEnvGet = Deno.env.get.bind(Deno.env);
Deno.env.get = (k: string) => (k in TEST_ENV ? TEST_ENV[k] : realEnvGet(k));

const realFetch = globalThis.fetch.bind(globalThis);
globalThis.fetch = async (input: any, init?: any) => {
  const url = new URL(typeof input === 'string' ? input : input.url);
  if (url.origin === SUPA) {
    if (url.pathname === '/auth/v1/user') return json({ id: 'user-1', aud: 'authenticated' });
    if (url.pathname === '/rest/v1/profiles') return json(state.profile);
    return json({ error: 'unexpected route' }, 500);
  }
  return realFetch(input, init);
};

let handler: (req: Request) => Promise<Response>;
Deno.serve = (arg0: any, arg1?: any) => {
  handler = typeof arg0 === 'function' ? arg0 : arg1;
  return { finished: Promise.resolve(), ref() {}, unref() {}, async shutdown() {} };
};
await import('./index.ts');

function json(obj: unknown, status = 200): Response {
  return new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });
}

async function call(body?: unknown): Promise<{ status: number; body: any }> {
  const res = await handler(new Request(`${SUPA}/functions/v1/generate-gateway-token`, {
    method: 'POST',
    headers: { Authorization: 'Bearer user-jwt', 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }));
  return { status: res.status, body: await res.json() };
}

const HOUR = 3600_000;

Deno.test('own account: an active unlock gets an stt-scoped token, even with 0 credits and no trial left', async () => {
  state.profile = { byok_expires_at: new Date(Date.now() + 10 * 24 * HOUR).toISOString(), sessions_balance: 0, trial_seconds_used: 9999 };
  const { status, body } = await call({ scope: 'stt' });

  assertEquals(status, 200);
  assertEquals(body.scope, 'stt');
  const parts = body.token.split(':');
  assertEquals(parts.length, 4, 'userId:expiry:stt:signature');
  assertEquals(parts[0], 'user-1');
  assertEquals(parts[2], 'stt');
  assert(body.expiresAt <= Date.now() + 2 * HOUR + 1000, 'stt tokens are short-lived');
});

Deno.test('own account: no active unlock → 403 own_account_locked, no token', async () => {
  state.profile = { byok_expires_at: new Date(Date.now() - HOUR).toISOString(), sessions_balance: 50, trial_seconds_used: 0 };
  const { status, body } = await call({ scope: 'stt' });

  assertEquals(status, 403);
  assertEquals(body.error, 'own_account_locked');
  assertEquals(body.token, undefined, 'credits must not buy an stt token — only the unlock does');
});

Deno.test('own account: an stt token never outlives the unlock by more than the buffer', async () => {
  state.profile = { byok_expires_at: new Date(Date.now() + 10 * 60_000).toISOString() };
  const { status, body } = await call({ scope: 'stt' });

  assertEquals(status, 200);
  assert(body.expiresAt <= Date.now() + 15 * 60_000 + 1000, 'unlock (10 min) + 5 min buffer');
});

Deno.test('gateway: without a scope the full-token path is unchanged', async () => {
  state.profile = { sessions_balance: 2, trial_seconds_used: 0 };
  const { status, body } = await call();

  assertEquals(status, 200);
  assertEquals(body.token.split(':').length, 3, 'legacy full token');
  assertEquals(body.tier, 'paid');
});

Deno.test('gateway: trial expired and no credits still blocks the full token', async () => {
  state.profile = { sessions_balance: 0, trial_seconds_used: 600 };
  const { status, body } = await call();

  assertEquals(status, 403);
  assertEquals(body.error, 'trial_expired');
});

// Cross-component contract: the token this function issues must verify at the
// gateway with the right scope (same secret, same signed payload).
import { verifyGatewayToken, isPathAllowedForScope } from '../../../ai-gateway/src/gatewayToken.ts';

Deno.test('contract: the issued stt token verifies at the gateway as stt and reaches only STT', async () => {
  state.profile = { byok_expires_at: new Date(Date.now() + 24 * HOUR).toISOString() };
  const { body } = await call({ scope: 'stt' });
  const verified = await verifyGatewayToken(body.token, TEST_ENV.GATEWAY_HMAC_SECRET);

  assertEquals(verified, { userId: 'user-1', scope: 'stt' });
  assertEquals(isPathAllowedForScope(verified.scope, '/gateway/stt-stream'), true);
  assertEquals(isPathAllowedForScope(verified.scope, '/gateway/llm'), false);
});

Deno.test('contract: the issued full token still verifies at the gateway as full', async () => {
  state.profile = { sessions_balance: 1, trial_seconds_used: 0 };
  const { body } = await call();
  assertEquals(await verifyGatewayToken(body.token, TEST_ENV.GATEWAY_HMAC_SECRET), { userId: 'user-1', scope: 'full' });
});

// ─── Unlimited subscriptions ────────────────────────────────────────────────

Deno.test('unlimited: an active plan gets a full token with 0 credits and the trial spent', async () => {
  state.profile = { unlimited_expires_at: new Date(Date.now() + 5 * 24 * HOUR).toISOString(), sessions_balance: 0, trial_seconds_used: 600 };
  const { status, body } = await call();

  assertEquals(status, 200, JSON.stringify(body));
  assertEquals(body.tier, 'unlimited');
  assertEquals(body.token.split(':').length, 3, 'full-scope token');
});

Deno.test('unlimited: the token lasts the full session cap even if the plan ends sooner (sessions it started may finish)', async () => {
  state.profile = { unlimited_expires_at: new Date(Date.now() + 10 * 60_000).toISOString(), sessions_balance: 0, trial_seconds_used: 600 };
  const { body } = await call();
  assert(body.expiresAt > Date.now() + 23 * HOUR, 'not cut to the 10 minutes left on the plan');
});

Deno.test('unlimited: an expired plan with nothing else is still blocked', async () => {
  state.profile = { unlimited_expires_at: new Date(Date.now() - HOUR).toISOString(), sessions_balance: 0, trial_seconds_used: 600 };
  const { status, body } = await call();
  assertEquals(status, 403);
  assertEquals(body.error, 'trial_expired');
});

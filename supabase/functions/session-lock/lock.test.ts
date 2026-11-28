// deno-lint-ignore-file
// @ts-nocheck
/**
 * Run (from supabase/functions/session-lock):
 *   deno test --no-check --allow-env --allow-net lock.test.ts
 */
import { assert, assertEquals } from 'jsr:@std/assert@1';

const SUPA = 'https://test-project.supabase.co';
const TEST_ENV = { SUPABASE_URL: SUPA, SUPABASE_SERVICE_ROLE_KEY: 'service' };

const state = {
  profile: {} as Record<string, unknown>,
  lockHolder: null as string | null, // simulated active_session_id
  rpcCalls: [] as { fn: string; args: any }[],
};

const realEnvGet = Deno.env.get.bind(Deno.env);
Deno.env.get = (k: string) => (k in TEST_ENV ? TEST_ENV[k] : realEnvGet(k));

const realFetch = globalThis.fetch.bind(globalThis);
globalThis.fetch = async (input: any, init?: any) => {
  const url = new URL(typeof input === 'string' ? input : input.url);
  if (url.origin === SUPA) {
    if (url.pathname === '/auth/v1/user') return json({ id: 'user-1', aud: 'authenticated' });
    if (url.pathname === '/rest/v1/profiles') return json(state.profile);
    if (url.pathname.startsWith('/rest/v1/rpc/')) {
      const fn = url.pathname.split('/').pop();
      const args = JSON.parse(init?.body ?? '{}');
      state.rpcCalls.push({ fn, args });
      if (fn === 'acquire_session_lock') {
        if (state.lockHolder === null || state.lockHolder === args.p_session_id) {
          state.lockHolder = args.p_session_id;
          return json({ acquired: true });
        }
        return json({ acquired: false, reason: 'session_in_use' });
      }
      if (fn === 'heartbeat_session_lock') return json({ held: state.lockHolder === args.p_session_id });
      if (fn === 'release_session_lock') {
        const released = state.lockHolder === args.p_session_id;
        if (released) state.lockHolder = null;
        return json({ released });
      }
    }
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

async function call(body: unknown): Promise<{ status: number; body: any }> {
  const res = await handler(new Request(`${SUPA}/functions/v1/session-lock`, {
    method: 'POST',
    headers: { Authorization: 'Bearer user-jwt', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }));
  return { status: res.status, body: await res.json() };
}

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const unlimited = () => ({ unlimited_expires_at: new Date(Date.now() + 86_400_000).toISOString() });

function reset(profile: Record<string, unknown>) {
  state.profile = profile;
  state.lockHolder = null;
  state.rpcCalls = [];
}

Deno.test('unlimited: the first machine gets the session', async () => {
  reset(unlimited());
  const { status, body } = await call({ action: 'acquire', sessionId: A });
  assertEquals(status, 200);
  assertEquals(body, { acquired: true, enforced: true });
});

Deno.test('unlimited: a second machine is refused while the first session is live', async () => {
  reset(unlimited());
  await call({ action: 'acquire', sessionId: A });
  const { status, body } = await call({ action: 'acquire', sessionId: B });
  assertEquals(status, 409);
  assertEquals(body.reason, 'session_in_use');
});

Deno.test('unlimited: once the first session releases, the second machine can start', async () => {
  reset(unlimited());
  await call({ action: 'acquire', sessionId: A });
  assertEquals((await call({ action: 'release', sessionId: A })).body.released, true);
  assertEquals((await call({ action: 'acquire', sessionId: B })).body.acquired, true);
});

Deno.test('unlimited: heartbeat reports whether this session still holds the lock', async () => {
  reset(unlimited());
  await call({ action: 'acquire', sessionId: A });
  assertEquals((await call({ action: 'heartbeat', sessionId: A })).body.held, true);
  assertEquals((await call({ action: 'heartbeat', sessionId: B })).body.held, false);
});

Deno.test('credits/trial sessions are not limited and take no lock', async () => {
  reset({ sessions_balance: 3 });
  const { status, body } = await call({ action: 'acquire', sessionId: A });
  assertEquals(status, 200);
  assertEquals(body, { acquired: true, enforced: false });
  assertEquals(state.rpcCalls.length, 0, 'no lock RPC for non-Unlimited users');
});

Deno.test('a malformed session id is rejected before touching the database', async () => {
  reset(unlimited());
  const { status } = await call({ action: 'acquire', sessionId: "x'; drop table profiles; --" });
  assertEquals(status, 400);
  assertEquals(state.rpcCalls.length, 0);
});

Deno.test('an unknown action is rejected', async () => {
  reset(unlimited());
  assertEquals((await call({ action: 'steal', sessionId: A })).status, 400);
});

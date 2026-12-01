// Device-bound free trial (migration 20261201000000_device_trial_and_free_mock.sql).
//
// The desktop app sends `x-zyro-device`: a SHA-256 hex digest of the OS machine id
// (never the raw id). The first account to sign in on a device gets the 10-minute
// trial; any other account on the same device gets none. Requests without the header
// (the website, desktop builds from before this change) leave the trial untouched.

// deno-lint-ignore no-explicit-any
type ServiceClient = { rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: any; error: any }> }

export type TrialClaimResult = 'granted' | 'already_granted' | 'device_used' | 'invalid' | 'skipped'

const DEVICE_HASH_RE = /^[0-9a-f]{64}$/

/** The device hash the desktop app sent, or null when absent or malformed. */
export function readDeviceHash(req: Request): string | null {
  const v = (req.headers.get('x-zyro-device') ?? '').trim().toLowerCase()
  return DEVICE_HASH_RE.test(v) ? v : null
}

/**
 * Records the device and grants / denies the trial atomically
 * (public.claim_trial_device). Must be called with a service-role client after the
 * caller's profile row exists. A database error is logged and treated as 'skipped'
 * so a claim problem never locks a user out of their profile or a paid session.
 */
export async function claimTrialDevice(
  admin: ServiceClient,
  userId: string,
  deviceHash: string | null
): Promise<TrialClaimResult> {
  if (!deviceHash) return 'skipped'
  const { data, error } = await admin.rpc('claim_trial_device', {
    p_user_id: userId,
    p_device_hash: deviceHash
  })
  if (error) {
    console.error('[trialDevice] claim_trial_device failed:', error.message)
    return 'skipped'
  }
  return (data as TrialClaimResult) ?? 'skipped'
}

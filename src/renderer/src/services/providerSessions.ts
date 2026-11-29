// providerSessions.ts — which own-account providers the user has linked, and which of
// them need reconnecting after the startup session check.
//
// "Linked" is remembered separately from the live status: the live status is only
// known after the (slow, network) validation, and an account whose session died must
// still count as "yours" so Zyro can ask you to reconnect it. Accounts the user never
// linked are never nagged about.

export type ProviderId = 'chatgpt' | 'claude' | 'gemini' | 'glm'
export type SessionCheck = 'valid' | 'expired' | 'disconnected'
export type SessionCheckResult = Record<ProviderId, SessionCheck>

export const PROVIDER_IDS: ReadonlyArray<ProviderId> = ['chatgpt', 'claude', 'gemini', 'glm']
export const PROVIDER_NAMES: Record<ProviderId, string> = {
  chatgpt: 'ChatGPT',
  claude: 'Claude',
  gemini: 'Gemini',
  glm: 'GLM'
}

export const LINKED_KEY = 'zyro_linked_providers'

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>

const isProvider = (v: unknown): v is ProviderId =>
  typeof v === 'string' && (PROVIDER_IDS as ReadonlyArray<string>).includes(v)

/**
 * The providers the user has linked. Falls back to the older per-provider
 * `zyro_<id>_connected` flags so people who linked accounts before this list existed
 * are still checked on their first launch.
 */
export function readLinkedProviders(storage: StorageLike): ProviderId[] {
  try {
    const raw = storage.getItem(LINKED_KEY)
    if (raw !== null) {
      const parsed: unknown = JSON.parse(raw)
      if (Array.isArray(parsed))
        return PROVIDER_IDS.filter((p) => parsed.filter(isProvider).includes(p))
    }
  } catch {
    /* fall through to the legacy flags */
  }
  try {
    return PROVIDER_IDS.filter((p) => storage.getItem(`zyro_${p}_connected`) === 'true')
  } catch {
    return []
  }
}

export function writeLinkedProviders(
  storage: StorageLike,
  linked: ReadonlyArray<ProviderId>
): void {
  try {
    storage.setItem(LINKED_KEY, JSON.stringify(PROVIDER_IDS.filter((p) => linked.includes(p))))
  } catch {
    /* storage full / unavailable: the next launch falls back to the legacy flags */
  }
}

/** Linked list after a check: anything that validated is linked (e.g. logged in elsewhere). */
export function mergeLinked(
  linked: ReadonlyArray<ProviderId>,
  result: SessionCheckResult
): ProviderId[] {
  return PROVIDER_IDS.filter((p) => linked.includes(p) || result[p] === 'valid')
}

/** Linked providers whose session no longer works (expired, or its login was cleared). */
export function providersNeedingReconnect(
  linked: ReadonlyArray<ProviderId>,
  result: SessionCheckResult
): ProviderId[] {
  return PROVIDER_IDS.filter((p) => linked.includes(p) && result[p] !== 'valid')
}

function joinNames(ids: ReadonlyArray<ProviderId>): string {
  const names = ids.map((p) => PROVIDER_NAMES[p])
  if (names.length <= 1) return names.join('')
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

/**
 * The startup prompt, or null when there is nothing to ask. Only shown while the user
 * is on Own Accounts: on the Zyro gateway a dead personal session does not matter.
 */
export function startupReconnectMessage(
  usingOwnAccounts: boolean,
  linked: ReadonlyArray<ProviderId>,
  result: SessionCheckResult
): string | null {
  if (!usingOwnAccounts) return null
  const working = PROVIDER_IDS.filter((p) => result[p] === 'valid')
  const broken = providersNeedingReconnect(linked, result)
  if (broken.length > 0) {
    const verb = broken.length > 1 ? 'are' : 'is'
    const tail =
      working.length > 0
        ? `Zyro will use ${joinNames(working)} until you reconnect.`
        : 'No account is working right now, so answers cannot use your own accounts.'
    return `${joinNames(broken)} ${verb} no longer connected. Reconnect in AI Source, or switch to Zyro AI Gateway. ${tail}`
  }
  if (working.length === 0) {
    return 'No own account is connected. Connect ChatGPT, Claude, Gemini or GLM in AI Source, or switch to Zyro AI Gateway.'
  }
  return null
}

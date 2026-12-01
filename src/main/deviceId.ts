/**
 * Stable per-computer identity for the device-bound free trial.
 *
 * The 10-minute trial belongs to a computer, not an account: the server grants it
 * to the first account that signs in on a device and refuses it to any later one
 * (supabase/functions/_shared/trialDevice.ts). This module supplies the device
 * identity: the OS machine id — Windows MachineGuid, macOS IOPlatformUUID, Linux
 * /etc/machine-id — which survives app reinstalls and new Zyro accounts. Only a
 * salted SHA-256 of it ever leaves the machine; the raw id is never sent or stored.
 *
 * Returns null when the id cannot be read; the server then simply skips the device
 * rule for that request (it never blocks a sign-in or a paid session).
 */
import { execFile } from 'child_process'
import { createHash } from 'crypto'
import { readFile } from 'fs/promises'

const SALT = 'zyro-trial-device-v1:'

function run(cmd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: 5000, windowsHide: true }, (err, stdout) =>
      err ? reject(err) : resolve(String(stdout))
    )
  })
}

async function readMachineId(): Promise<string | null> {
  try {
    if (process.platform === 'win32') {
      // /reg:64 → the native registry view even if this were a 32-bit process.
      const out = await run('reg', [
        'query',
        'HKLM\\SOFTWARE\\Microsoft\\Cryptography',
        '/v',
        'MachineGuid',
        '/reg:64'
      ])
      return out.match(/MachineGuid\s+REG_SZ\s+([0-9a-fA-F-]{16,})/)?.[1] ?? null
    }
    if (process.platform === 'darwin') {
      const out = await run('ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'])
      return out.match(/"IOPlatformUUID"\s*=\s*"([0-9A-Fa-f-]{16,})"/)?.[1] ?? null
    }
    for (const path of ['/etc/machine-id', '/var/lib/dbus/machine-id']) {
      const id = (await readFile(path, 'utf8').catch(() => '')).trim()
      if (id) return id
    }
  } catch (err) {
    console.warn('[DeviceId] Could not read machine id:', (err as Error).message)
  }
  return null
}

let cached: Promise<string | null> | null = null

/** Salted SHA-256 hex of the machine id (64 chars), or null. Computed once per run. */
export function getDeviceHash(): Promise<string | null> {
  if (!cached) {
    cached = readMachineId().then((id) =>
      id ? createHash('sha256').update(SALT + id.trim().toLowerCase()).digest('hex') : null
    )
  }
  return cached
}

/** `{ 'x-zyro-device': hash }` when the device id is known, else `{}` — spread into fetch headers. */
export async function deviceHeader(): Promise<Record<string, string>> {
  const hash = await getDeviceHash()
  return hash ? { 'x-zyro-device': hash } : {}
}

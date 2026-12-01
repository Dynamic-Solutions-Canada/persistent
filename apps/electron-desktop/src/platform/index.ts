/** Pick the operating-system side of the host for the running system. */
import { createLinuxPlatform } from './linux.js'
import type { HostLog, HostPlatform } from './host-platform.js'

export type { HostPlatform } from './host-platform.js'

/** Returns null on a system this host does not support (Windows uses apps/desktop). */
export function createHostPlatform(
  root: string,
  log: HostLog,
): HostPlatform | null {
  if (process.platform === 'linux') return createLinuxPlatform(root, log)
  return null
}

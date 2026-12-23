/**
 * The Settings index and the pages it opens. Settings is a short list of rows,
 * each opening one of these grouped pages, so a page never holds a single
 * control and the index stays one screen tall.
 *
 * `useNativeBack` reads `SETTINGS_PAGE_PATHS` so Back from any of them returns to
 * the index rather than to the reminder list.
 */

/** The Settings tab root: the index of rows. */
export const SETTINGS_PATH = '/settings'

export const SETTINGS_PAGE = {
  reminders: '/settings/reminders',
  appearance: '/settings/appearance',
  device: '/settings/device',
  account: '/settings/account',
  apps: '/settings/apps',
  about: '/settings/about',
} as const

/** Shared with me, opened from the Account page rather than the index. */
export const SHARED_WITH_ME_PATH = '/settings/shared'

/** Every page one level below the Settings index. */
export const SETTINGS_PAGE_PATHS: readonly string[] =
  Object.values(SETTINGS_PAGE)

/** Whether a path is the Settings index or one of its pages. */
export function isSettingsPath(pathname: string): boolean {
  return pathname === SETTINGS_PATH || pathname.startsWith(`${SETTINGS_PATH}/`)
}

/**
 * The data download's anchor. Installed Android and Linux hosts allow exactly
 * `/settings#export` out to the browser, so that URL must keep working: the index
 * forwards it to the Account page with the same anchor.
 */
export const EXPORT_ANCHOR = 'export'

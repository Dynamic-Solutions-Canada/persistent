/**
 * The account's time zone as the screens that show or edit a schedule need it.
 *
 * Schedules are clock times in the account's zone; every instant is shown on
 * this device's clock. When the two zones keep the same clock nobody needs to be
 * told anything. When they differ (a phone in Toronto on a Lagos account), the
 * screens that show a schedule's own clock times name the account's zone, so
 * "Daily at 2:36 PM" is not read as 2:36 PM here.
 */
import { useAuth } from '../auth/useAuth.js'
import { deviceTimeZone, zonesKeepSameClock } from './zonedTime.js'

export interface AccountTimeZone {
  /** The account's IANA zone, or undefined before the profile has loaded. */
  zone: string | undefined
  /** Whether this device's clock differs from the account zone's. */
  differsFromDevice: boolean
}

/** Read the account's zone and whether this device keeps a different clock. */
export function useAccountTimeZone(): AccountTimeZone {
  const zone = useAuth().user?.timeZone
  return {
    zone,
    differsFromDevice: Boolean(
      zone && !zonesKeepSameClock(zone, deviceTimeZone()),
    ),
  }
}

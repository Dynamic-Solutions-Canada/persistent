/**
 * The production service's host names, so test-lab scripts can refuse to run against them.
 * persistent-reminders.app is the public address; persistent.dynamic-solutions.ca is the
 * original one, still served for older native builds and as the passkey domain.
 */
export const PRODUCTION_HOSTS = Object.freeze([
  'persistent-reminders.app',
  'www.persistent-reminders.app',
  'persistent.dynamic-solutions.ca',
])

/**
 * Whether a host name is one of production's.
 *
 * @param {string} hostname A URL's `hostname`, compared without case.
 * @returns {boolean} true for any production host.
 */
export function isProductionHost(hostname) {
  return PRODUCTION_HOSTS.includes(hostname.toLowerCase())
}

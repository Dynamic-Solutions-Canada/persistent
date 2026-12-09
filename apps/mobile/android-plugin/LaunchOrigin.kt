package ca.persistent.app.alarm

/**
 * Chooses the address the WebView loads at a cold start (the per-install move to
 * persistent-reminders.app).
 *
 * The public address moved, but an install that is signed in on the original one keeps
 * loading it: its session cookie belongs to that origin, so loading the new address would sign
 * it out. Every other install (fresh, signed out, or signed in on the new address) loads the
 * bundled address. The install moves when the page asks (`AlarmPlugin.moveOrigin` copies the
 * session to the public origin and repoints the mirrored session there), or when a sign-out
 * clears the mirrored session (AlarmStore.clearSession), at its next cold start. Both addresses serve the same app, and the passkey
 * domain is the original host either way, so nothing else depends on the choice.
 *
 * Pure, for the JVM tests; [LaunchConfig] applies it.
 */
object LaunchOrigin {
    /** The public address the build bundles as `server.url`. */
    const val PUBLIC_ORIGIN = "https://persistent-reminders.app"

    /** Earlier public addresses an existing install may still be signed in on. */
    val LEGACY_ORIGINS = listOf("https://persistent.dynamic-solutions.ca")

    /**
     * The origin to load.
     *
     * @param bundled the build's `server.url`. Only a production build is redirected; a loopback
     *   dev build always loads its own address.
     * @param storedOrigin the origin the page last mirrored its session from, "" when none.
     * @param storedCookie the mirrored session cookie, "" when signed out.
     * @return [storedOrigin] (normalized) when the install is signed in on a legacy origin,
     *   otherwise [bundled] unchanged.
     */
    fun choose(bundled: String, storedOrigin: String, storedCookie: String): String {
        if (normalize(bundled) != PUBLIC_ORIGIN) return bundled
        if (storedCookie.isEmpty()) return bundled

        val stored = normalize(storedOrigin)
        return if (stored in LEGACY_ORIGINS) stored else bundled
    }

    /** Lower-cased, without a trailing slash, so `https://Host/` and `https://host` match. */
    private fun normalize(origin: String): String = origin.trim().trimEnd('/').lowercase()
}

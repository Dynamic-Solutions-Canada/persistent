package ca.persistent.app.alarm

/**
 * The pure rules for moving an install from the original address to the public one
 * (`AlarmPlugin.moveOrigin`, docs/host-bridge-contract.md): which carry fragment is accepted,
 * how the session secret is read from a Cookie header, and the cookie written for the new host.
 *
 * Pure, for the JVM tests: no Android types.
 */
object OriginMove {
    private const val SESSION_COOKIE = "persistent_auth"
    private const val CARRY_PREFIX = "persistent-move="
    private const val MAX_CARRY_LENGTH = 8192
    private val CARRY_BODY = Regex("^[A-Za-z0-9_-]*$")
    private val SECRET = Regex("^[A-Za-z0-9_%.~-]{1,512}$")

    /** How long the copied cookie lives before the server's next response refreshes it. */
    const val COOKIE_MAX_AGE_SECONDS = 7 * 24 * 60 * 60

    /**
     * The carry to append as the new page's fragment, or null to move without one.
     *
     * It must be `persistent-move=` followed by base64url characters, at most 8192 in all; the
     * page re-validates every preference inside it.
     */
    fun validCarry(carry: String?): String? {
        if (carry.isNullOrEmpty() || carry.length > MAX_CARRY_LENGTH) return null
        if (!carry.startsWith(CARRY_PREFIX)) return null
        return if (CARRY_BODY.matches(carry.removePrefix(CARRY_PREFIX))) carry else null
    }

    /**
     * The session secret in a `Cookie` header as WebView's CookieManager returns it
     * (`name=value; name=value`), or null when there is none or it looks malformed.
     */
    fun sessionSecret(cookieHeader: String?): String? {
        if (cookieHeader.isNullOrEmpty()) return null
        val value = cookieHeader.split(';')
            .map { it.trim() }
            .firstOrNull { it.startsWith("$SESSION_COOKIE=") }
            ?.removePrefix("$SESSION_COOKIE=")
            ?: return null
        return if (SECRET.matches(value)) value else null
    }

    /**
     * The `Set-Cookie` style string that gives the new host the same session.
     *
     * CookieManager reads back only names and values, so the attributes the server would have
     * set are written explicitly: host-only, every path, HTTPS only, hidden from scripts.
     */
    fun cookieForTarget(secret: String): String =
        "$SESSION_COOKIE=$secret; Path=/; Max-Age=$COOKIE_MAX_AGE_SECONDS; Secure; HttpOnly; SameSite=Lax"

    /** Whether the page's origin is one an install may move from. */
    fun isMovableFrom(appUrl: String?): Boolean {
        val origin = appUrl?.trim()?.trimEnd('/')?.lowercase() ?: return false
        return LaunchOrigin.LEGACY_ORIGINS.any { origin == it || origin.startsWith("$it/") }
    }
}

package ca.persistent.app.alarm

/**
 * Decides whether a server push may act on this install.
 *
 * A phone's push registration can outlive its sign-in: a release before this check kept it
 * on the server after sign-out, and a build that moved to another server (a development
 * build pointed at a local server, say) still holds a registration with the first one. So a
 * push that would show something is acted on only while the install is signed in, and only
 * when it is for the account the page last mirrored (`AlarmStore.accountId`). Pushes that
 * only take something away (a dismissal, a silenced alarm) are always allowed: they reveal
 * nothing and cannot ring.
 *
 * Pure so the JVM tests can cover it: no Android types.
 */
object PushAccountGate {
    private val ALWAYS_ALLOWED = setOf("dismiss", "silence")

    /**
     * Whether to act on a push.
     *
     * @param type the push's `type` field.
     * @param pushAccount the account the server sent it for (`accountId`), or null from a
     *   server that does not send one.
     * @param storedAccount the account the page last mirrored, "" when it never has (a page
     *   from before this field, or no sign-in since the update).
     * @param signedOut true after a sign-out or an account change cleared the mirrored
     *   session, until the page mirrors a signed-in account again.
     */
    fun accepts(type: String, pushAccount: String?, storedAccount: String, signedOut: Boolean): Boolean {
        if (type in ALWAYS_ALLOWED) return true
        if (signedOut) return false
        // Either side predates the field: keep delivering rather than risk dropping a real alarm.
        if (pushAccount.isNullOrEmpty() || storedAccount.isEmpty()) return true
        return pushAccount == storedAccount
    }

    /**
     * Whether a sync config the page just mirrored proves the install is signed in again,
     * ending the signed-out state a sign-out left.
     *
     * The account id proves it. So does a session cookie: a sign-out empties the stored one
     * (`AlarmStore.clearSession`) and an empty read never brings it back (`SessionMirror`), so a
     * non-empty cookie after one can only be a new sign-in. The cookie matters for a page that
     * sends no account id (cached from before the field): without it, such a page signing in
     * again would leave this install ignoring its own alarms.
     *
     * @param accountId the account id the page sent, "" when it sent none.
     * @param authCookie the session cookie being stored, "" when there is none.
     */
    fun signedInBy(accountId: String, authCookie: String): Boolean =
        accountId.isNotEmpty() || authCookie.isNotEmpty()
}

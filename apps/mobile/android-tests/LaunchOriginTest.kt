package ca.persistent.app.alarm

import org.junit.Assert.assertEquals
import org.junit.Test

class LaunchOriginTest {
    private val public = LaunchOrigin.PUBLIC_ORIGIN
    private val legacy = "https://persistent.dynamic-solutions.ca"
    private val session = "persistent_auth=abc"

    @Test fun anInstallSignedInOnTheOriginalAddressKeepsIt() {
        assertEquals(legacy, LaunchOrigin.choose(public, legacy, session))
        assertEquals(legacy, LaunchOrigin.choose(public, "https://Persistent.dynamic-solutions.ca/", session))
    }

    @Test fun freshSignedOutAndMovedInstallsLoadTheNewAddress() {
        // Fresh install: nothing mirrored yet.
        assertEquals(public, LaunchOrigin.choose(public, "", ""))
        // Signed out: AlarmStore.clearSession emptied the cookie (and the origin).
        assertEquals(public, LaunchOrigin.choose(public, legacy, ""))
        // Already on the new address.
        assertEquals(public, LaunchOrigin.choose(public, public, session))
    }

    @Test fun anUnknownStoredOriginNeverChoosesTheAddress() {
        assertEquals(public, LaunchOrigin.choose(public, "https://evil.example", session))
        assertEquals(public, LaunchOrigin.choose(public, "http://persistent.dynamic-solutions.ca", session))
    }

    @Test fun aDevBuildAlwaysLoadsItsOwnAddress() {
        val dev = "http://localhost:5173"
        assertEquals(dev, LaunchOrigin.choose(dev, legacy, session))
    }
}

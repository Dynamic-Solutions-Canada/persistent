package ca.persistent.app.alarm

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PushAccountGateTest {
    private val me = "account-a"
    private val other = "account-b"

    @Test fun aPushForTheSignedInAccountIsActedOn() {
        for (type in listOf("fire", "escalate", "request", "sync")) {
            assertTrue(type, PushAccountGate.accepts(type, me, me, signedOut = false))
        }
    }

    @Test fun aPushForAnotherAccountIsIgnored() {
        // A phone signed in to a development account still registered with production.
        for (type in listOf("fire", "escalate", "request", "sync")) {
            assertFalse(type, PushAccountGate.accepts(type, other, me, signedOut = false))
        }
    }

    @Test fun nothingThatShowsIsActedOnAfterSignOut() {
        for (type in listOf("fire", "escalate", "request", "sync")) {
            assertFalse(type, PushAccountGate.accepts(type, me, "", signedOut = true))
            assertFalse(type, PushAccountGate.accepts(type, null, "", signedOut = true))
        }
    }

    @Test fun dismissalsAndSilencesAlwaysGetThrough() {
        for (type in listOf("dismiss", "silence")) {
            assertTrue(type, PushAccountGate.accepts(type, other, me, signedOut = false))
            assertTrue(type, PushAccountGate.accepts(type, other, "", signedOut = true))
        }
    }

    @Test fun anAccountIdOrAFreshSessionEndsTheSignedOutState() {
        assertTrue(PushAccountGate.signedInBy(accountId = me, authCookie = ""))
        // A cached page that sends no account id but has just signed in again.
        assertTrue(PushAccountGate.signedInBy(accountId = "", authCookie = "persistent_auth=new"))
        // A signed-out page mirrors neither, so the install stays signed out.
        assertFalse(PushAccountGate.signedInBy(accountId = "", authCookie = ""))
    }

    @Test fun aSideWithoutTheFieldStillDelivers() {
        // An older server sends no account; an older page never mirrored one.
        assertTrue(PushAccountGate.accepts("fire", null, me, signedOut = false))
        assertTrue(PushAccountGate.accepts("fire", me, "", signedOut = false))
    }
}

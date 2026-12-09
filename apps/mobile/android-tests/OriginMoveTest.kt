package ca.persistent.app.alarm

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class OriginMoveTest {
    @Test fun aValidCarryIsKeptAndAnythingElseDropped() {
        assertEquals("persistent-move=abc_-1", OriginMove.validCarry("persistent-move=abc_-1"))
        assertNull(OriginMove.validCarry(null))
        assertNull(OriginMove.validCarry(""))
        assertNull(OriginMove.validCarry("other=abc"))
        assertNull(OriginMove.validCarry("persistent-move=a b"))
        assertNull(OriginMove.validCarry("persistent-move=" + "a".repeat(8192)))
    }

    @Test fun theSessionSecretIsReadFromTheCookieHeader() {
        assertEquals("s3cr3t-_", OriginMove.sessionSecret("a=1; persistent_auth=s3cr3t-_; b=2"))
        assertNull(OriginMove.sessionSecret("a=1"))
        assertNull(OriginMove.sessionSecret(null))
        assertNull(OriginMove.sessionSecret("persistent_auth=bad value"))
        assertNull(OriginMove.sessionSecret("persistent_auth="))
    }

    @Test fun theCopiedCookieKeepsTheServersAttributes() {
        val cookie = OriginMove.cookieForTarget("abc")
        assertTrue(cookie.startsWith("persistent_auth=abc;"))
        for (attribute in listOf("Path=/", "Secure", "HttpOnly", "SameSite=Lax")) {
            assertTrue(attribute, cookie.contains(attribute))
        }
    }

    @Test fun onlyTheOriginalAddressMayMove() {
        assertTrue(OriginMove.isMovableFrom("https://persistent.dynamic-solutions.ca"))
        assertTrue(OriginMove.isMovableFrom("https://Persistent.dynamic-solutions.ca/"))
        assertFalse(OriginMove.isMovableFrom(LaunchOrigin.PUBLIC_ORIGIN))
        assertFalse(OriginMove.isMovableFrom("https://persistent.dynamic-solutions.ca.evil.example"))
        assertFalse(OriginMove.isMovableFrom("http://localhost:5173"))
        assertFalse(OriginMove.isMovableFrom(null))
    }
}

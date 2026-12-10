package dev.herenfor.epubreader

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AppUpdateSigningTest {
    @Test
    fun missingArchiveSigningInfoComparesLegacyCertificatesAfterRotation() {
        val current = arrayOf("rotated")
        val legacy = arrayOf("original")
        assertTrue(updateSignersMatch(null, null, legacy, current, legacy))
        assertFalse(updateSignersMatch(null, null, current, current, legacy))
        assertFalse(updateSignersMatch(null, null, null, current, legacy))
    }

    @Test
    fun modernDataRequiresCurrentSignerOrAuthorizedRotation() {
        val legacy = arrayOf("original")
        val current = arrayOf("rotated")
        assertTrue(updateSignersMatch(arrayOf("next"), arrayOf("original", "rotated", "next"), legacy, current, legacy))
        assertFalse(updateSignersMatch(arrayOf("other"), arrayOf("original", "other"), legacy, current, legacy))
    }

    @Test
    fun legacyMultiSignerComparisonRequiresTheWholeSet() {
        val signers = arrayOf("one", "two")
        assertTrue(updateSignersMatch(null, null, arrayOf("two", "one"), signers, signers))
        assertFalse(updateSignersMatch(null, null, arrayOf("one"), signers, signers))
    }
}

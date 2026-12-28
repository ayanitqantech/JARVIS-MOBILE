package com.ayanitqantech.jarvis;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class AppUpdateCertificateVerificationTest {

    private static final String VALID_DIGEST_A =
        "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    private static final String VALID_DIGEST_A_UPPER =
        "0123456789ABCDEF0123456789ABCDEF0123456789ABCDEF0123456789ABCDEF";
    private static final String VALID_DIGEST_B =
        "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210";

    @Test
    public void normalizeSha256Digest_acceptsValidHexAndNormalizesCaseAndWhitespace() {
        assertEquals(VALID_DIGEST_A, AppUpdatePlugin.normalizeSha256Digest(VALID_DIGEST_A));
        assertEquals(
            VALID_DIGEST_A,
            AppUpdatePlugin.normalizeSha256Digest("  " + VALID_DIGEST_A_UPPER + "\n")
        );
    }

    @Test
    public void normalizeSha256Digest_rejectsNullEmptyMalformedAndWrongLength() {
        assertEquals("", AppUpdatePlugin.normalizeSha256Digest(null));
        assertEquals("", AppUpdatePlugin.normalizeSha256Digest(""));
        assertEquals("", AppUpdatePlugin.normalizeSha256Digest("   "));
        // Too short (63 chars)
        assertEquals("", AppUpdatePlugin.normalizeSha256Digest(VALID_DIGEST_A.substring(0, 63)));
        // Too long (65 chars)
        assertEquals("", AppUpdatePlugin.normalizeSha256Digest(VALID_DIGEST_A + "0"));
        // Non-hex character
        assertEquals("", AppUpdatePlugin.normalizeSha256Digest("g" + VALID_DIGEST_A.substring(1)));
        // Colon-separated fingerprint is not a raw 64-char digest
        assertEquals("", AppUpdatePlugin.normalizeSha256Digest("01:23:45:67:89:ab"));
    }

    @Test
    public void doSigningCertificatesMatch_failsClosedOnMissingDigests() {
        assertFalse(AppUpdatePlugin.doSigningCertificatesMatch(null, null));
        assertFalse(AppUpdatePlugin.doSigningCertificatesMatch("", ""));
        assertFalse(AppUpdatePlugin.doSigningCertificatesMatch("", VALID_DIGEST_A));
        assertFalse(AppUpdatePlugin.doSigningCertificatesMatch(VALID_DIGEST_A, ""));
        assertFalse(AppUpdatePlugin.doSigningCertificatesMatch(null, VALID_DIGEST_A));
        assertFalse(AppUpdatePlugin.doSigningCertificatesMatch(VALID_DIGEST_A, null));
        assertFalse(AppUpdatePlugin.doSigningCertificatesMatch("   ", VALID_DIGEST_A));
    }

    @Test
    public void doSigningCertificatesMatch_failsClosedOnMalformedDigests() {
        assertFalse(AppUpdatePlugin.doSigningCertificatesMatch("invalid", VALID_DIGEST_A));
        assertFalse(AppUpdatePlugin.doSigningCertificatesMatch(VALID_DIGEST_A, "invalid"));
        assertFalse(AppUpdatePlugin.doSigningCertificatesMatch("short", "short"));
        assertFalse(
            AppUpdatePlugin.doSigningCertificatesMatch(
                VALID_DIGEST_A.substring(0, 63),
                VALID_DIGEST_A.substring(0, 63)
            )
        );
        assertFalse(
            AppUpdatePlugin.doSigningCertificatesMatch(
                "z" + VALID_DIGEST_A.substring(1),
                "z" + VALID_DIGEST_A.substring(1)
            )
        );
    }

    @Test
    public void doSigningCertificatesMatch_rejectsMismatchedValidDigests() {
        assertFalse(AppUpdatePlugin.doSigningCertificatesMatch(VALID_DIGEST_A, VALID_DIGEST_B));
        assertFalse(AppUpdatePlugin.doSigningCertificatesMatch(VALID_DIGEST_B, VALID_DIGEST_A));
    }

    @Test
    public void doSigningCertificatesMatch_acceptsOnlyMatchingValidDigests() {
        assertTrue(AppUpdatePlugin.doSigningCertificatesMatch(VALID_DIGEST_A, VALID_DIGEST_A));
        assertTrue(
            AppUpdatePlugin.doSigningCertificatesMatch(VALID_DIGEST_A, VALID_DIGEST_A_UPPER)
        );
        assertTrue(
            AppUpdatePlugin.doSigningCertificatesMatch(
                " " + VALID_DIGEST_A_UPPER + " ",
                VALID_DIGEST_A
            )
        );
    }
}

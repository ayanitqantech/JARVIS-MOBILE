import assert from "node:assert/strict";
import test from "node:test";
import { handleFirestoreError, OperationType } from "../src/services/firebaseClient";

test("Firestore diagnostics redact sensitive segments across normal, leading, trailing, and duplicate slashes", () => {
  const originalError = console.error;
  const logged: unknown[][] = [];
  console.error = (...args: unknown[]) => logged.push(args);
  try {
    const testPaths = [
      "users/uid_sensitive_123/uploads/alice@example.com",
      "/users/uid_sensitive_123/uploads/alice@example.com",
      "users/uid_sensitive_123/uploads/alice@example.com/",
      "//users//uid_sensitive_123//uploads//alice@example.com//",
    ];
    for (const inputPath of testPaths) {
      assert.throws(
        () =>
          handleFirestoreError(
            Object.assign(new Error("failed for alice@example.com token=eyJhbGciOi.test.secret"), {
              code: "permission-denied",
            }),
            OperationType.GET,
            inputPath
          ),
        (error: unknown) => {
          assert.ok(error instanceof Error);
          assert.equal(error.message.includes("alice@example.com"), false);
          assert.equal(error.message.includes("uid_sensitive_123"), false);
          assert.equal(error.message.includes("eyJhbGciOi"), false);
          const parsed = JSON.parse(error.message) as {
            error: string;
            path: string;
            authInfo: Record<string, unknown>;
          };
          assert.equal(parsed.error, "permission-denied");
          assert.equal(parsed.path, "users/[redacted]/uploads/[redacted]");
          assert.equal("userId" in parsed.authInfo, false);
          assert.equal("email" in parsed.authInfo, false);
          assert.equal("tenantId" in parsed.authInfo, false);
          assert.equal("providerInfo" in parsed.authInfo, false);
          return true;
        }
      );
    }
    const output = JSON.stringify(logged);
    assert.equal(output.includes("alice@example.com"), false);
    assert.equal(output.includes("uid_sensitive_123"), false);
    assert.equal(output.includes("eyJhbGciOi"), false);
    assert.match(output, /permission-denied/);
  } finally {
    console.error = originalError;
  }
});

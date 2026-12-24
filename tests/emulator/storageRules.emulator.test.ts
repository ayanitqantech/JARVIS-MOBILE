import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from "@firebase/rules-unit-testing";
import { getBytes, ref, uploadBytes } from "firebase/storage";

const PROJECT_ID = "demo-jarvis-rules";
const USER_A_UID = "uid_user_a";
const USER_B_UID = "uid_user_b";

function parseStorageEmulatorHost(): { host: string; port: number } {
  const raw = process.env.FIREBASE_STORAGE_EMULATOR_HOST || "127.0.0.1:9199";
  const lastColon = raw.lastIndexOf(":");
  if (lastColon <= 0) {
    return { host: "127.0.0.1", port: 9199 };
  }
  return {
    host: raw.slice(0, lastColon),
    port: Number(raw.slice(lastColon + 1)) || 9199,
  };
}

let testEnv: RulesTestEnvironment;

test.before(async () => {
  const { host, port } = parseStorageEmulatorHost();
  const rules = fs.readFileSync(path.resolve(process.cwd(), "storage.rules"), "utf8");
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    storage: { host, port, rules },
  });
});

test.after(async () => {
  await testEnv?.cleanup();
});

test("storage.rules allows owner reads for allowed extensions and denies cross-user, invalid extensions, and all client writes", async () => {
  const payload = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const adminStorage = ctx.storage();
    await uploadBytes(ref(adminStorage, `users/${USER_A_UID}/uploads/upl_ok1.png`), payload, {
      contentType: "image/png",
    });
    await uploadBytes(ref(adminStorage, `users/${USER_A_UID}/uploads/upl_bad.exe`), payload, {
      contentType: "application/octet-stream",
    });
  });

  const userA = testEnv.authenticatedContext(USER_A_UID).storage();
  const userB = testEnv.authenticatedContext(USER_B_UID).storage();
  const anon = testEnv.unauthenticatedContext().storage();

  // Owner can read own allowed upload
  const bytes = await assertSucceeds(
    getBytes(ref(userA, `users/${USER_A_UID}/uploads/upl_ok1.png`))
  );
  assert.equal(bytes.byteLength, payload.byteLength);

  // Owner cannot read disallowed extension
  await assertFails(getBytes(ref(userA, `users/${USER_A_UID}/uploads/upl_bad.exe`)));

  // Cross-user and unauthenticated reads denied
  await assertFails(getBytes(ref(userB, `users/${USER_A_UID}/uploads/upl_ok1.png`)));
  await assertFails(getBytes(ref(anon, `users/${USER_A_UID}/uploads/upl_ok1.png`)));

  // ALL direct client writes denied (uploads are strictly server-mediated)
  await assertFails(uploadBytes(ref(userA, `users/${USER_A_UID}/uploads/upl_new.png`), payload));
  await assertFails(uploadBytes(ref(userB, `users/${USER_A_UID}/uploads/upl_evil.png`), payload));
  await assertFails(uploadBytes(ref(anon, `users/${USER_A_UID}/uploads/upl_anon.png`), payload));
  await assertFails(uploadBytes(ref(userA, `other/path.png`), payload));
});

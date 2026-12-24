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
import {
  Timestamp,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from "firebase/firestore";

const PROJECT_ID = "demo-jarvis-rules";
const OWNER_UID = "sm5n8s1P24Q33sosr2tLVR0fEVv2";
const OWNER_EMAIL = "ajmainadil2000@gmail.com";
const OLD_OWNER_EMAIL = "ajmainadilyt2@gmail.com";

const SUPER_ADMIN_1_UID = "uid_super_admin_1";
const SUPER_ADMIN_2_UID = "uid_super_admin_2";
const INACTIVE_SUPER_ADMIN_UID = "uid_inactive_super_admin";
const ADMIN_UID = "uid_admin_1";
const MODERATOR_UID = "uid_moderator_1";
const USER_A_UID = "uid_user_a";
const USER_B_UID = "uid_user_b";
const UNVERIFIED_UID = "uid_unverified_user";
const ANON_UID = "uid_anon_guest";
const OLD_OWNER_UID = "uid_old_owner";
const WRONG_OWNER_UID = "uid_wrong_owner";
const NEW_TARGET_UID = "uid_new_target";

function parseEmulatorHost(): { host: string; port: number } {
  const raw = process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8080";
  const lastColon = raw.lastIndexOf(":");
  if (lastColon <= 0) {
    return { host: "127.0.0.1", port: 8080 };
  }
  return {
    host: raw.slice(0, lastColon),
    port: Number(raw.slice(lastColon + 1)) || 8080,
  };
}

function makeUserProfile(uid: string, email: string, ts: unknown = serverTimestamp()) {
  return {
    uid,
    email,
    displayName: "Test User",
    activeProvider: "groq",
    language: "en",
    personalization: "",
    voiceId: "george",
    autoSpeakInChat: false,
    saveChatHistory: true,
    appearanceTheme: "light",
    useRingEmblem: false,
    createdAt: ts,
    updatedAt: ts,
  };
}

function makeThread(ownerId: string, threadId: string, ts: unknown = serverTimestamp()) {
  return {
    id: threadId,
    ownerId,
    title: "Test Thread",
    createdAt: ts,
    updatedAt: ts,
  };
}

function makeMessage(
  ownerId: string,
  threadId: string,
  messageId: string,
  ts: unknown = serverTimestamp()
) {
  return {
    id: messageId,
    ownerId,
    threadId,
    role: "user",
    content: "Hello JARVIS",
    timestampLabel: "10:00 AM",
    createdAt: ts,
  };
}

function makeMemory(ownerId: string, memoryId: string, ts: unknown = serverTimestamp()) {
  return {
    id: memoryId,
    ownerId,
    category: "preference",
    content: "Prefers concise answers.",
    pinned: false,
    source: "explicit",
    updatedAtMs: 1_700_000_000_000,
    version: 1,
    createdAt: ts,
    updatedAt: ts,
  };
}

function makeDocumentMeta(ownerId: string, docId: string, ts: unknown = serverTimestamp()) {
  return {
    id: docId,
    ownerId,
    name: "notes.txt",
    mimeType: "text/plain",
    sizeBytes: 128,
    kind: "document",
    storageBackend: "local_only",
    retentionDays: 30,
    createdAtMs: 1_700_000_000_000,
    expiresAtMs: 1_702_592_000_000,
    updatedAtMs: 1_700_000_000_000,
    version: 1,
    cleanupStatus: "active",
    updatedAt: ts,
  };
}

function makeAdminRole(params: {
  uid: string;
  email: string;
  role: "super_admin" | "admin" | "moderator";
  active?: boolean;
  grantedBy: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}) {
  return {
    uid: params.uid,
    email: params.email,
    role: params.role,
    active: params.active ?? true,
    grantedBy: params.grantedBy,
    createdAt: params.createdAt ?? serverTimestamp(),
    updatedAt: params.updatedAt ?? serverTimestamp(),
  };
}

function makePublicConfig(updatedBy: string, ts: unknown = serverTimestamp()) {
  return {
    schemaVersion: 1,
    identity: {
      creator: "Ajmain Adil",
      founderAndCeo: "Ajmain Adil",
      company: "Ayan Itqan Tech",
      product: "JARVIS AI",
      project: "JARVIS Mobile",
      attribution: "Developed by Ayan Itqan Tech",
    },
    models: {
      defaultModel: "llama-3.3-70b-versatile",
      fallbackModel: "llama-3.1-8b-instant",
    },
    quotas: {
      user: {
        dailyRequests: 500,
        perChatRequests: 250,
        maxInputChars: 32000,
        maxOutputChars: 32000,
        dailyTotalChars: 2000000,
        cooldownMs: 500,
      },
    },
    maintenance: {
      enabled: false,
      message: "",
    },
    appUpdate: {
      latestVersion: "1.0.0",
      minSupportedVersion: "1.0.0",
      releaseNotes: "Initial release",
      downloadUrl: "https://github.com/ayanitqantech/JARVIS-MOBILE/releases/latest",
    },
    updatedAt: ts,
    updatedBy,
  };
}

function makeAdminSetting(settingId: string, updatedBy: string, ts: unknown = serverTimestamp()) {
  return {
    id: settingId,
    category: "routing",
    enabled: true,
    providerId: "groq",
    notes: "Primary route enabled",
    updatedAt: ts,
    updatedBy,
  };
}

let testEnv: RulesTestEnvironment;

test.before(async () => {
  const { host, port } = parseEmulatorHost();
  const rules = fs.readFileSync(path.resolve(process.cwd(), "firestore.rules"), "utf8");
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { host, port, rules },
  });
});

test.beforeEach(async () => {
  await testEnv.clearFirestore();
  const seedTs = Timestamp.fromMillis(1_700_000_000_000);
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(
      doc(db, "admin_roles", SUPER_ADMIN_1_UID),
      makeAdminRole({
        uid: SUPER_ADMIN_1_UID,
        email: "super1@example.com",
        role: "super_admin",
        grantedBy: OWNER_UID,
        createdAt: seedTs,
        updatedAt: seedTs,
      })
    );
    await setDoc(
      doc(db, "admin_roles", SUPER_ADMIN_2_UID),
      makeAdminRole({
        uid: SUPER_ADMIN_2_UID,
        email: "super2@example.com",
        role: "super_admin",
        grantedBy: OWNER_UID,
        createdAt: seedTs,
        updatedAt: seedTs,
      })
    );
    await setDoc(
      doc(db, "admin_roles", INACTIVE_SUPER_ADMIN_UID),
      makeAdminRole({
        uid: INACTIVE_SUPER_ADMIN_UID,
        email: "inactive-super@example.com",
        role: "super_admin",
        active: false,
        grantedBy: OWNER_UID,
        createdAt: seedTs,
        updatedAt: seedTs,
      })
    );
    await setDoc(
      doc(db, "admin_roles", ADMIN_UID),
      makeAdminRole({
        uid: ADMIN_UID,
        email: "admin1@example.com",
        role: "admin",
        grantedBy: SUPER_ADMIN_1_UID,
        createdAt: seedTs,
        updatedAt: seedTs,
      })
    );
    await setDoc(
      doc(db, "admin_roles", MODERATOR_UID),
      makeAdminRole({
        uid: MODERATOR_UID,
        email: "mod1@example.com",
        role: "moderator",
        grantedBy: SUPER_ADMIN_1_UID,
        createdAt: seedTs,
        updatedAt: seedTs,
      })
    );
    await setDoc(
      doc(db, "admin_roles", "uid_mixed_case_owner_email"),
      makeAdminRole({
        uid: "uid_mixed_case_owner_email",
        email: "AjmainAdil2000@gmail.com",
        role: "admin",
        grantedBy: OWNER_UID,
        createdAt: seedTs,
        updatedAt: seedTs,
      })
    );
    await setDoc(doc(db, "app_config", "public"), makePublicConfig(OWNER_UID, seedTs));
    await setDoc(doc(db, "admin_settings", "groq_route"), makeAdminSetting("groq_route", OWNER_UID, seedTs));
    await setDoc(doc(db, "users", USER_A_UID), makeUserProfile(USER_A_UID, "usera@example.com", seedTs));
    await setDoc(doc(db, "users", USER_B_UID), makeUserProfile(USER_B_UID, "userb@example.com", seedTs));
    await setDoc(doc(db, "users", USER_A_UID, "threads", "thread_a1"), makeThread(USER_A_UID, "thread_a1", seedTs));
    await setDoc(
      doc(db, "users", USER_A_UID, "threads", "thread_a1", "messages", "msg_a1"),
      makeMessage(USER_A_UID, "thread_a1", "msg_a1", seedTs)
    );
  });
});

test.after(async () => {
  await testEnv?.cleanup();
});

function ownerDb() {
  return testEnv
    .authenticatedContext(OWNER_UID, {
      email: OWNER_EMAIL,
      email_verified: true,
      firebase: { sign_in_provider: "google.com" },
    })
    .firestore();
}

function superAdminDb(uid = SUPER_ADMIN_1_UID, email = "super1@example.com") {
  return testEnv
    .authenticatedContext(uid, {
      email,
      email_verified: true,
      firebase: { sign_in_provider: "google.com" },
    })
    .firestore();
}

function adminDb() {
  return testEnv
    .authenticatedContext(ADMIN_UID, {
      email: "admin1@example.com",
      email_verified: true,
      firebase: { sign_in_provider: "google.com" },
    })
    .firestore();
}

function moderatorDb() {
  return testEnv
    .authenticatedContext(MODERATOR_UID, {
      email: "mod1@example.com",
      email_verified: true,
      firebase: { sign_in_provider: "google.com" },
    })
    .firestore();
}

function userDb(uid: string, email: string, emailVerified = true) {
  return testEnv
    .authenticatedContext(uid, {
      email,
      email_verified: emailVerified,
      firebase: { sign_in_provider: "password" },
    })
    .firestore();
}

function anonDb() {
  return testEnv
    .authenticatedContext(ANON_UID, { firebase: { sign_in_provider: "anonymous" } })
    .firestore();
}

test("default-deny blocks unknown collections and unauthenticated access", async () => {
  const unauth = testEnv.unauthenticatedContext().firestore();
  await assertFails(getDoc(doc(unauth, "unknown", "doc1")));
  await assertFails(setDoc(doc(unauth, "unknown", "doc1"), { a: 1 }));
  await assertFails(getDoc(doc(ownerDb(), "unknown", "doc1")));
  await assertFails(getDoc(doc(unauth, "users", USER_A_UID)));
  await assertFails(getDoc(doc(unauth, "app_config", "public")));
  await assertFails(getDoc(doc(unauth, "admin_roles", ADMIN_UID)));
  await assertFails(getDoc(doc(unauth, "admin_settings", "groq_route")));
});

test("normal, unverified, and anonymous users can manage only their own data and cannot cross-read others", async () => {
  const userA = userDb(USER_A_UID, "usera@example.com", true);
  const unverified = userDb(UNVERIFIED_UID, "unverified@example.com", false);
  const anon = anonDb();

  // Normal user reads own profile & thread, denied listing /users or reading user B
  await assertSucceeds(getDoc(doc(userA, "users", USER_A_UID)));
  await assertSucceeds(
    getDocs(query(collection(userA, "users", USER_A_UID, "threads"), where("ownerId", "==", USER_A_UID)))
  );
  await assertFails(getDocs(collection(userA, "users")));
  await assertFails(getDoc(doc(userA, "users", USER_B_UID)));
  await assertFails(getDoc(doc(userA, "users", USER_B_UID, "threads", "thread_b1")));
  await assertFails(
    setDoc(doc(userA, "users", USER_A_UID, "threads", "spoof_t"), makeThread(USER_B_UID, "spoof_t"))
  );

  // Unverified email/password user retains full own-data CRUD
  await assertSucceeds(setDoc(doc(unverified, "users", UNVERIFIED_UID), makeUserProfile(UNVERIFIED_UID, "unverified@example.com")));
  await assertSucceeds(setDoc(doc(unverified, "users", UNVERIFIED_UID, "threads", "t1"), makeThread(UNVERIFIED_UID, "t1")));
  await assertSucceeds(
    setDoc(
      doc(unverified, "users", UNVERIFIED_UID, "threads", "t1", "messages", "m1"),
      makeMessage(UNVERIFIED_UID, "t1", "m1")
    )
  );
  await assertSucceeds(setDoc(doc(unverified, "users", UNVERIFIED_UID, "memory", "mem1"), makeMemory(UNVERIFIED_UID, "mem1")));
  await assertSucceeds(
    setDoc(doc(unverified, "users", UNVERIFIED_UID, "documents", "doc1"), makeDocumentMeta(UNVERIFIED_UID, "doc1"))
  );
  await assertFails(getDoc(doc(unverified, "users", USER_A_UID)));
  await assertFails(
    setDoc(
      doc(unverified, "users", UNVERIFIED_UID, "documents", "bad_doc"),
      { ...makeDocumentMeta(UNVERIFIED_UID, "bad_doc"), storageBackend: "cloud" }
    )
  );
  // Messages are immutable (update denied)
  await assertFails(
    updateDoc(doc(unverified, "users", UNVERIFIED_UID, "threads", "t1", "messages", "m1"), { content: "tampered" })
  );

  // Anonymous user must use empty email and can access only own data
  await assertSucceeds(setDoc(doc(anon, "users", ANON_UID), makeUserProfile(ANON_UID, "")));
  await assertFails(setDoc(doc(anon, "users", ANON_UID), makeUserProfile(ANON_UID, "spoof@example.com")));
  await assertFails(getDoc(doc(anon, "users", USER_A_UID)));
  // Guest-to-email upgrade allowed once on same UID when non-anonymous
  const upgraded = userDb(ANON_UID, "upgraded@example.com", false);
  await assertSucceeds(
    updateDoc(doc(upgraded, "users", ANON_UID), {
      email: "upgraded@example.com",
      displayName: "Upgraded User",
      updatedAt: serverTimestamp(),
    })
  );
});

test("app_config/public read/write and admin_settings access follow intended role boundaries", async () => {
  const unauth = testEnv.unauthenticatedContext().firestore();
  const anon = anonDb();
  const unverified = userDb(UNVERIFIED_UID, "unverified@example.com", false);
  const userA = userDb(USER_A_UID, "usera@example.com", true);
  const mod = moderatorDb();
  const admin = adminDb();
  const owner = ownerDb();
  const unverifiedOwnerSpoof = userDb(OWNER_UID, OWNER_EMAIL, false);

  // Signed-in users (including anon, unverified, moderator) may read app_config/public only
  await assertFails(getDoc(doc(unauth, "app_config", "public")));
  await assertFails(getDocs(collection(owner, "app_config")));
  await assertSucceeds(getDoc(doc(anon, "app_config", "public")));
  await assertSucceeds(getDoc(doc(unverified, "app_config", "public")));
  await assertSucceeds(getDoc(doc(userA, "app_config", "public")));
  await assertSucceeds(getDoc(doc(mod, "app_config", "public")));

  // Only verified admin/super_admin/owner may write app_config/public (delete always denied)
  await assertFails(setDoc(doc(userA, "app_config", "public"), makePublicConfig(USER_A_UID)));
  await assertFails(setDoc(doc(unverified, "app_config", "public"), makePublicConfig(UNVERIFIED_UID)));
  await assertFails(setDoc(doc(mod, "app_config", "public"), makePublicConfig(MODERATOR_UID)));
  await assertFails(setDoc(doc(unverifiedOwnerSpoof, "app_config", "public"), makePublicConfig(OWNER_UID)));
  await assertSucceeds(setDoc(doc(admin, "app_config", "public"), makePublicConfig(ADMIN_UID)));
  await assertSucceeds(setDoc(doc(owner, "app_config", "public"), makePublicConfig(OWNER_UID)));
  await assertFails(deleteDoc(doc(owner, "app_config", "public")));
  await assertFails(setDoc(doc(owner, "app_config", "other"), makePublicConfig(OWNER_UID)));

  // Reject non-HTTPS downloadUrl in app_config/public
  const badCfg = makePublicConfig(OWNER_UID);
  badCfg.appUpdate.downloadUrl = "http://insecure.example.com/app.apk";
  await assertFails(setDoc(doc(owner, "app_config", "public"), badCfg));

  // admin_settings restricted to verified admin/super_admin/owner; delete denied
  await assertFails(getDoc(doc(userA, "admin_settings", "groq_route")));
  await assertFails(getDoc(doc(unverified, "admin_settings", "groq_route")));
  await assertFails(getDoc(doc(mod, "admin_settings", "groq_route")));
  await assertFails(getDoc(doc(unverifiedOwnerSpoof, "admin_settings", "groq_route")));
  await assertSucceeds(getDoc(doc(admin, "admin_settings", "groq_route")));
  await assertSucceeds(getDocs(collection(admin, "admin_settings")));
  await assertSucceeds(
    setDoc(doc(admin, "admin_settings", "gemini_route"), makeAdminSetting("gemini_route", ADMIN_UID))
  );
  await assertFails(deleteDoc(doc(owner, "admin_settings", "groq_route")));
});

test("Owner can manage all roles (super_admin, admin, moderator) and promote admin to super_admin, but cannot modify own role", async () => {
  const owner = ownerDb();

  // Create super_admin, admin, and moderator roles
  await assertSucceeds(
    setDoc(
      doc(owner, "admin_roles", NEW_TARGET_UID),
      makeAdminRole({ uid: NEW_TARGET_UID, email: "newsa@example.com", role: "super_admin", grantedBy: OWNER_UID })
    )
  );
  await assertSucceeds(
    setDoc(
      doc(owner, "admin_roles", "uid_owner_new_admin"),
      makeAdminRole({ uid: "uid_owner_new_admin", email: "newadmin@example.com", role: "admin", grantedBy: OWNER_UID })
    )
  );
  await assertSucceeds(
    setDoc(
      doc(owner, "admin_roles", "uid_owner_new_mod"),
      makeAdminRole({ uid: "uid_owner_new_mod", email: "newmod@example.com", role: "moderator", grantedBy: OWNER_UID })
    )
  );
  // Promote existing admin -> super_admin
  await assertSucceeds(
    updateDoc(doc(owner, "admin_roles", ADMIN_UID), {
      role: "super_admin",
      updatedAt: serverTimestamp(),
    })
  );
  // Demote super_admin -> admin
  await assertSucceeds(
    updateDoc(doc(owner, "admin_roles", NEW_TARGET_UID), {
      role: "admin",
      updatedAt: serverTimestamp(),
    })
  );
  // Deactivate existing super_admin
  await assertSucceeds(
    updateDoc(doc(owner, "admin_roles", SUPER_ADMIN_1_UID), {
      active: false,
      updatedAt: serverTimestamp(),
    })
  );
  // Delete another super_admin
  await assertSucceeds(deleteDoc(doc(owner, "admin_roles", SUPER_ADMIN_2_UID)));

  // Owner with mixed-case email claim still matches Owner UID + normalized email
  const mixedCaseOwner = testEnv
    .authenticatedContext(OWNER_UID, {
      email: "AjmainAdil2000@gmail.com",
      email_verified: true,
      firebase: { sign_in_provider: "google.com" },
    })
    .firestore();
  await assertSucceeds(
    updateDoc(doc(mixedCaseOwner, "admin_roles", "uid_owner_new_mod"), {
      active: false,
      updatedAt: serverTimestamp(),
    })
  );

  // Owner cannot modify or delete own role document
  await assertFails(
    setDoc(
      doc(owner, "admin_roles", OWNER_UID),
      makeAdminRole({ uid: OWNER_UID, email: OWNER_EMAIL, role: "super_admin", grantedBy: OWNER_UID })
    )
  );
  await assertFails(deleteDoc(doc(owner, "admin_roles", OWNER_UID)));
});

test("delegated super_admin can manage admin/moderator only and cannot touch super_admin, self, or Owner", async () => {
  const sa = superAdminDb(SUPER_ADMIN_1_UID);

  // Allowed: create, update/deactivate, promote mod<->admin, and delete admin/moderator
  await assertSucceeds(
    setDoc(
      doc(sa, "admin_roles", NEW_TARGET_UID),
      makeAdminRole({ uid: NEW_TARGET_UID, email: "newmod@example.com", role: "moderator", grantedBy: SUPER_ADMIN_1_UID })
    )
  );
  await assertSucceeds(
    updateDoc(doc(sa, "admin_roles", NEW_TARGET_UID), {
      role: "admin",
      updatedAt: serverTimestamp(),
    })
  );
  await assertSucceeds(
    updateDoc(doc(sa, "admin_roles", ADMIN_UID), {
      active: false,
      updatedAt: serverTimestamp(),
    })
  );
  await assertSucceeds(deleteDoc(doc(sa, "admin_roles", MODERATOR_UID)));

  // Denied: create super_admin
  await assertFails(
    setDoc(
      doc(sa, "admin_roles", "uid_try_sa"),
      makeAdminRole({ uid: "uid_try_sa", email: "trysa@example.com", role: "super_admin", grantedBy: SUPER_ADMIN_1_UID })
    )
  );
  // Denied: promote admin to super_admin
  await assertFails(
    updateDoc(doc(sa, "admin_roles", ADMIN_UID), {
      role: "super_admin",
      updatedAt: serverTimestamp(),
    })
  );
  // Denied: demote, deactivate, or delete another super_admin
  await assertFails(
    updateDoc(doc(sa, "admin_roles", SUPER_ADMIN_2_UID), {
      role: "admin",
      updatedAt: serverTimestamp(),
    })
  );
  await assertFails(
    updateDoc(doc(sa, "admin_roles", SUPER_ADMIN_2_UID), {
      active: false,
      updatedAt: serverTimestamp(),
    })
  );
  await assertFails(deleteDoc(doc(sa, "admin_roles", SUPER_ADMIN_2_UID)));

  // Denied: self-modification or self-deletion
  await assertFails(
    updateDoc(doc(sa, "admin_roles", SUPER_ADMIN_1_UID), {
      active: false,
      updatedAt: serverTimestamp(),
    })
  );
  await assertFails(deleteDoc(doc(sa, "admin_roles", SUPER_ADMIN_1_UID)));

  // Denied: create, update, or delete Owner UID role doc (even with different email or moderator role)
  await assertFails(
    setDoc(
      doc(sa, "admin_roles", OWNER_UID),
      makeAdminRole({ uid: OWNER_UID, email: "other@example.com", role: "moderator", grantedBy: SUPER_ADMIN_1_UID })
    )
  );
  await assertFails(
    setDoc(
      doc(sa, "admin_roles", "uid_spoof_owner_email"),
      makeAdminRole({ uid: "uid_spoof_owner_email", email: OWNER_EMAIL, role: "admin", grantedBy: SUPER_ADMIN_1_UID })
    )
  );
  // Denied: mixed-case Owner email variations on create, update, and delete
  await assertFails(
    setDoc(
      doc(sa, "admin_roles", "uid_spoof_owner_mixed"),
      makeAdminRole({ uid: "uid_spoof_owner_mixed", email: "AjmainAdil2000@gmail.com", role: "admin", grantedBy: SUPER_ADMIN_1_UID })
    )
  );
  await assertFails(
    setDoc(
      doc(sa, "admin_roles", "uid_spoof_owner_upper"),
      makeAdminRole({ uid: "uid_spoof_owner_upper", email: "AJMAINADIL2000@GMAIL.COM", role: "moderator", grantedBy: SUPER_ADMIN_1_UID })
    )
  );
  await assertFails(
    updateDoc(doc(sa, "admin_roles", "uid_mixed_case_owner_email"), {
      active: false,
      updatedAt: serverTimestamp(),
    })
  );
  await assertFails(deleteDoc(doc(sa, "admin_roles", "uid_mixed_case_owner_email")));

  // Denied: immutable field mutation (email / grantedBy)
  await assertFails(
    updateDoc(doc(sa, "admin_roles", ADMIN_UID), {
      email: "changed@example.com",
      updatedAt: serverTimestamp(),
    })
  );
  await assertFails(
    updateDoc(doc(sa, "admin_roles", ADMIN_UID), {
      grantedBy: OWNER_UID,
      updatedAt: serverTimestamp(),
    })
  );
});

test("admin, moderator, inactive super_admin, old Owner, wrong Owner UID, and unverified Owner cannot escalate or mutate admin_roles", async () => {
  const admin = adminDb();
  const mod = moderatorDb();
  const inactiveSa = superAdminDb(INACTIVE_SUPER_ADMIN_UID, "inactive-super@example.com");
  const oldOwner = userDb(OLD_OWNER_UID, OLD_OWNER_EMAIL, true);
  const wrongOwnerUid = userDb(WRONG_OWNER_UID, OWNER_EMAIL, true);
  const unverifiedOwner = userDb(OWNER_UID, OWNER_EMAIL, false);
  const userA = userDb(USER_A_UID, "usera@example.com", true);

  // Ordinary admin can read/list admin_roles, but CANNOT create, update, or delete any role
  await assertSucceeds(getDoc(doc(admin, "admin_roles", ADMIN_UID)));
  await assertSucceeds(getDocs(collection(admin, "admin_roles")));
  await assertFails(
    setDoc(
      doc(admin, "admin_roles", NEW_TARGET_UID),
      makeAdminRole({ uid: NEW_TARGET_UID, email: "x@example.com", role: "admin", grantedBy: ADMIN_UID })
    )
  );
  await assertFails(
    updateDoc(doc(admin, "admin_roles", ADMIN_UID), { role: "super_admin", updatedAt: serverTimestamp() })
  );
  await assertFails(deleteDoc(doc(admin, "admin_roles", MODERATOR_UID)));

  // Moderator can read ONLY own role doc, cannot list or mutate
  await assertSucceeds(getDoc(doc(mod, "admin_roles", MODERATOR_UID)));
  await assertFails(getDoc(doc(mod, "admin_roles", ADMIN_UID)));
  await assertFails(getDocs(collection(mod, "admin_roles")));
  await assertFails(
    setDoc(
      doc(mod, "admin_roles", NEW_TARGET_UID),
      makeAdminRole({ uid: NEW_TARGET_UID, email: "x@example.com", role: "admin", grantedBy: MODERATOR_UID })
    )
  );

  // Normal user cannot list or read other users' role docs
  await assertFails(getDoc(doc(userA, "admin_roles", ADMIN_UID)));
  await assertFails(getDocs(collection(userA, "admin_roles")));

  // Inactive super_admin, old Owner email, wrong UID with Owner email, and unverified Owner are all denied
  for (const [label, db, actorUid] of [
    ["inactive super_admin", inactiveSa, INACTIVE_SUPER_ADMIN_UID],
    ["old Owner email", oldOwner, OLD_OWNER_UID],
    ["wrong UID with Owner email", wrongOwnerUid, WRONG_OWNER_UID],
    ["unverified Owner", unverifiedOwner, OWNER_UID],
  ] as const) {
    await assertFails(getDocs(collection(db, "admin_roles")));
    await assertFails(getDoc(doc(db, "admin_settings", "groq_route")));
    await assertFails(
      setDoc(
        doc(db, "admin_roles", NEW_TARGET_UID),
        makeAdminRole({ uid: NEW_TARGET_UID, email: `${actorUid}@example.com`, role: "super_admin", grantedBy: actorUid })
      )
    );
    assert.ok(label);
  }
});

test("Phase 2 server-mediated user subcollections allow owner reads only and deny all client writes", async () => {
  const userSubcollections: Array<{ col: string; docId: string; ownerField?: string; listAllowed: boolean }> = [
    { col: "quota_daily", docId: "2026-06-10", ownerField: "uid", listAllowed: true },
    { col: "quota_monthly", docId: "2026-06", ownerField: "uid", listAllowed: true },
    { col: "quota_rate", docId: "sliding_window", listAllowed: false },
    { col: "quota_reservations", docId: "qres_1", ownerField: "uid", listAllowed: true },
    { col: "usage_ledger", docId: "led_1", ownerField: "uid", listAllowed: true },
    { col: "reward_sessions", docId: "rses_1", ownerField: "uid", listAllowed: true },
    { col: "reward_history", docId: "rhist_1", ownerField: "uid", listAllowed: true },
    { col: "reward_state", docId: "summary", listAllowed: false },
    { col: "uploads", docId: "upl_1", ownerField: "ownerUid", listAllowed: true },
    { col: "devices", docId: "dev_1", ownerField: "uid", listAllowed: true },
    { col: "notification_prefs", docId: "settings", listAllowed: false },
    { col: "notifications", docId: "ntf_1", ownerField: "uid", listAllowed: true },
  ];

  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    for (const item of userSubcollections) {
      const payload: Record<string, unknown> = { ok: true };
      if (item.ownerField) payload[item.ownerField] = USER_A_UID;
      await setDoc(doc(db, "users", USER_A_UID, item.col, item.docId), payload);
    }
    await setDoc(doc(db, "platform_config", "v2"), { schemaVersion: 2 });
    await setDoc(doc(db, "reward_transactions", "tx_1"), { uid: USER_A_UID });
    await setDoc(doc(db, "notification_targets", USER_A_UID), { hasActiveDevices: true });
  });

  const userA = userDb(USER_A_UID, "usera@example.com", true);
  const userB = userDb(USER_B_UID, "userb@example.com", true);
  const owner = ownerDb();

  for (const item of userSubcollections) {
    // Owner can get own doc; another user and even Owner (non-self) cannot
    await assertSucceeds(getDoc(doc(userA, "users", USER_A_UID, item.col, item.docId)));
    await assertFails(getDoc(doc(userB, "users", USER_A_UID, item.col, item.docId)));
    await assertFails(getDoc(doc(owner, "users", USER_A_UID, item.col, item.docId)));

    // List follows exact rule (owner-filtered where allowed, denied otherwise)
    if (item.listAllowed && item.ownerField) {
      await assertSucceeds(
        getDocs(
          query(
            collection(userA, "users", USER_A_UID, item.col),
            where(item.ownerField, "==", USER_A_UID)
          )
        )
      );
      await assertFails(
        getDocs(
          query(
            collection(userB, "users", USER_A_UID, item.col),
            where(item.ownerField, "==", USER_A_UID)
          )
        )
      );
    } else {
      await assertFails(getDocs(collection(userA, "users", USER_A_UID, item.col)));
    }

    // Zero client writes even by owner or verified Owner account
    await assertFails(setDoc(doc(userA, "users", USER_A_UID, item.col, item.docId), { tampered: true }));
    await assertFails(setDoc(doc(owner, "users", USER_A_UID, item.col, item.docId), { tampered: true }));
  }

  // Internal backend-only collections deny BOTH reads and writes for everyone including Owner
  for (const [colName, docId] of [
    ["platform_config", "v2"],
    ["reward_transactions", "tx_1"],
    ["notification_targets", USER_A_UID],
  ] as const) {
    await assertFails(getDoc(doc(userA, colName, docId)));
    await assertFails(getDoc(doc(owner, colName, docId)));
    await assertFails(setDoc(doc(owner, colName, docId), { tampered: true }));
  }
});

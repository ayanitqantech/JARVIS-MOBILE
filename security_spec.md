# JARVIS Firestore Security Specification

## Data Invariants
1. A `UserProfile` document at `/users/{userId}` can only be read, created, or updated by the owning authenticated user (`request.auth != null && request.auth.uid == userId`), whether anonymous guest, Google Sign-In, or email/password. Admin privileges (`app_config` writes, `admin_roles`, `admin_settings`) strictly require verified email (`request.auth.token.email_verified == true`).
2. An anonymous guest profile must have `email == ''`, and cannot spoof an email address.
3. A non-anonymous user profile must have `email == request.auth.token.email`. During a guest-to-account upgrade (same `uid`), `email` may transition once from `''` to `request.auth.token.email`.
4. A `ChatThread` at `/users/{userId}/threads/{threadId}` must have `ownerId == userId == request.auth.uid`, and can only be accessed by that authenticated owner.
5. A `ChatMessage` at `/users/{userId}/threads/{threadId}/messages/{messageId}` must reference an existing parent thread owned by `request.auth.uid` and carry matching `ownerId` and `threadId`.
6. Unauthenticated callers cannot read or write any user profile, preference, thread, or message. Unverified email/password accounts cannot access admin-only endpoints or write `app_config`/`admin_roles`/`admin_settings`.
7. `createdAt` and `updatedAt` timestamps must equal `request.time`.

## Adversarial Test Cases ("Dirty Dozen")
1. Unauthenticated read on `/users/{uid}` -> PERMISSION_DENIED
2. Unverified email/password (`sign_in_provider: 'password'`, `email_verified: false`) write on `/app_config/public` or `/admin_settings/*` -> PERMISSION_DENIED
3. Anonymous guest attempting to read another user's `/users/{otherUid}` -> PERMISSION_DENIED
4. Anonymous guest attempting to list `/users/{otherUid}/threads` -> PERMISSION_DENIED
5. Anonymous guest attempting to spoof a non-empty `email` on `UserProfile` create/update -> PERMISSION_DENIED
6. Identity spoofing on thread create (`ownerId: uidB` while signed in as guest `uidA`) -> PERMISSION_DENIED
7. Shadow/ghost field injection (`isAdmin: true`) on `UserProfile` create -> PERMISSION_DENIED
8. Oversized ID injection (>128 chars or invalid chars) on `threadId` -> PERMISSION_DENIED
9. Client-forged `createdAt` timestamp (`createdAt != request.time`) -> PERMISSION_DENIED
10. Mutating immutable `uid` or `createdAt` during `UserProfile` update -> PERMISSION_DENIED
11. Invalid `activeProvider` enum (`"other"`) or >16000 char `content` in `ChatMessage` -> PERMISSION_DENIED
12. Orphaned `ChatMessage` create where parent thread does not exist -> PERMISSION_DENIED

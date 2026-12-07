# DIYNOSK Firestore Security Specification

## 1. Data Invariants
1. Every synced library document lives exclusively at `/users/{userId}` where `userId` matches `^[a-zA-Z0-9_\-]+$` (<= 128 chars) and strictly equals `request.auth.uid`.
2. Unauthenticated or unverified-email requests (`request.auth.token.email_verified != true`) cannot read, create, update, or delete any document.
3. Collection listing (`allow list`) on `/users` is strictly denied so no user can enumerate other users.
4. `ownerId` and `createdAt` are immutable after creation; `createdAt` (on create) and `updatedAt` (on create & update) must equal `request.time`.
5. No unbounded lists or ghost keys: `watching`, `later`, `favorites`, and `history` are bounded to `<= 500` strings; `continueProgress <= 200`, `watchedEpisodes <= 300`, `titleCache <= 500`, optional `ratings <= 500`, optional `customLists <= 30` (each <= 250 title strings); `keys().hasOnly(...)` and `affectedKeys().hasOnly(...)` reject all extra fields.

## 2. Adversarial "Dirty Dozen" Payloads (All Must Yield `PERMISSION_DENIED`)
1. Unauthenticated read of `/users/userA`.
2. Authenticated read of `/users/userB` when `request.auth.uid == 'userA'`.
3. Collection `list` query on `/users` even when signed in.
4. Unverified email user (`email_verified: false`) writing `/users/userA`.
5. Identity spoofing on create: `ownerId: 'userB'` while `request.auth.uid == 'userA'`.
6. Ghost/shadow field injection on create: `{ ..., isAdmin: true }`.
7. Client-forged timestamp on create/update (`createdAt: new Date(0)` instead of `serverTimestamp()`).
8. Path poisoning: document ID longer than 128 characters or containing invalid symbols (`user$bad`).
9. Mutating `ownerId` or `createdAt` during an update.
10. Injecting non-string or oversized (>300 chars) elements into `watching` / `later` / `favorites` / `history`.
11. Resource exhaustion: `watching` list > 500 items or `continueProgress` map > 200 entries.
12. Shadow update adding an unallowed field `role: 'admin'` alongside `updatedAt`.

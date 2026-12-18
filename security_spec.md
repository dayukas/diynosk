# DIYNOSK Firestore Security Specification

## 1. Data Invariants
1. Every synced library document lives exclusively at `/users/{userId}` where `userId` matches `^[a-zA-Z0-9_\-]+$` (<= 128 chars) and strictly equals `request.auth.uid` for writes, while verified owners (`fykemy7685@gmail.com`, `yukasyanas@gmail.com`) and the authorized Waifu Hub helper (`mohssineazerty174@gmail.com`) may read/list summary metrics (`hasDashboardAccess()`).
2. Unauthenticated or unverified-email requests (`request.auth.token.email_verified != true`) cannot read, create, update, or delete any `/users/{userId}` document.
3. Collection listing (`allow list`) on `/users`, `/site_visits`, `/site_events`, and `/site_config` is strictly restricted to verified dashboard members (`hasDashboardAccess()`).
4. `ownerId` and `createdAt` on `/users/{userId}` are immutable after creation; `createdAt` (on create) and `updatedAt` (on create & update) must equal `request.time`.
5. No unbounded lists or ghost keys: `watching`, `later`, `favorites`, and `history` are bounded to `<= 500` strings; `continueProgress <= 200`, `watchedEpisodes <= 300`, `titleCache <= 500`, optional `ratings <= 500`, optional `customLists <= 30` (each <= 250 title strings); `keys().hasOnly(...)` and `affectedKeys().hasOnly(...)` reject all extra fields.
6. Visitor telemetry records at `/site_visits/{visitId}` and `/site_events/{eventId}` are write-once (`allow update: if false`), contain zero PII, strictly match `dateKey` (`^\d{4}-\d{2}-\d{2}$`), bounded string lengths, and `createdAt == request.time`; reads (`get`, `list`) and deletes are strictly restricted to `hasDashboardAccess()`.
7. Live site configuration at `/site_config/settings` is readable only by document ID `'settings'` (`allow get` on that single non-PII doc), while `list`, `create`, `update`, and `delete` are strictly restricted to `hasDashboardAccess()`.
8. Durable WitAnime stream/slug cache entries at `/witanime_cache/{cacheId}` contain zero PII, allow single-document `get` only for valid deterministic keys (`^(?:ep|slug)_[a-z0-9][a-z0-9_-]{0,118}$`), strictly forbid `a4u--` / `risto--` / `myseed--` / `aflaam--` / `cimaclub--` and `animee4up.com`, enforce bounded HTTPS iframe lists and `witanime.site` watch URLs, and allow `list`, `create`, `update`, and `delete` exclusively to `hasDashboardAccess()`.

## 2. Adversarial "Dirty Dozen" Payloads (All Must Yield `PERMISSION_DENIED`)
1. Unauthenticated read (`get` or `list`) of `/users/userA`.
2. Authenticated non-owner read (`get` or `list`) of `/users/userB` when `request.auth.uid == 'userA'`.
3. Non-owner `list` query on `/site_visits` or `/site_events` (including unverified email matching an owner address).
4. Unverified email user (`email_verified: false`) writing `/users/userA` or `/site_config/settings`.
5. Identity spoofing on create: `ownerId: 'userB'` while `request.auth.uid == 'userA'`.
6. Ghost/shadow field injection on create: `{ ..., isAdmin: true }` on `/users/userA` or `/site_visits/v1`.
7. Client-forged timestamp on create/update (`createdAt: new Date(0)` instead of `serverTimestamp()`).
8. Path poisoning: document ID longer than 128 characters or containing invalid symbols (`user$bad`, `visit$bad`).
9. Mutating `ownerId` or `createdAt` during an update, or attempting any `update` on immutable `/site_visits/{visitId}` or `/site_events/{eventId}`.
10. Injecting non-string or oversized (>300 chars) elements into `watching` / `later` / `favorites` / `history`, or oversized `entryPath` / `mediaTitle` into `/site_visits` / `/site_events`.
11. Resource exhaustion: `watching` list > 500 items, `continueProgress` map > 200 entries, or `disabledServers` > 15 items.
12. Non-owner attempting to create/update/delete `/site_config/settings` or spoof `email` without `email_verified == true`.

# Sketchy Tracker Firestore Security Specification

## 1. Data Invariants
1. Every document in `/users/{userId}` and its subcollections (`profiles`, `sightings`, `locationHistory`, `settings`) is strictly owned by `request.auth.uid == userId` with verified email (`request.auth.token.email_verified == true`).
2. No cross-user reads, writes, or list queries are permitted on any path.
3. Subcollection writes require the parent `/users/{userId}` root document to exist (`existsAfter`), preventing orphaned records.
4. `ownerId` and `createdAt` are immutable after creation; `createdAt` (on create) and `updatedAt` (on create and update) must match `request.time`.
5. Every string (including compressed JPEG `thumbnailDataUrl <= 90000` bytes) and array has strict `.size()` upper bounds, and document keys are strictly constrained with `hasAll` + `hasOnly` + `affectedKeys().hasOnly(...)`.

## 2. Dirty Dozen Attack Payloads (Expected: PERMISSION_DENIED)
1. Unauthenticated read or write on `/users/uid1/sightings/s1`.
2. Authenticated user `uid2` reading `/users/uid1/profiles/p1` or `/users/uid1`.
3. Authenticated user `uid2` listing `/users/uid1/sightings` (even with matching query).
4. User `uid1` creating a profile under `/users/uid1/profiles/p1` with `ownerId: "uid2"` (identity spoofing).
5. User `uid1` updating a profile and changing `ownerId` or `createdAt` (immutable field tampering).
6. User `uid1` writing a sighting with an unverified email token (`email_verified: false`).
7. User `uid1` writing a sighting with a ghost field `isAdmin: true` (shadow update).
8. User `uid1` writing a `thumbnailDataUrl` > 90,000 chars (payload exhaustion).
9. User `uid1` writing a `plateVariants` list > 20 items or non-string first item.
10. User `uid1` writing an invalid document ID containing slashes or > 128 chars.
11. User `uid1` forging `createdAt` or `updatedAt` to a past timestamp instead of `request.time`.
12. User `uid1` writing a subcollection document when `/users/uid1` does not exist.

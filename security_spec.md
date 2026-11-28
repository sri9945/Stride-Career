# Stride Firestore Security Specification (Phase 0 TDD)

## 1. Data Invariants
1. Every document in `/users/{userId}` and its subcollections (`resumes`, `applications`, `notes`, `deadlines`) belongs strictly to the authenticated owner (`request.auth.uid == userId`) with a verified email (`request.auth.token.email_verified == true`).
2. PII (`email`, `phone`, personal resume details) is strictly isolated: no cross-user `get` or `list` is ever allowed.
3. All document IDs (`userId`, `resumeId`, `applicationId`, `noteId`, `deadlineId`) must match `^[a-zA-Z0-9_\-]+$` and length `<= 128`.
4. All `create` operations must enforce exact required/allowed keys (`hasAll` + `hasOnly`), exact server timestamps (`createdAt == request.time && updatedAt == request.time`), and `ownerId == request.auth.uid`.
5. All `update` operations must wrap logic in `isValid[Entity](incoming())`, enforce immutable `ownerId` and `createdAt`, validate `updatedAt == request.time`, and restrict mutated keys via `affectedKeys().hasOnly(...)`.
6. Applications reaching terminal states (`offer` or `rejected`) lock core fields against unauthorized tampering unless explicitly re-opened only on `feedbackNotes` and `updatedAt`.

## 2. The "Dirty Dozen" Adversarial Payloads (Must All Return PERMISSION_DENIED)
1. **Unauthenticated Read**: Anonymous read of `/users/alice/resumes/r1`.
2. **Cross-User PII Snooping**: Authenticated user `bob` reading `/users/alice` or `/users/alice/applications/app1`.
3. **Unverified Email Write**: Authenticated user with `email_verified: false` attempting to create `/users/bob/notes/n1`.
4. **Identity Spoofing on Create**: User `alice` creating `/users/alice/applications/app1` with `ownerId: "bob"`.
5. **Shadow Ghost Field Injection**: User `alice` creating `/users/alice` with unexpected field `isAdmin: true`.
6. **Client Timestamp Forgery**: User `alice` creating `/users/alice/notes/n1` with client-supplied `createdAt` not equal to `request.time`.
7. **ID Poisoning**: Creating `/users/alice/notes/bad..id$%20` with invalid characters or >128 chars.
8. **Denial-of-Wallet String Overflow**: Creating `/users/alice/notes/n1` with `body` > 8000 characters.
9. **Array Bomb**: Creating `/users/alice` with `skills` array exceeding 40 items or containing non-string element at index 0.
10. **Immutable Field Mutation**: Updating `/users/alice/applications/app1` to change `createdAt` or `ownerId`.
11. **Value Poisoning on Update**: Updating `/users/alice/applications/app1` `status` to `"hacked_status"` outside allowed enum.
12. **Terminal State Bypass**: Attempting to overwrite `company` or `roleTitle` on an application whose existing `status` is `"rejected"` or `"offer"`.

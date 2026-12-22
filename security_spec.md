# Firestore Security Specification (Phase 0 TDD)

## 1. Data Invariants
1. No unauthenticated or unverified user (`email_verified != true`) may read or write any business collection (`/admins`, `/clients`, `/orders`, `/researchPapers`).
2. PII fields (`phone`, `fullName`, `registeredAt`) in `/clients/{clientId}` and `/orders/{orderId}` (and full papers in `/researchPapers/{orderId}`) are strictly restricted on both `get` and `list` to either an authorized Admin (`isAdmin()`) or the owning authenticated user (`resource.data.ownerUid == request.auth.uid`).
3. Role self-escalation is impossible: non-admin users cannot create or modify `/admins/{uid}`, and cannot write `role: 'ADMIN'` into `/clients/{clientId}`.
4. Document IDs must strictly satisfy `^[a-zA-Z0-9_-]+$` (`<= 128` chars) to block path-poisoning attacks.
5. Every string has explicit `.size()` bounds; array fields (`questions`, `participants`) are strictly capped at `<= 5` items with element validation; no arbitrary shadow keys are permitted (`keys().hasAll(...) && keys().hasOnly(...)`).
6. `createdAt`, `orderId`, and `ownerUid` are immutable after creation; `createdAt == request.time` on create and `updatedAt == request.time` on update.
7. Terminal order state (`COMPLETED`) is locked against non-admin mutations; `/orders/{orderId}` accepts `orderKind in ['SINGLE', 'PACKAGE', 'PPTX']` with strict `sourceType` and `slideCount` (11–15) bounds; `/researchPapers/{orderId}` requires an existing or batch-created parent `/orders/{orderId}` (`exists || existsAfter`); deletes are denied everywhere (`allow delete: if false`).
8. `/researchJobs/{orderId}` contains internal AI model selection, EGP cost, budget alerts, batch progress, and error telemetry; access (`get`, `list`, `create`, `update`) is strictly restricted to Admins (`isAdmin()`), `orderId` and `createdAt` are immutable, `completedBatches` is capped at `<= 3` items, `currentBatch` is bounded `1..3`, and deletes are denied (`allow delete: if false`).

## 2. Adversarial "Dirty Dozen" Payloads (Expected: PERMISSION_DENIED)
1. Unauthenticated read/list on `/clients`, `/orders`, or `/researchPapers`.
2. Verified student (`uid: "u1"`) trying `get` or `list` on `/clients` or `/researchPapers` belonging to `"u2"`.
3. Verified student (`uid: "u1"`) writing `/admins/u1` to escalate privileges.
4. Verified student creating `/clients/c1` with `role: "ADMIN"`.
5. Verified student creating `/clients/c1` with `ownerUid: "someoneElse"`.
6. Verified student injecting a shadow field (`isVerified: true`) into `/orders/o1` or `/researchPapers/o1`.
7. Attacker using an oversized/invalid document ID (`"bad/id..."` or 200-char string).
8. Attacker passing a 5,000-character string in `researchTitle` (exceeding 300-char max) or > 5 items in `questions`/`participants`.
9. Attacker creating `/researchPapers/orphan_id` with no matching parent `/orders/orphan_id` or forged `createdAt != request.time`.
10. Unverified email (`email_verified: false`) matching admin email attempting access.
11. Student attempting `update` on `/orders/o1` or `/researchPapers/o1` to flip `status` or alter generated research content.
12. Any user attempting `delete` on `/clients/{clientId}`, `/orders/{orderId}`, `/researchPapers/{orderId}`, or `/researchJobs/{orderId}`.
13. Verified student attempting `get`, `list`, `create`, or `update` on `/researchJobs/{orderId}` to read or tamper with AI job telemetry.

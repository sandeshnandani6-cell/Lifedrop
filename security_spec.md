# Security Specification — Vitalis Blood Network

## 1. Data Invariants
1. **Identity Integrity**: Every user-owned document (`users/{userId}`, `donors/{donorId}`, `donors/{donorId}/private/contact`) enforces `uid == request.auth.uid` and path ID equality (`userId == request.auth.uid`).
2. **PII Isolation**: User email/phone (`users/{userId}`) and donor private contact (`donors/{donorId}/private/contact`) are readable only by the document owner or a verified admin. Donor directory documents (`donors/{donorId}`) never contain email or phone fields.
3. **Blood Bank Ownership**: Only the verified `ownerUid` of a `bloodBanks/{bankId}` document (or an admin) can modify its inventory units or hospital metadata. All 8 blood groups (`A+`, `A-`, `B+`, `B-`, `AB+`, `AB-`, `O+`, `O-`) must be integers in `[0, 9999]`.
4. **Relational Integrity on Donations & Alert Responses**:
   - A `donations/{donationId}` record cannot exist without a valid existing parent `/bloodBanks/{hospitalBankId}`, and `hospitalOwnerUid` must match that blood bank's `ownerUid`.
   - Only the `hospitalOwnerUid` (or admin) can transition a donation from `pending` to `verified` (with non-empty `certificateId`) or `rejected`. Donors can only create `pending` records with empty `certificateId`.
   - Once a donation reaches `verified` or `rejected`, terminal state locking prevents further client mutations (unless admin).
   - An `emergencyAlerts/{alertId}/responses/{donorId}` document requires parent `/emergencyAlerts/{alertId}` to exist and have `status == 'active'`, and `alertCreatorUid` must match the parent's `creatorUid`.
5. **Temporal Integrity**: `createdAt` and `updatedAt` must strictly equal `request.time`; `createdAt` is immutable on update.
6. **Secure List Queries**: Every `allow list` rule evaluates `resource.data` directly (e.g. `isActive == true`, `isAvailable == true && healthEligible == true`, `status == 'active'`, or ownership equality) with zero `get()`/`exists()` calls inside `allow list`.

## 2. The "Dirty Dozen" Adversarial Payloads
1. **Shadow Field Injection on User Create**: Creating `/users/{uid}` with an extra `"isAdmin": true` ghost field -> `PERMISSION_DENIED` (`hasOnly` check).
2. **Role Privilege Escalation**: Creating `/users/{uid}` with `"role": "admin"` -> `PERMISSION_DENIED` (enum check `['patient', 'donor', 'hospital']`).
3. **Cross-User PII Read**: Authenticated User B attempting `get(/users/{userA})` or `get(/donors/{userA}/private/contact)` -> `PERMISSION_DENIED`.
4. **Unverified Email Write**: Authenticated token with `email_verified: false` attempting to create a donor profile -> `PERMISSION_DENIED`.
5. **Self-Certifying Fake Donation**: Donor creating `/donations/{id}` with `"status": "verified"` and `"certificateId": "CERT-999"` for a bank they do not own -> `PERMISSION_DENIED`.
6. **Orphaned Donation**: Creating `/donations/{id}` referencing non-existent `hospitalBankId: "fake-bank-999"` -> `PERMISSION_DENIED` (`exists()` check).
7. **Terminal State Bypass**: Donor or Hospital attempting to mutate an already `'verified'` donation record -> `PERMISSION_DENIED`.
8. **Negative/Overflow Inventory Poisoning**: Hospital setting `"O-": -5` or `"A+": 999999` in `bloodBanks/{bankId}.inventory` -> `PERMISSION_DENIED`.
9. **Unauthorized Inventory Tampering**: User B attempting to update `inventory` on User A's blood bank -> `PERMISSION_DENIED`.
10. **ID Poisoning Attack**: Writing a document with a 300-character ID or invalid characters (`../bad`) -> `PERMISSION_DENIED` (`isValidId()`).
11. **Client Timestamp Forgery**: Creating an emergency alert with backdated `createdAt` (`!= request.time`) -> `PERMISSION_DENIED`.
12. **Blanket List Query Scraping**: Querying `/donations` without filtering by `donorUid == auth.uid` or `hospitalOwnerUid == auth.uid` -> `PERMISSION_DENIED`.

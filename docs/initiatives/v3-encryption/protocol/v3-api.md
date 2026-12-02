# E2EE v3 API implementation

Updated: 2026-09-09 13:38 (KST). Server implementation/automated tests complete for #49 and #51. This is not a production E2EE release or an external security review.

## Deployment boundary

The v3 routes are registered by default when the database is available. Registration never activates an account, migrates plaintext or deletes anything. v2 sync is retired; production signing and installed-client checks remain in #64. The earlier flag-gated rollout is historical.

Every route requires a non-admin, authorized, unexpired HS256 account JWT. The UID is taken only from that principal. Device approval, recovery, mutation and ciphertext reads require an additional appropriate signature. Shared account JWTs are not device-bound; revocation blocks the device's signed v3 sync/key access, not all account logins.

## Encoding and endpoints

POST bodies are canonical CBOR, at most 1 MiB. The envelope is exactly `{body,signature}`; signatures cover canonical `[thread-e2ee-v1,purpose,body]`. Replies are JSON; original CBOR records use canonical base64. Errors expose fixed codes, not SQL/request material. Sync calls have a 30-second deadline.

| Route | Authorization / behavior |
| --- | --- |
| GET /v3/vault/status | Account JWT; no-store routing metadata: vaultId, accountMode, vaultMode, epoch, keyGeneration, revision, head. Missing vault returns 404; no initialization or migration. |
| POST /v3/vault | Owner-signed genesis; creates pending only; identical original genesis retry is idempotent, replacement is forbidden. |
| GET /v3/vault?after=N | Account-scoped original genesis and paged membership records; clients require a previously trusted genesis pin. |
| POST /v3/vault/membership | Authorizer-signed add/pending-revoke. New writes include requestId and expiresAt (milliseconds, at most ten minutes ahead). Expired new approvals are rejected; exact committed retry is harmless. |
| POST /v3/vault/recovery | Recovery-authority-signed pending-vault replacement only. |
| POST /v3/vault/transition | Active rotate/recover with atomic generation/authority/device/envelope update. |
| POST /v3/sync/push | Active write device, signed full-object batch; version CAS, monotonically increasing device counter, durable receipt, atomic operations. |
| POST /v3/sync/pull | Short-lived device-signed read proof, operation pull, parameters after/until (decimal strings). |
| POST /v3/sync/snapshot | Signed read proof, operation snapshot, empty parameters. |
| POST /v3/sync/snapshot/page | Signed read proof, operation snapshot-page, parameters snapshotId/after. |
| POST /v3/sync/digest | Signed read proof, operation digest, empty parameters. Returns epoch, seq, membershipHead, count and a SHA-256 digest over canonical CBOR `[objectId, version (decimal string), deleted]` of every current object in objectId order. Creates no snapshot; an already synced client pulls changes and compares this with its confirmed objects (#98). |
| POST /v3/sync/envelope | Signed read proof, operation envelope, parameter keyGeneration; only the requesting active recipient's record. |

Read proof body has exactly schema=1, vaultId, deviceId, epoch, membershipRevision, keyGeneration, operation, parameters, requestId and expiresAt. Purpose is `request`; maximum future expiry is five minutes. Read replays within that window are allowed. Current device authorization is rechecked inside the database snapshot used to read ciphertext.

Membership revisions/generations/slots are nonnegative safe integers. Counter, cursor, seq and object versions are uint64 decimal strings. Historical six-field membership records can still be verified by clients; new server writes require eight fields including signed expiry/request ID.

## Active rotation and recovery

Status added: 2026-09-10 00:04 (KST). This metadata is not a signed security assertion or proof that legacy plaintext was purged. Clients verify pinned signed membership, their device keys and generation, then verify the snapshot before committing replica state. The ordinary v2 capabilities endpoint remains unchanged.

Transition body: schema=1, vaultId, revision, previous, operation, signer, keyGeneration, recoveryKey, devices, envelopes, recoveryEnvelope. It is a complete surviving-device list (1–32, at least one authorizer) and exactly one sealed ciphertext per survivor. No plaintext key is sent.

- rotate uses `membership-transition` and a current authorizer's key. Surviving IDs keep their original public keys; revoked IDs and previously used signing keys cannot be recycled.
- recover uses `recovery-transition`, signer=null and the current recovery authority. Every new device must be fresh.
- Both advance generation/revision by one and renew the recovery authority. A new recovery kit must be saved/verified in the client before committing. The old recovery code cannot authorize a later recovery.
- Device/event/envelopes/head/authority change in one transaction. Missing recipients, wrong authority, stale head, readonly approval, old-generation writes and cross-account operations fail.
- Clients retain historical keys when delivering a new generation. Old ciphertext re-encryption/retention and user-facing rotation remain #55 integration work. Revocation cannot erase copies a device already possesses.

## Snapshot and resource contract

Pull returns at most 32 changes / 4 MiB raw records. Snapshot pages return at most 32 objects / 4 MiB raw records. Snapshot contents are immutable copies including original signed batch and operation index; count/digest are computed over ordered object provenance. Identical epoch/seq/head requests reuse the existing snapshot. A vault may retain four unexpired snapshots, with a one-hour TTL (24 hours before 2026-10-06); creating a snapshot removes only that vault's expired snapshot copies, never live objects or receipts.

The client verifies each original signature/AAD, the selected operation/version/deletion, sorted page boundaries, whole count/digest and minimum trusted cursor before committing staged data. The manifest digest is a checksum, not proof that a malicious server is honest. Withheld records, global forks, availability and historical plaintext copies remain documented threat-model limitations.

## Encrypted photo blobs

Added: 2026-12-02 17:06 (KST), #114.3. Server only; the desktop client is #114.4.

Clients encrypt every photo (and, separately, its small preview) with a fresh random key and upload only the ciphertext. The blob id, key and size live inside the encrypted task record, so the server sees opaque bytes, sizes and SHA-256 digests of ciphertext, never which task uses a blob. The server never expires or collects blobs: removing unused blobs (30 days) and full photos of tasks done over a year ago (keeping the preview) is decided and requested by clients.

| Route | Proof operation and parameters | Device | Success |
| --- | --- | --- | --- |
| PUT /v3/blobs/{id} | blob-put `{blobId, size, sha256}` | active write | 201 stored, 200 the same bytes were already stored; JSON `{id, size, createdAt}` |
| GET /v3/blobs/{id} | blob-get `{blobId}` | any active device | 200 `application/octet-stream` body with Content-Length |
| DELETE /v3/blobs/{id} | blob-delete `{blobId}` | active write | 204, also when the blob is already gone |
| GET /v3/blobs?after={id} | blob-list `{after}` | any active device | `{blobs: [{id, size, createdAt}], next, more}` |
| GET /v3/blobs/usage | blob-usage `{}` | any active device | `{used, limit, count}` |

- Every route needs the account JWT and a device-signed request proof in the `X-Thread-Request` header. The header value is canonical standard base64 (with padding) of the canonical CBOR `{body,signature}` record, at most 4096 characters. Purpose is `request` and the body is the read proof body above: exactly schema=1, vaultId, deviceId, epoch, membershipRevision, keyGeneration, operation, parameters, requestId and expiresAt (milliseconds, at most five minutes ahead). The vault must be active and the device approved and not revoked; epoch, membership revision and key generation must be the current ones. PUT and DELETE also need the write role.
- Parameters: `blobId` text equal to the path id; `size` unsigned integer, the exact body length; `sha256` 32-byte byte string, SHA-256 of the exact body; `after` text equal to the `after` query (`""` and no query for the first page). Any extra or missing parameter is refused.
- Blob ids are 32 lowercase hex characters (16 random bytes), made by the client. A full photo and its preview are separate blobs with separate ids and keys.
- PUT body: `Content-Type: application/octet-stream`, 1 byte to 8 MiB (8388608 bytes, one Cloudflare request). A vault may store at most 1 GiB of ciphertext (`BLOB_STORAGE_LIMIT_BYTES`): the sum of stored blob sizes, checked under the vault row lock so concurrent uploads cannot pass it together. Uploading a stored blob again is not counted twice.
- `createdAt` is the server's store time in milliseconds. List pages hold up to 500 blobs in id order; `next` is the last id on the page (the given cursor on an empty page) and `more` says whether another page follows. `usage.used` is the stored ciphertext in bytes and `usage.count` the number of blobs.
- Responses are `Cache-Control: no-store`. Errors are JSON `{code}`.

| Status | Code | Meaning |
| --- | --- | --- |
| 400 | INVALID_SIGNED_RECORD | Missing or malformed proof, bad signature, expired or too far ahead, wrong operation, parameters that do not match the path, query or body (size, digest), bad blob id |
| 401/403 | UNAUTHORIZED / USER_REQUIRED | Account token, as on every v3 route |
| 403 | DEVICE_FORBIDDEN | Device not in this account's vault, revoked, or a read device on PUT/DELETE |
| 404 | BLOB_NOT_FOUND | GET of a blob that is not stored |
| 409 | E2EE_NOT_ACTIVE | Vault is not active |
| 409 | MEMBERSHIP_CONFLICT | The proof's epoch, membership revision or key generation is not current: refresh membership and sign again |
| 409 | BLOB_CONFLICT | The id already holds different bytes |
| 413 | BLOB_TOO_LARGE | Body or signed size over 8 MiB |
| 415 | OCTET_STREAM_REQUIRED | PUT without `application/octet-stream` |
| 507 | STORAGE_QUOTA_EXCEEDED | The upload would pass the vault limit |
| 500 | BLOB_UNAVAILABLE | Storage or database failure; retry later |

Client rules (#114.4):
- The current `createReadRequest` (packages/e2ee/src/readProtocol.js) accepts only the sync read operations. Blob requests need the five operations above with these parameter checks; `sha256` is a byte string (Buffer), `size` a safe integer.
- Upload before referencing: write the blob id, key and size into the task record only after PUT answered 200 or 201. On a network error or 500, retry the same id with the same bytes and a fresh proof; a stored blob answers 200. Never reuse an id for other bytes: BLOB_CONFLICT means the id is taken, so encrypt under a new id.
- Delete after unreferencing: the server cannot check references. DELETE is idempotent, so devices that clean up at the same time may both succeed. Treat GET 404 as "photo removed" (show the preview if the full photo expired).
- 507 is a full vault, not a temporary error; do not retry automatically. Use GET /v3/blobs/usage for the usage display.
- A proof can be replayed until it expires (five minutes). Replaying an upload stores nothing new; replaying a delete only matters if the same id were stored again, which clients never do.
- The digest only binds the request to its body. Clients must still authenticate each blob with its own key (AEAD) when decrypting.

Storage: one file per blob on the API's `api-blobs` volume (`BLOB_STORAGE_DIR`, `/app/data/blobs` in Compose), in a folder per vault named by the SHA-256 of the vault id, written to `.staging` and renamed into place. Metadata is in `vault_blobs` (migration 13 `encrypted_blob_storage`): vault, blob id, size, digest, created time and uploading device. If the folder is not writable at start the API still serves sync and logs `Blob storage unavailable`; blob requests then answer BLOB_UNAVAILABLE. Account deletion removes the vault's blob rows and its folder in the same delete: the folder goes after every row and before the commit, so if it cannot be removed no row is deleted (503 DELETE_UNAVAILABLE, the client retries) and a committed delete leaves no files. No other code path deletes or replaces a vault; rotation and recovery keep the vault id, and blob keys do not depend on the key generation. The DB backup (`pnpm db:backup`) does not include the volume.

Evidence: HTTP boundary tests (routes, content type, size, proof header, error codes without private detail, no store call without a token), file tests (id format, path-safe folders, staging digest/size checks, crash cleanup), and a disposable MySQL run covering idempotent upload and replay, conflicts, 21 refused upload proofs and the get/list/usage/delete proof and role checks, the 8 MiB limit, quota including eight concurrent uploads, same-id races, paging, usage, delete, lost-file restore and account deletion with rollback when files cannot be removed.

## Automated evidence

API unit tests, full Go suite and dedicated tmpfs MySQL runs passed. Tests include pending/active boundaries, altered records, exact retries, expired approvals/read proofs, wrong operation, wrong account, revoked/readonly devices, generation changes, authority replacement, missing envelopes, concurrent single-winner CAS, atomic failed batches, immutable snapshot provenance, snapshot retry/quota/expiry, and sanitized HTTP errors. Desktop read/transition/pairing tests validate key delivery and snapshot tamper/rollback rejection.

Tests use only generated or fixed synthetic keys and disposable databases. No real backup, account, env file, deployment or plaintext purge was used. #47 native device interoperability/external review and #57 release approval remain separate gates.

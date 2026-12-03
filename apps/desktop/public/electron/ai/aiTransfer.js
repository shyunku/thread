// Moving the AI company, model and API key to another device of the same account by QR (#114.5).
// The QR holds them sealed with XChaCha20-Poly1305 under a key derived from the account's vault key
// (the keyring every device of the account shares), so only devices of that account open it. It
// expires 10 minutes after it is made; the expiry and the key generation are bound in the AAD.
//
// QR text: "thread-ai:v1:" + base64url(bytes), kept compact so the QR stays coarse enough to read
// from a screen capture:
//   [0]       1 (format)
//   [1..8]    account tag: the first 8 bytes of SHA-256("thread-ai-transfer|" + vaultId), to tell
//             another account's QR apart
//   [9..12]   the vault key generation used (u32 BE)
//   [13..20]  expiry, ms (u64 BE)
//   [21..44]  24-byte nonce
//   [45..]    ciphertext with its 16-byte tag
// key   = derive(vault key g, "ai-transfer", [vaultId, genesisFingerprint])
// AAD   = CBOR ["thread-e2ee-v1", "ai-transfer", 1, vaultId, g, expiry]
// plain = JSON { p: company, m: model, k: key }
require("../e2ee/platform");
const { sodium, createHash, randomBytes } = require("@thread/e2ee/src/platform");
const p = require("@thread/e2ee/src/protocol");
const { isProvider, validModel } = require("./aiCatalog");

const PREFIX = "thread-ai:v1:";
const TTL = 10 * 60000;
const SKEW = 2 * 60000; // another device's clock may run a little ahead
const MAX_QR = 2000;
const HEAD = 45, TAG = 16, NONCE = 24;
const toB64Url = (bytes) => Buffer.from(bytes).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
function fromB64Url(text) {
  if (typeof text !== "string" || !/^[A-Za-z0-9_-]*$/.test(text)) throw Error("AI_QR_DAMAGED");
  const bytes = Buffer.from(text.replace(/-/g, "+").replace(/_/g, "/"), "base64");
  if (toB64Url(bytes) !== text) throw Error("AI_QR_DAMAGED");
  return bytes;
}
const accountTag = (vaultId) => createHash("sha256").update(`thread-ai-transfer|${vaultId}`).digest().subarray(0, 8);
// An API key as the settings take it: printable ASCII without spaces.
const validKey = (key) => typeof key === "string" && /^[\x21-\x7e]{16,512}$/.test(key);

function ringOf(keyring) {
  if (!keyring || typeof keyring.vaultId !== "string" || !keyring.vaultId || typeof keyring.genesisFingerprint !== "string" ||
      !Array.isArray(keyring.keys) || !keyring.keys.length) throw Error("AI_QR_UNAVAILABLE");
  return keyring;
}
const secretFor = (ring, generation) => {
  const entry = ring.keys.find((k) => k?.generation === generation && Buffer.isBuffer(k.key) && k.key.length === 32);
  return entry ? p.derive(entry.key, "ai-transfer", [ring.vaultId, ring.genesisFingerprint]) : null;
};
const aad = (vaultId, generation, expiresAt) => p.encode([p.SUITE, "ai-transfer", 1, vaultId, generation, expiresAt]);

// keyring: { vaultId, genesisFingerprint, keyGeneration, keys: [{ generation, key }] }.
// Returns { qr, expiresAt }.
async function sealTransfer({ keyring, provider, model, key, now = Date.now() }) {
  await sodium.ready;
  const ring = ringOf(keyring);
  if (!isProvider(provider) || !validModel(model) || !validKey(key)) throw Error("AI_KEY_MISSING");
  const generation = ring.keyGeneration;
  const secret = secretFor(ring, generation);
  if (!secret) throw Error("AI_QR_UNAVAILABLE");
  const expiresAt = now + TTL, nonce = randomBytes(NONCE);
  const plain = Buffer.from(JSON.stringify({ p: provider, m: model, k: key }));
  try {
    const sealed = Buffer.from(sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(plain, aad(ring.vaultId, generation, expiresAt), null, nonce, secret));
    const head = Buffer.alloc(HEAD);
    head[0] = 1;
    accountTag(ring.vaultId).copy(head, 1);
    head.writeUInt32BE(generation, 9);
    head.writeBigUInt64BE(BigInt(expiresAt), 13);
    nonce.copy(head, 21);
    return { qr: PREFIX + toB64Url(Buffer.concat([head, sealed])), expiresAt };
  } finally { plain.fill(0); secret.fill(0); }
}

// The QR's { provider, model, key }, or Error AI_QR_DAMAGED (not a Thread AI QR, altered),
// AI_QR_OTHER_ACCOUNT, AI_QR_EXPIRED or AI_QR_KEY_REFRESH (made with a vault key this device has
// not got yet: it syncs first).
async function openTransfer(qr, { keyring, now = Date.now() }) {
  await sodium.ready;
  const ring = ringOf(keyring);
  if (typeof qr !== "string" || !qr.startsWith(PREFIX) || qr.length > MAX_QR) throw Error("AI_QR_DAMAGED");
  const bytes = fromB64Url(qr.slice(PREFIX.length));
  if (bytes.length < HEAD + TAG + 1 || bytes[0] !== 1) throw Error("AI_QR_DAMAGED");
  if (!bytes.subarray(1, 9).equals(accountTag(ring.vaultId))) throw Error("AI_QR_OTHER_ACCOUNT");
  const generation = bytes.readUInt32BE(9), big = bytes.readBigUInt64BE(13);
  if (generation < 1 || big > BigInt(Number.MAX_SAFE_INTEGER)) throw Error("AI_QR_DAMAGED");
  const expiresAt = Number(big);
  if (expiresAt <= now) throw Error("AI_QR_EXPIRED");
  if (expiresAt > now + TTL + SKEW) throw Error("AI_QR_DAMAGED");
  // Only the vault's current key generation: a QR sealed under an older one (a key since rotated
  // away, e.g. after a device was removed) is refused; a newer one needs a sync first.
  if (generation > ring.keyGeneration) throw Error("AI_QR_KEY_REFRESH");
  if (generation !== ring.keyGeneration) throw Error("AI_QR_DAMAGED");
  const secret = secretFor(ring, generation);
  if (!secret) throw Error("AI_QR_DAMAGED");
  let plain;
  try {
    try {
      plain = Buffer.from(sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(null, bytes.subarray(HEAD), aad(ring.vaultId, generation, expiresAt), bytes.subarray(21, HEAD), secret));
    } catch { throw Error("AI_QR_DAMAGED"); }
    let value;
    try { value = JSON.parse(plain.toString("utf8")); } catch { throw Error("AI_QR_DAMAGED"); }
    if (!value || !isProvider(value.p) || !validModel(value.m) || !validKey(value.k)) throw Error("AI_QR_DAMAGED");
    return { provider: value.p, model: value.m, key: value.k };
  } finally { secret.fill(0); plain?.fill(0); }
}

module.exports = { PREFIX, TTL, sealTransfer, openTransfer, accountTag, validKey };

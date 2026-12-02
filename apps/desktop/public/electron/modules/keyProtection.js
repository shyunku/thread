// Main-process only. No renderer bridge; persistence and vault lifecycle belong to #48.
// OS protection is not user reauthentication and does not encrypt the task database.
const SECRET_MAX = 4096;
function createKeyProtection({ app, safeStorage, platform = process.platform }) {
  function ensureAvailable() {
    if (!app.isReady()) throw new Error("KEYSTORE_NOT_READY");
    if (!["win32", "darwin", "linux"].includes(platform))
      throw new Error("KEYSTORE_UNSUPPORTED");
    if (platform === "linux" && ![
      "gnome_libsecret", "kwallet", "kwallet5", "kwallet6",
    ].includes(safeStorage.getSelectedStorageBackend()))
      throw new Error("KEYSTORE_INSECURE_BACKEND");
    if (!safeStorage.isEncryptionAvailable())
      throw new Error("KEYSTORE_UNAVAILABLE");
  }

  function validateContext(context) {
    if (!context || !["development", "production"].includes(context.environment) ||
        typeof context.accountId !== "string" || !context.accountId.trim() ||
        typeof context.purpose !== "string" || !context.purpose.trim())
      throw new Error("KEY_CONTEXT_INVALID");
    return {
      environment: context.environment,
      accountId: context.accountId,
      purpose: context.purpose,
    };
  }

  // The envelope after the OS decrypted it: JSON with the version and the scope inside.
  function openEnvelope(ciphertext, scope, version) {
    if (!Buffer.isBuffer(ciphertext) || !ciphertext.length || ciphertext.length > 16384)
      throw new Error("KEY_ENVELOPE_INVALID");
    let envelope;
    try {
      envelope = JSON.parse(safeStorage.decryptString(ciphertext));
    } catch {
      // Do not expose native errors, key material, or serialized envelopes.
      throw new Error("KEY_UNWRAP_FAILED");
    }
    if (!envelope || envelope.version !== version ||
        Object.keys(scope).some(name => envelope[name] !== scope[name]))
      throw new Error("KEY_CONTEXT_MISMATCH");
    return envelope;
  }

  return Object.freeze({
    protect(key, context) {
      ensureAvailable();
      const scope = validateContext(context);
      if (!Buffer.isBuffer(key) || key.length !== 32)
        throw new Error("KEY_MATERIAL_INVALID");
      // Context is inside the OS-protected envelope, not mutable file metadata.
      return safeStorage.encryptString(JSON.stringify({
        version: 1, ...scope, key: key.toString("base64"),
      }));
    },
    unprotect(ciphertext, context) {
      ensureAvailable();
      const scope = validateContext(context);
      const envelope = openEnvelope(ciphertext, scope, 1);
      if (typeof envelope.key !== "string" ||
          !/^[A-Za-z0-9+/]{43}=$/.test(envelope.key))
        throw new Error("KEY_ENVELOPE_INVALID");
      const key = Buffer.from(envelope.key, "base64");
      if (key.length !== 32 || key.toString("base64") !== envelope.key) {
        key.fill(0);
        throw new Error("KEY_ENVELOPE_INVALID");
      }
      return key;
    },
    // Other secrets of 1..SECRET_MAX bytes (#114.5: an AI company's API key), in their own envelope
    // version: a 32-byte key envelope never opens as a secret, nor a secret as a key.
    protectSecret(secret, context) {
      ensureAvailable();
      const scope = validateContext(context);
      if (!Buffer.isBuffer(secret) || !secret.length || secret.length > SECRET_MAX)
        throw new Error("SECRET_MATERIAL_INVALID");
      return safeStorage.encryptString(JSON.stringify({
        version: 2, ...scope, secret: secret.toString("base64"),
      }));
    },
    unprotectSecret(ciphertext, context) {
      ensureAvailable();
      const scope = validateContext(context);
      const envelope = openEnvelope(ciphertext, scope, 2);
      if (typeof envelope.secret !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(envelope.secret))
        throw new Error("KEY_ENVELOPE_INVALID");
      const secret = Buffer.from(envelope.secret, "base64");
      if (!secret.length || secret.length > SECRET_MAX || secret.toString("base64") !== envelope.secret) {
        secret.fill(0);
        throw new Error("KEY_ENVELOPE_INVALID");
      }
      return secret;
    },
  });
}

module.exports = { createKeyProtection, SECRET_MAX };

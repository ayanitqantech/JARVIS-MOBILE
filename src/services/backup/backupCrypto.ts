import type { EncryptedBackupEnvelope, JarvisBackupPayload } from "./types";
import { BACKUP_FORMAT_VERSION } from "./types";

const PBKDF2_ITERATIONS = 210_000;

const FORBIDDEN_BACKUP_KEY_PATTERNS: RegExp[] = [
  /\b(AIza[0-9A-Za-z\-_]{12,}|gsk_[0-9A-Za-z]{12,}|sk-or-v1-[0-9A-Za-z\-_]{12,}|sk-or-[0-9A-Za-z\-_]{12,}|sk-ant-[0-9A-Za-z\-_]{12,}|sk-[0-9A-Za-z\-_]{12,}|sk_[0-9A-Za-z\-_]{12,}|pk_[0-9A-Za-z\-_]{12,}|hf_[0-9A-Za-z]{12,}|tgp_v1_[0-9A-Za-z\-_]{12,}|fw_[0-9A-Za-z\-_]{12,}|xi-[0-9A-Za-z\-_]{12,}|cf_[0-9A-Za-z\-_]{12,})\b/,
  /Bearer\s+[A-Za-z0-9\-._~+/=]{12,}/i,
  /"apiKey"\s*:/i,
  /"cloudflareApiToken"\s*:/i,
  /"accessToken"\s*:/i,
  /"oauthToken"\s*:/i,
  /"privateKey"\s*:/i,
  /"secretKey"\s*:/i,
  /"keystoreCiphertext"\s*:/i,
  /"(?:x-api-key|xi-api-key|authorization)"\s*:/i,
  /\bjarvis_(apikey|slotkey|uprov)_/i,
];

function getSubtleCrypto(): SubtleCrypto {
  const c = globalThis.crypto;
  if (!c?.subtle) {
    throw new Error("Web Crypto AES-GCM engine is unavailable in this environment.");
  }
  return c.subtle;
}

function toBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes).toString("base64");
  }
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function fromBase64(b64: string): Uint8Array {
  if (typeof Buffer !== "undefined") {
    return new Uint8Array(Buffer.from(b64, "base64"));
  }
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

export function assertPayloadContainsNoSecrets(serializedJson: string): void {
  for (const re of FORBIDDEN_BACKUP_KEY_PATTERNS) {
    if (re.test(serializedJson)) {
      throw new Error(
        "Backup blocked: Backup payloads must never contain API keys, OAuth tokens, or private secrets."
      );
    }
  }
}

export async function computeCanonicalContentHash(
  payloadCore: Omit<JarvisBackupPayload, "createdAtMs" | "contentHash">
): Promise<string> {
  const subtle = getSubtleCrypto();
  const canonical = JSON.stringify(payloadCore);
  const bytes = new TextEncoder().encode(canonical);
  const digest = await subtle.digest("SHA-256", toArrayBuffer(bytes));
  const hex = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return hex;
}

async function deriveAesKey(
  passphrase: string,
  salt: Uint8Array,
  usage: KeyUsage[]
): Promise<CryptoKey> {
  const subtle = getSubtleCrypto();
  const passphraseBytes = new TextEncoder().encode(passphrase);
  const keyMaterial = await subtle.importKey(
    "raw",
    toArrayBuffer(passphraseBytes),
    "PBKDF2",
    false,
    ["deriveKey"]
  );
  return subtle.deriveKey(
    {
      name: "PBKDF2",
      salt: toArrayBuffer(salt),
      iterations: PBKDF2_ITERATIONS,
      hash: "SHA-256",
    },
    keyMaterial,
    { name: "AES-GCM", length: 256 },
    false,
    usage
  );
}

export async function encryptBackupPayload(
  payload: JarvisBackupPayload,
  passphrase: string
): Promise<EncryptedBackupEnvelope> {
  const trimmedPass = passphrase.trim();
  if (trimmedPass.length < 6) {
    throw new Error("Backup passphrase must be at least 6 characters long.");
  }

  const plaintext = JSON.stringify(payload);
  assertPayloadContainsNoSecrets(plaintext);

  const subtle = getSubtleCrypto();
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveAesKey(trimmedPass, salt, ["encrypt"]);
  const ciphertext = await subtle.encrypt(
    { name: "AES-GCM", iv: toArrayBuffer(iv) },
    key,
    toArrayBuffer(new TextEncoder().encode(plaintext))
  );

  return {
    app: "jarvis-mobile",
    formatVersion: BACKUP_FORMAT_VERSION,
    backupId: `bkp_${payload.createdAtMs}_${Math.random().toString(36).slice(2, 7)}`,
    ownerUid: payload.ownerUid,
    createdAtMs: payload.createdAtMs,
    contentHash: payload.contentHash,
    memoryCount: payload.data.memories.length,
    kdf: {
      algorithm: "PBKDF2",
      hash: "SHA-256",
      iterations: PBKDF2_ITERATIONS,
      saltBase64: toBase64(salt),
    },
    cipher: {
      algorithm: "AES-GCM",
      ivBase64: toBase64(iv),
      ciphertextBase64: toBase64(new Uint8Array(ciphertext)),
    },
  };
}

export async function decryptBackupEnvelope(
  envelope: EncryptedBackupEnvelope,
  passphrase: string,
  expectedUid: string
): Promise<JarvisBackupPayload> {
  if (!envelope || envelope.app !== "jarvis-mobile") {
    throw new Error("Unrecognized backup file format.");
  }
  if (envelope.formatVersion !== BACKUP_FORMAT_VERSION) {
    throw new Error(
      `Unsupported backup format version (${String(envelope.formatVersion)}).`
    );
  }
  if (!envelope.ownerUid || envelope.ownerUid !== expectedUid) {
    throw new Error(
      "Account mismatch: This backup belongs to a different Firebase user account and cannot be restored here."
    );
  }

  const trimmedPass = passphrase.trim();
  if (!trimmedPass) {
    throw new Error("Enter the backup passphrase to decrypt and verify integrity.");
  }

  const subtle = getSubtleCrypto();
  const salt = fromBase64(envelope.kdf.saltBase64);
  const iv = fromBase64(envelope.cipher.ivBase64);
  const ciphertext = fromBase64(envelope.cipher.ciphertextBase64);
  const key = await deriveAesKey(trimmedPass, salt, ["decrypt"]);

  let decryptedBuffer: ArrayBuffer;
  try {
    decryptedBuffer = await subtle.decrypt(
      { name: "AES-GCM", iv: toArrayBuffer(iv) },
      key,
      toArrayBuffer(ciphertext)
    );
  } catch {
    throw new Error(
      "Decryption failed. Verify your backup passphrase or check whether the file was modified."
    );
  }

  const plaintext = new TextDecoder().decode(decryptedBuffer);
  assertPayloadContainsNoSecrets(plaintext);

  const parsed = JSON.parse(plaintext) as JarvisBackupPayload;
  if (!parsed || parsed.ownerUid !== expectedUid || !parsed.data) {
    throw new Error("Corrupted or unauthorized backup payload.");
  }

  // Recompute SHA-256 integrity hash
  const computedHash = await computeCanonicalContentHash({
    formatVersion: parsed.formatVersion,
    ownerUid: parsed.ownerUid,
    data: parsed.data,
  });

  if (computedHash !== parsed.contentHash || computedHash !== envelope.contentHash) {
    throw new Error(
      "Backup integrity verification failed: SHA-256 checksum mismatch."
    );
  }

  return parsed;
}

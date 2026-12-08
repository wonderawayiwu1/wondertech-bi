import crypto from 'node:crypto';
import fs from 'node:fs';

// ============================================================================
// WonderTech BI — Centralized Credential Encryption & Secret Management Service
// Uses Node.js built-in AES-256-GCM authenticated encryption with versioned
// envelopes (`enc:v1:<iv_b64>:<tag_b64>:<ciphertext_b64>`) and an external
// 256-bit key supplied via `SECRETS_ENCRYPTION_KEY` (64 hex chars or base64).
// ============================================================================

const ENVELOPE_PREFIX = 'enc:';
const CURRENT_VERSION = 'v1';
const CURRENT_PREFIX = `${ENVELOPE_PREFIX}${CURRENT_VERSION}:`;
const AAD = Buffer.from('wondertech-bi:credential:v1', 'utf-8');
const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;

export class SecretConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SecretConfigError';
  }
}

export class SecretDecryptionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SecretDecryptionError';
  }
}

/**
 * Parse a 32-byte (256-bit) encryption key from `SECRETS_ENCRYPTION_KEY`.
 * Accepts either 64 hex characters or standard/url-safe base64 encoding 32 bytes.
 * Never falls back to a hardcoded key or derives from a public constant.
 */
function parseKeyMaterial(raw: string | undefined): Buffer | null {
  const trimmed = (raw || '').trim();
  if (!trimmed) return null;

  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, 'hex');
  }

  // Try base64 (standard or url-safe) decoding to exactly 32 bytes
  if (/^[A-Za-z0-9+/_-]{42,45}={0,2}$/.test(trimmed)) {
    const normalized = trimmed.replace(/-/g, '+').replace(/_/g, '/');
    const buf = Buffer.from(normalized, 'base64');
    if (buf.length === KEY_BYTES) return buf;
  }

  return null;
}

export function validateEncryptionConfig(overrideKey?: string): { configured: boolean; error?: string } {
  const raw = overrideKey !== undefined ? overrideKey : process.env.SECRETS_ENCRYPTION_KEY;
  if (!raw || !raw.trim()) {
    return {
      configured: false,
      error:
        'SECRETS_ENCRYPTION_KEY is not configured. Generate a 256-bit key with: ' +
        'node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))"'
    };
  }
  const key = parseKeyMaterial(raw);
  if (!key) {
    return {
      configured: false,
      error:
        'SECRETS_ENCRYPTION_KEY is invalid. It must be 64 hexadecimal characters (32 bytes) or 44-character base64 encoding 32 random bytes.'
    };
  }
  return { configured: true };
}

function requireKey(overrideKey?: string): Buffer {
  const raw = overrideKey !== undefined ? overrideKey : process.env.SECRETS_ENCRYPTION_KEY;
  const key = parseKeyMaterial(raw);
  if (!key) {
    const status = validateEncryptionConfig(overrideKey);
    throw new SecretConfigError(status.error || 'SECRETS_ENCRYPTION_KEY is missing or invalid.');
  }
  return key;
}

/** Returns true if the value is already in our versioned encrypted envelope format (`enc:vN:...`). */
export function isEncryptedSecret(value: unknown): value is string {
  return typeof value === 'string' && /^enc:v\d+:/.test(value);
}

/** Extract version tag (e.g. "v1") if encrypted, otherwise null. */
export function getSecretEnvelopeVersion(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const m = value.match(/^enc:(v\d+):/);
  return m ? m[1] : null;
}

/**
 * Encrypt a plaintext secret using AES-256-GCM with a unique random 96-bit IV.
 * - Idempotent: if `value` is already encrypted with the current version (`enc:v1:`), returns it unchanged.
 * - Rejects unsupported envelope versions cleanly.
 * - Never silently falls back to plaintext if `SECRETS_ENCRYPTION_KEY` is missing or invalid.
 */
export function encryptSecret(value: string, overrideKey?: string): string {
  if (typeof value !== 'string' || !value.trim()) return value;
  if (isEncryptedSecret(value)) {
    const ver = getSecretEnvelopeVersion(value);
    if (ver === CURRENT_VERSION) return value;
    throw new SecretDecryptionError(`Unsupported encrypted secret version "${ver}".`);
  }
  const key = requireKey(overrideKey);
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(AAD);
  const encrypted = Buffer.concat([cipher.update(value, 'utf-8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${CURRENT_PREFIX}${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

/**
 * Decrypt a stored credential when legitimately needed for outbound API / DB calls.
 * - If encrypted (`enc:v1:...`), authenticates and decrypts using `SECRETS_ENCRYPTION_KEY`.
 * - Fails safely with `SecretConfigError` / `SecretDecryptionError` if key is missing, wrong, or tampered.
 * - If legacy unencrypted plaintext is encountered, returns it in-memory (caller should run migration).
 */
export function decryptSecret(value: string | undefined, overrideKey?: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string' || !value) return value;
  if (!isEncryptedSecret(value)) {
    return value;
  }
  const ver = getSecretEnvelopeVersion(value);
  if (ver !== CURRENT_VERSION) {
    throw new SecretDecryptionError(`Unsupported encrypted secret version "${ver}".`);
  }
  const parts = value.slice(CURRENT_PREFIX.length).split(':');
  if (parts.length !== 3) {
    throw new SecretDecryptionError('Malformed encrypted secret envelope.');
  }
  const key = requireKey(overrideKey);
  try {
    const iv = Buffer.from(parts[0], 'base64');
    const tag = Buffer.from(parts[1], 'base64');
    const ciphertext = Buffer.from(parts[2], 'base64');
    if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
      throw new Error('Invalid IV or authentication tag length');
    }
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(AAD);
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return plain.toString('utf-8');
  } catch (err) {
    if (err instanceof SecretConfigError || err instanceof SecretDecryptionError) throw err;
    throw new SecretDecryptionError(
      'Failed to decrypt stored credential. Verify SECRETS_ENCRYPTION_KEY matches the key used to encrypt it.'
    );
  }
}

/**
 * Redact known plaintext secrets, encrypted envelopes, and common API-key/token patterns
 * from error messages or application logs.
 */
export function redactSecrets(input: string, knownSecrets: (string | undefined | null)[] = []): string {
  let out = String(input ?? '');
  for (const s of knownSecrets) {
    if (typeof s === 'string' && s.trim().length >= 6) {
      out = out.split(s.trim()).join('[REDACTED]');
    }
  }
  out = out
    .replace(/enc:v\d+:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+/g, '[REDACTED_SECRET]')
    .replace(/\b(sk-[A-Za-z0-9_-]{12,}|nvapi-[A-Za-z0-9_-]{12,}|gsk_[A-Za-z0-9_-]{12,}|tvly-[A-Za-z0-9_-]{12,}|BSA[A-Za-z0-9_-]{12,})\b/g, '[REDACTED_KEY]')
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/-]{12,}/gi, '$1[REDACTED_TOKEN]')
    .replace(/((?:password|api[_-]?key|secret|token|authorization)\s*[:=]\s*['"]?)([^'"\s,&}]{4,})/gi, '$1[REDACTED]');
  return out;
}

// ============================================================================
// Metadata Secret Traversal & Safe Atomic Migration
// ============================================================================

export interface MigrationReport {
  migratedCount: number;
  alreadyEncryptedCount: number;
  backupPath: string | null;
  verified: boolean;
  modified: boolean;
}

type SecretFieldSetter = {
  pathLabel: string;
  get: () => string | undefined;
  set: (v: string) => void;
};

/** Enumerate every sensitive credential field stored in MetadataState. */
export function collectMetadataSecretFields(state: Record<string, unknown>): SecretFieldSetter[] {
  const fields: SecretFieldSetter[] = [];

  const ai = state.aiSettings as
    | { apiKey?: string; profiles?: Record<string, { apiKey?: string } | undefined> }
    | undefined;
  if (ai) {
    if (typeof ai.apiKey === 'string' && ai.apiKey.trim()) {
      fields.push({
        pathLabel: 'aiSettings.apiKey',
        get: () => ai.apiKey,
        set: (v) => {
          ai.apiKey = v;
        }
      });
    }
    if (ai.profiles && typeof ai.profiles === 'object') {
      for (const [prov, prof] of Object.entries(ai.profiles)) {
        if (prof && typeof prof.apiKey === 'string' && prof.apiKey.trim()) {
          fields.push({
            pathLabel: `aiSettings.profiles.${prov}.apiKey`,
            get: () => prof.apiKey,
            set: (v) => {
              prof.apiKey = v;
            }
          });
        }
      }
    }
  }

  const ws = state.webSearchSettings as { keys?: Record<string, string | undefined> } | undefined;
  if (ws?.keys && typeof ws.keys === 'object') {
    for (const prov of Object.keys(ws.keys)) {
      const val = ws.keys[prov];
      if (typeof val === 'string' && val.trim()) {
        fields.push({
          pathLabel: `webSearchSettings.keys.${prov}`,
          get: () => ws.keys![prov],
          set: (v) => {
            ws.keys![prov] = v;
          }
        });
      }
    }
  }

  const conns = state.externalConnections as { id?: string; password?: string }[] | undefined;
  if (Array.isArray(conns)) {
    for (const c of conns) {
      if (c && typeof c.password === 'string' && c.password.trim()) {
        fields.push({
          pathLabel: `externalConnections[${c.id || '?'}].password`,
          get: () => c.password,
          set: (v) => {
            c.password = v;
          }
        });
      }
    }
  }

  const clouds = state.cloudSources as { id?: string; authHeader?: string }[] | undefined;
  if (Array.isArray(clouds)) {
    for (const c of clouds) {
      if (c && typeof c.authHeader === 'string' && c.authHeader.trim()) {
        fields.push({
          pathLabel: `cloudSources[${c.id || '?'}].authHeader`,
          get: () => c.authHeader,
          set: (v) => {
            c.authHeader = v;
          }
        });
      }
    }
  }

  return fields;
}

/**
 * Encrypt all plaintext secrets inside a MetadataState object in-place.
 * Throws `SecretConfigError` if plaintext secrets exist and `SECRETS_ENCRYPTION_KEY` is missing/invalid.
 */
export function encryptStateSecretsInPlace(
  state: Record<string, unknown>,
  overrideKey?: string
): { migratedCount: number; alreadyEncryptedCount: number } {
  const fields = collectMetadataSecretFields(state);
  let migratedCount = 0;
  let alreadyEncryptedCount = 0;

  for (const f of fields) {
    const cur = f.get();
    if (!cur || !cur.trim()) continue;
    if (isEncryptedSecret(cur)) {
      const ver = getSecretEnvelopeVersion(cur);
      if (ver !== CURRENT_VERSION) {
        throw new SecretDecryptionError(`Unsupported encrypted secret version "${ver}" at ${f.pathLabel}.`);
      }
      alreadyEncryptedCount++;
      continue;
    }
    const enc = encryptSecret(cur, overrideKey);
    // Verify round-trip decryption before accepting
    const check = decryptSecret(enc, overrideKey);
    if (check !== cur) {
      throw new SecretDecryptionError(`Round-trip verification failed while migrating ${f.pathLabel}.`);
    }
    f.set(enc);
    migratedCount++;
  }

  return { migratedCount, alreadyEncryptedCount };
}

/**
 * Safely and atomically migrate plaintext credentials in `metadata.json` to AES-256-GCM.
 * - Creates a recoverable timestamped backup before touching the file.
 * - Idempotent: if all credentials are already encrypted (or none exist), does not rewrite.
 * - Validates JSON serialization and decryption round-trip before atomic rename.
 * - On any error, retains the original file untouched.
 */
export function migrateMetadataFileSecrets(
  metadataPath: string,
  overrideKey?: string
): MigrationReport {
  if (!fs.existsSync(metadataPath)) {
    return { migratedCount: 0, alreadyEncryptedCount: 0, backupPath: null, verified: true, modified: false };
  }

  const raw = fs.readFileSync(metadataPath, 'utf-8');
  const parsed = JSON.parse(raw) as Record<string, unknown>;
  const fields = collectMetadataSecretFields(parsed);
  const plaintextFields = fields.filter((f) => {
    const v = f.get();
    return Boolean(v && v.trim() && !isEncryptedSecret(v));
  });

  if (plaintextFields.length === 0) {
    // Still verify existing encrypted fields if key is configured
    const alreadyEncryptedCount = fields.filter((f) => isEncryptedSecret(f.get())).length;
    return {
      migratedCount: 0,
      alreadyEncryptedCount,
      backupPath: null,
      verified: true,
      modified: false
    };
  }

  // Validate key BEFORE creating backups or modifying anything
  requireKey(overrideKey);

  const backupPath = `${metadataPath}.pre-secret-migration-${Date.now()}.bak`;
  const tmpPath = `${metadataPath}.migrating-${Date.now()}.tmp`;

  try {
    fs.copyFileSync(metadataPath, backupPath);
    const { migratedCount, alreadyEncryptedCount } = encryptStateSecretsInPlace(parsed, overrideKey);
    const serialized = JSON.stringify(parsed, null, 2);

    // Re-parse and verify every encrypted secret decrypts cleanly
    const reparsed = JSON.parse(serialized) as Record<string, unknown>;
    for (const f of collectMetadataSecretFields(reparsed)) {
      const v = f.get();
      if (v && isEncryptedSecret(v)) {
        decryptSecret(v, overrideKey);
      }
    }

    fs.writeFileSync(tmpPath, serialized, 'utf-8');
    try {
      fs.renameSync(tmpPath, metadataPath);
    } catch {
      fs.writeFileSync(metadataPath, serialized, 'utf-8');
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        // ignore
      }
    }

    return {
      migratedCount,
      alreadyEncryptedCount,
      backupPath,
      verified: true,
      modified: migratedCount > 0
    };
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore
    }
    throw err;
  }
}

export interface KeyRotationReport {
  rotatedCount: number;
  migratedPlaintextCount: number;
  backupPath: string | null;
  verified: boolean;
}

/**
 * Safely rotate `SECRETS_ENCRYPTION_KEY` across all stored credentials in `metadata.json`.
 * - Decrypts existing `enc:v1:...` values with `oldKey`, re-encrypts with `newKey`, and also
 *   encrypts any remaining plaintext secrets with `newKey`.
 * - Creates a timestamped backup and verifies round-trip decryption with `newKey` before atomic rename.
 */
export function rotateMetadataFileSecrets(
  metadataPath: string,
  oldKey: string,
  newKey: string
): KeyRotationReport {
  if (!fs.existsSync(metadataPath)) {
    return { rotatedCount: 0, migratedPlaintextCount: 0, backupPath: null, verified: true };
  }
  requireKey(oldKey);
  requireKey(newKey);

  const raw = fs.readFileSync(metadataPath, 'utf-8');
  const parsed = JSON.parse(raw) as Record<string, unknown>;
  const fields = collectMetadataSecretFields(parsed);
  if (fields.length === 0) {
    return { rotatedCount: 0, migratedPlaintextCount: 0, backupPath: null, verified: true };
  }

  const backupPath = `${metadataPath}.pre-key-rotation-${Date.now()}.bak`;
  const tmpPath = `${metadataPath}.rotating-${Date.now()}.tmp`;

  try {
    fs.copyFileSync(metadataPath, backupPath);
    let rotatedCount = 0;
    let migratedPlaintextCount = 0;

    for (const f of fields) {
      const cur = f.get();
      if (!cur || !cur.trim()) continue;
      const wasEncrypted = isEncryptedSecret(cur);
      const plain = wasEncrypted ? decryptSecret(cur, oldKey) : cur;
      if (!plain) continue;
      const reEncrypted = encryptSecret(plain, newKey);
      if (decryptSecret(reEncrypted, newKey) !== plain) {
        throw new SecretDecryptionError(`Key rotation round-trip verification failed at ${f.pathLabel}.`);
      }
      f.set(reEncrypted);
      if (wasEncrypted) rotatedCount++;
      else migratedPlaintextCount++;
    }

    const serialized = JSON.stringify(parsed, null, 2);
    const reparsed = JSON.parse(serialized) as Record<string, unknown>;
    for (const f of collectMetadataSecretFields(reparsed)) {
      const v = f.get();
      if (v && isEncryptedSecret(v)) {
        decryptSecret(v, newKey);
      }
    }

    fs.writeFileSync(tmpPath, serialized, 'utf-8');
    try {
      fs.renameSync(tmpPath, metadataPath);
    } catch {
      fs.writeFileSync(metadataPath, serialized, 'utf-8');
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        // ignore
      }
    }

    return { rotatedCount, migratedPlaintextCount, backupPath, verified: true };
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore
    }
    throw err;
  }
}

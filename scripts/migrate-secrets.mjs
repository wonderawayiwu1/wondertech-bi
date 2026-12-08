// WonderTech BI — Safe, Atomic Credential Migration CLI
// Encrypts any legacy plaintext credentials in data/metadata.json using SECRETS_ENCRYPTION_KEY.
// Usage:
//   SECRETS_ENCRYPTION_KEY=<64-hex-chars> node scripts/migrate-secrets.mjs
//   OLD_SECRETS_ENCRYPTION_KEY=<old> NEW_SECRETS_ENCRYPTION_KEY=<new> node scripts/migrate-secrets.mjs --rotate
import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = (p) => new URL(`file://${path.join(ROOT, 'apps/api/dist', p).replace(/\\/g, '/')}`).href;

const { migrateMetadataFileSecrets, rotateMetadataFileSecrets, validateEncryptionConfig } = await import(dist('secrets.js'));
const { getStorePath } = await import(dist('store.js'));

const storePath = getStorePath();
if (process.argv.includes('--rotate')) {
  const oldKey = process.env.OLD_SECRETS_ENCRYPTION_KEY || process.env.SECRETS_ENCRYPTION_KEY;
  const newKey = process.env.NEW_SECRETS_ENCRYPTION_KEY;
  if (!validateEncryptionConfig(oldKey).configured || !validateEncryptionConfig(newKey).configured) {
    console.error('ERROR: Provide valid 256-bit OLD_SECRETS_ENCRYPTION_KEY and NEW_SECRETS_ENCRYPTION_KEY.');
    process.exit(1);
  }
  console.log(`Rotating encrypted credentials in ${storePath}...`);
  const report = rotateMetadataFileSecrets(storePath, oldKey, newKey);
  console.log(JSON.stringify(report, null, 2));
  console.log(`SUCCESS: Rotated ${report.rotatedCount} encrypted and ${report.migratedPlaintextCount} plaintext credential(s). Backup: ${report.backupPath}`);
  process.exit(0);
}

const cfg = validateEncryptionConfig();
if (!cfg.configured) {
  console.error(`ERROR: ${cfg.error}`);
  process.exit(1);
}

console.log(`Inspecting ${storePath} for plaintext credentials...`);
const report = migrateMetadataFileSecrets(storePath);
console.log(JSON.stringify(report, null, 2));
if (report.migratedCount > 0) {
  console.log(`SUCCESS: Encrypted ${report.migratedCount} credential(s). Recoverable backup saved to: ${report.backupPath}`);
} else {
  console.log(`OK: All ${report.alreadyEncryptedCount} credential(s) are already encrypted. No changes written.`);
}

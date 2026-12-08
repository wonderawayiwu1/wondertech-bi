// WonderTech BI — Safe, Atomic Credential Migration CLI
// Encrypts any legacy plaintext credentials in data/metadata.json using SECRETS_ENCRYPTION_KEY.
// Usage:
//   SECRETS_ENCRYPTION_KEY=<64-hex-chars> node scripts/migrate-secrets.mjs
import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = (p) => new URL(`file://${path.join(ROOT, 'apps/api/dist', p).replace(/\\/g, '/')}`).href;

const { migrateMetadataFileSecrets, validateEncryptionConfig } = await import(dist('secrets.js'));
const { getStorePath } = await import(dist('store.js'));

const cfg = validateEncryptionConfig();
if (!cfg.configured) {
  console.error(`ERROR: ${cfg.error}`);
  process.exit(1);
}

const storePath = getStorePath();
console.log(`Inspecting ${storePath} for plaintext credentials...`);
const report = migrateMetadataFileSecrets(storePath);
console.log(JSON.stringify(report, null, 2));
if (report.migratedCount > 0) {
  console.log(`SUCCESS: Encrypted ${report.migratedCount} credential(s). Recoverable backup saved to: ${report.backupPath}`);
} else {
  console.log(`OK: All ${report.alreadyEncryptedCount} credential(s) are already encrypted. No changes written.`);
}

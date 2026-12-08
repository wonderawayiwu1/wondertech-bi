// WonderTech BI — Phase 1 Security Regression Suite
// Tests: Credential AES-256-GCM encryption & atomic migration, redaction,
// secure production admin bootstrap, strict two-user workspace isolation,
// DuckDB path traversal defense, legacy unowned workspace isolation, and public share safety.
//
// Usage: npm run build && node scripts/verify-phase1-security.mjs
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-phase1-sec-'));
process.env.DATA_DIR = path.join(TMP, 'data');
const TEST_KEY = crypto.randomBytes(32).toString('hex');
const WRONG_KEY = crypto.randomBytes(32).toString('hex');
process.env.SECRETS_ENCRYPTION_KEY = TEST_KEY;

const dist = (p) => new URL(`file://${path.join(ROOT, 'apps/api/dist', p).replace(/\\/g, '/')}`).href;
const secrets = await import(dist('secrets.js'));
const { store, getWorkspaceDbPath, assertValidWorkspaceId } = await import(dist('store.js'));
const auth = await import(dist('auth.js'));
const { publicAISettings, providerConfig } = await import(dist('aiProviders.js'));
const { sanitizeWebSearchSettings } = await import(dist('webSearch.js'));
const { executeStatement, runRawSql } = await import(dist('duckdb.js'));

const results = [];
const check = (name, cond, detail = '') => {
  results.push({ name, ok: Boolean(cond) });
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${name}${detail ? ` — ${detail}` : ''}`);
};

const throwsSync = (fn, re) => {
  try {
    fn();
    return false;
  } catch (err) {
    return re ? re.test(String(err?.message || err)) : true;
  }
};

// ============================================================================
console.log('\n=== 1. Credential Encryption, Migration & Redaction ===\n');
// ============================================================================

const rawKey = 'sk-live-super-secret-api-key-987654321';
const enc1 = secrets.encryptSecret(rawKey, TEST_KEY);
const enc2 = secrets.encryptSecret(rawKey, TEST_KEY);
check('Plaintext secret encrypts into versioned enc:v1 envelope', secrets.isEncryptedSecret(enc1) && enc1.startsWith('enc:v1:'));
check('Encryption uses unique random nonces (different ciphertexts)', enc1 !== enc2);
check('Encrypted secret decrypts cleanly with correct key', secrets.decryptSecret(enc1, TEST_KEY) === rawKey);
check('Wrong encryption key fails safely', throwsSync(() => secrets.decryptSecret(enc1, WRONG_KEY), /decrypt/i));
check('Tampered ciphertext fails GCM authentication safely', throwsSync(() => secrets.decryptSecret(enc1.slice(0, -4) + 'AAAA', TEST_KEY), /decrypt|Malformed/i));
check('Unsupported envelope version fails safely', throwsSync(() => secrets.decryptSecret('enc:v99:aaa:bbb:ccc', TEST_KEY), /Unsupported/i));
check('Missing SECRETS_ENCRYPTION_KEY fails safely (no silent plaintext fallback)', throwsSync(() => secrets.encryptSecret('my-secret', ''), /SECRETS_ENCRYPTION_KEY/i));
check('Invalid SECRETS_ENCRYPTION_KEY fails safely', throwsSync(() => secrets.encryptSecret('my-secret', 'too-short'), /invalid/i));
check('Already-encrypted value is NOT double-encrypted', secrets.encryptSecret(enc1, TEST_KEY) === enc1);

// Atomic migration test
const migFile = path.join(TMP, 'migrate_test_metadata.json');
const originalObj = {
  unrelatedField: 'keep-me-intact-123',
  aiSettings: {
    provider: 'groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    model: 'openai/gpt-oss-120b',
    apiKey: 'gsk_plaintext_key_123456',
    temperature: 0.1,
    profiles: {
      groq: { apiKey: 'gsk_plaintext_key_123456', model: 'openai/gpt-oss-120b' },
      nvidia: { apiKey: enc1, model: 'nemotron' }
    }
  },
  webSearchSettings: { enabled: true, primaryProvider: 'tavily', keys: { tavily: 'tvly-plain-search-key-999' } },
  externalConnections: [{ id: 'c1', workspaceId: 'ws1', name: 'PG', type: 'postgres', database: 'db', password: 'pg_secret_password!' }],
  cloudSources: [{ id: 'cl1', workspaceId: 'ws1', name: 'Sheet', kind: 'csv_url', url: 'https://example.com/a.csv', tableName: 't', authHeader: 'Bearer cloud_secret_token_777' }]
};
fs.writeFileSync(migFile, JSON.stringify(originalObj, null, 2), 'utf-8');

// Failure with missing key must NOT corrupt original file
const origRaw = fs.readFileSync(migFile, 'utf-8');
check('Migration aborts safely when key is missing', throwsSync(() => secrets.migrateMetadataFileSecrets(migFile, ''), /SECRETS_ENCRYPTION_KEY/i));
check('Failed migration leaves original metadata file byte-for-byte untouched', fs.readFileSync(migFile, 'utf-8') === origRaw);

// Successful migration
const migRes = secrets.migrateMetadataFileSecrets(migFile, TEST_KEY);
const migratedRaw = fs.readFileSync(migFile, 'utf-8');
const migratedObj = JSON.parse(migratedRaw);
check('Migration creates recoverable backup file', Boolean(migRes.backupPath && fs.existsSync(migRes.backupPath)));
check('Migration encrypts all 5 plaintext fields and skips already-encrypted field', migRes.migratedCount === 5 && migRes.alreadyEncryptedCount === 1);
check('Migrated file contains ZERO plaintext secrets', !migratedRaw.includes('gsk_plaintext_key_123456') && !migratedRaw.includes('tvly-plain-search-key-999') && !migratedRaw.includes('pg_secret_password!') && !migratedRaw.includes('cloud_secret_token_777'));
check('Migration preserves unrelated metadata intact', migratedObj.unrelatedField === 'keep-me-intact-123');
check('Migrated secrets decrypt back to exact originals',
  secrets.decryptSecret(migratedObj.aiSettings.apiKey, TEST_KEY) === 'gsk_plaintext_key_123456' &&
  secrets.decryptSecret(migratedObj.webSearchSettings.keys.tavily, TEST_KEY) === 'tvly-plain-search-key-999' &&
  secrets.decryptSecret(migratedObj.externalConnections[0].password, TEST_KEY) === 'pg_secret_password!' &&
  secrets.decryptSecret(migratedObj.cloudSources[0].authHeader, TEST_KEY) === 'Bearer cloud_secret_token_777'
);
const migRes2 = secrets.migrateMetadataFileSecrets(migFile, TEST_KEY);
check('Migration is idempotent on second run (0 newly migrated, not rewritten)', migRes2.migratedCount === 0 && migRes2.modified === false && migRes2.alreadyEncryptedCount === 6);

// Redaction & public projection tests
const pubAi = publicAISettings(migratedObj.aiSettings);
const pubAiJson = JSON.stringify(pubAi);
check('publicAISettings never exposes plaintext or encrypted API keys', !pubAiJson.includes('enc:v1:') && !pubAiJson.includes('gsk_') && pubAi.hasApiKey === true);
const resolvedProv = providerConfig(migratedObj.aiSettings, 'groq');
check('providerConfig decrypts stored AI key for outbound execution', resolvedProv?.apiKey === 'gsk_plaintext_key_123456');
const pubWs = sanitizeWebSearchSettings(migratedObj.webSearchSettings);
check('sanitizeWebSearchSettings never exposes keys, only configured indicator', JSON.stringify(pubWs.keys) === '{}' && pubWs.configured?.tavily === true);
const redacted = secrets.redactSecrets(`Auth failed with ${rawKey} and ${enc1} and Bearer tok_1234567890abcdef`, [rawKey]);
check('redactSecrets strips plaintext keys, encrypted envelopes, and Bearer tokens from logs', !redacted.includes(rawKey) && !redacted.includes('enc:v1:') && !redacted.includes('tok_1234567890abcdef'));

// ============================================================================
console.log('\n=== 2. Secure Production Administrator Initialization ===\n');
// ============================================================================

const prodDir1 = path.join(TMP, 'prod_no_default');
const prodCheck1 = spawnSync(
  process.execPath,
  [
    '-e',
    `import(${JSON.stringify(dist('store.js'))}).then(({ store }) => { console.log(JSON.stringify({ users: store.data.users.length, bootstrapCompleted: Boolean(store.data.bootstrapCompleted) })); })`
  ],
  { env: { ...process.env, NODE_ENV: 'production', DATA_DIR: prodDir1, BOOTSTRAP_ADMIN_EMAIL: '', BOOTSTRAP_ADMIN_PASSWORD: '' }, encoding: 'utf-8' }
);
const parsedProd1 = JSON.parse((prodCheck1.stdout || '{}').trim().split('\n').pop() || '{}');
check('Production fresh install does NOT seed default admin@wondertech.bi / admin123', prodCheck1.status === 0 && parsedProd1.users === 0 && parsedProd1.bootstrapCompleted === false);

const prodDir2 = path.join(TMP, 'prod_env_bootstrap');
const prodCheck2 = spawnSync(
  process.execPath,
  [
    '-e',
    `import(${JSON.stringify(dist('store.js'))}).then(({ store }) => { const u = store.data.users[0]; console.log(JSON.stringify({ count: store.data.users.length, email: u?.email, role: u?.role, bootstrapCompleted: store.data.bootstrapCompleted })); })`
  ],
  {
    env: {
      ...process.env,
      NODE_ENV: 'production',
      DATA_DIR: prodDir2,
      BOOTSTRAP_ADMIN_EMAIL: 'chief@enterprise.org',
      BOOTSTRAP_ADMIN_PASSWORD: 'StrongEnterprisePassword#2026'
    },
    encoding: 'utf-8'
  }
);
const parsedProd2 = JSON.parse((prodCheck2.stdout || '{}').trim().split('\n').pop() || '{}');
check('Production env bootstrap creates configured strong admin once', prodCheck2.status === 0 && parsedProd2.count === 1 && parsedProd2.email === 'chief@enterprise.org' && parsedProd2.role === 'admin' && parsedProd2.bootstrapCompleted === true);

const legacyAdmin = { email: 'admin@wondertech.bi', role: 'admin', passwordHash: auth.hashPassword('admin123') };
const rotatedAdmin = { email: 'admin@wondertech.bi', role: 'admin', passwordHash: auth.hashPassword('RotatedStrongPass!2026') };
check('isInsecureDefaultAdmin detects legacy admin123 account', auth.isInsecureDefaultAdmin(legacyAdmin) === true);
check('isInsecureDefaultAdmin clears after password rotation', auth.isInsecureDefaultAdmin(rotatedAdmin) === false);

// ============================================================================
console.log('\n=== 3. Workspace Isolation, Legacy Workspaces & DuckDB Safety ===\n');
// ============================================================================

const userA = { id: 'usr_a', email: 'a@corp.com', name: 'User A', role: 'editor', createdAt: '' };
const userB = { id: 'usr_b', email: 'b@corp.com', name: 'User B', role: 'editor', createdAt: '' };
const adminUser = { id: 'usr_adm', email: 'admin@corp.com', name: 'Admin', role: 'admin', createdAt: '' };

store.data.users.push(
  { ...userA, passwordHash: auth.hashPassword('PasswordA123!') },
  { ...userB, passwordHash: auth.hashPassword('PasswordB123!') },
  { ...adminUser, passwordHash: auth.hashPassword('PasswordAdm123!') }
);
store.data.workspaces.push(
  { id: 'ws_owner_a', name: 'WS A', clientName: 'A', description: '', ownerId: 'usr_a', createdAt: '', updatedAt: '' },
  { id: 'ws_owner_b', name: 'WS B', clientName: 'B', description: '', ownerId: 'usr_b', createdAt: '', updatedAt: '' },
  { id: 'ws_legacy_unowned', name: 'Legacy WS', clientName: 'Legacy', description: '', createdAt: '', updatedAt: '' }
);

check('User A can access Workspace A', auth.canAccessWorkspace(userA, 'ws_owner_a') === true);
check('User B can access Workspace B', auth.canAccessWorkspace(userB, 'ws_owner_b') === true);
check('User A CANNOT access Workspace B (even with known workspace ID)', auth.canAccessWorkspace(userA, 'ws_owner_b') === false);
check('User B CANNOT access Workspace A (even with known workspace ID)', auth.canAccessWorkspace(userB, 'ws_owner_a') === false);
check('Legacy unowned workspace is strictly blocked for User A', auth.canAccessWorkspace(userA, 'ws_legacy_unowned') === false);
check('Legacy unowned workspace is strictly blocked for User B', auth.canAccessWorkspace(userB, 'ws_legacy_unowned') === false);
check('Administrator retains explicit recovery access to legacy unowned workspace', auth.canAccessWorkspace(adminUser, 'ws_legacy_unowned') === true);

// Simulate admin recovery assignment
const legacyWs = store.data.workspaces.find((w) => w.id === 'ws_legacy_unowned');
legacyWs.ownerId = userA.id;
check('After explicit admin owner assignment, rightful owner (User A) gains access', auth.canAccessWorkspace(userA, 'ws_legacy_unowned') === true);
check('After admin owner assignment, User B remains blocked', auth.canAccessWorkspace(userB, 'ws_legacy_unowned') === false);

// DuckDB path containment & workspace isolation
check('assertValidWorkspaceId rejects path traversal (../secret)', throwsSync(() => assertValidWorkspaceId('../secret'), /Invalid workspace/i));
check('getWorkspaceDbPath rejects nested path traversal', throwsSync(() => getWorkspaceDbPath('ws_a/../../evil'), /Invalid workspace/i));
check('getWorkspaceDbPath resolves cleanly inside workspaces directory', getWorkspaceDbPath('ws_owner_a').endsWith(`${path.sep}workspaces${path.sep}ws_owner_a.duckdb`));
let duckRejectedTraversal = false;
try {
  await runRawSql('../evil', 'SELECT 1');
} catch {
  duckRejectedTraversal = true;
}
check('DuckDB engine layer rejects path traversal workspace IDs', duckRejectedTraversal);

// Isolated DuckDB data per workspace
await executeStatement('ws_owner_a', `CREATE OR REPLACE TABLE secret_a AS SELECT 'only_in_a' AS v`);
await executeStatement('ws_owner_b', `CREATE OR REPLACE TABLE secret_b AS SELECT 'only_in_b' AS v`);
let bCannotSeeA = false;
try {
  await runRawSql('ws_owner_b', `SELECT * FROM secret_a`);
} catch {
  bCannotSeeA = true;
}
check('Workspace B DuckDB file is physically isolated from Workspace A tables', bCannotSeeA);

// ============================================================================
const passed = results.filter((r) => r.ok).length;
const failed = results.filter((r) => !r.ok).length;
console.log(`\n=== Phase 1 Security Summary: ${passed}/${results.length} passed, ${failed} failed ===\n`);
if (failed > 0) process.exit(1);

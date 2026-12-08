import pg from 'pg';
import mysql from 'mysql2/promise';
import type { ExternalConnection, TableSchema } from '@wondertech/shared';
import { withConnection, invalidateSchema, quoteIdent, sanitizeTableName, profileTable, assertAttachPathAllowed } from './duckdb.js';
import { decryptSecret } from './secrets.js';

/**
 * TLS certificate verification for external databases. Verified by default in production; set
 * DB_SSL_REJECT_UNAUTHORIZED=false only for servers with self-signed certificates on a trusted network.
 */
function sslOption(enabled?: boolean): { rejectUnauthorized: boolean } | undefined {
  if (!enabled) return undefined;
  const env = process.env.DB_SSL_REJECT_UNAUTHORIZED;
  const reject = env !== undefined ? env === 'true' : process.env.NODE_ENV === 'production';
  return { rejectUnauthorized: reject };
}
const PG_TIMEOUTS = { connectionTimeoutMillis: 8000, statement_timeout: 120_000, query_timeout: 130_000 };

export async function testExternalConnection(conn: ExternalConnection): Promise<{ ok: boolean; tables: string[]; message: string }> {
  if (conn.type === 'postgres') {
    const client = new pg.Client({
      host: conn.host || 'localhost',
      port: conn.port || 5432,
      database: conn.database,
      user: conn.username,
      password: decryptSecret(conn.password),
      ssl: sslOption(conn.ssl),
      ...PG_TIMEOUTS
    });
    await client.connect();
    try {
      const res = await client.query(
        `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name`
      );
      return {
        ok: true,
        tables: res.rows.map((r) => String(r.table_name)),
        message: `Connected to PostgreSQL (${res.rows.length} tables found)`
      };
    } finally {
      await client.end();
    }
  }

  if (conn.type === 'mysql') {
    const connection = await mysql.createConnection({
      host: conn.host || 'localhost',
      port: conn.port || 3306,
      database: conn.database,
      user: conn.username,
      password: decryptSecret(conn.password),
      ssl: sslOption(conn.ssl),
      connectTimeout: 8000
    });
    try {
      const [rows] = await connection.query(`SHOW TABLES`);
      const tables = (rows as Record<string, unknown>[]).map((r) => String(Object.values(r)[0]));
      return {
        ok: true,
        tables,
        message: `Connected to MySQL (${tables.length} tables found)`
      };
    } finally {
      await connection.end();
    }
  }

  if (conn.type === 'sqlite') {
    // DuckDB has native SQLite reading support (fresh connection; never share one across requests)
    assertAttachPathAllowed(conn.database || "", { anyExtension: true });
    const escapedPath = conn.database.replace(/\\/g, '/').replace(/'/g, "''");
    const alias = `ext_${sanitizeTableName(conn.name || 'sqlite')}`;
    const tables = await withConnection(conn.workspaceId, async (duck) => {
      await duck.run(`INSTALL sqlite; LOAD sqlite;`);
      await duck.run(`ATTACH '${escapedPath}' AS ${quoteIdent(alias)} (TYPE SQLITE, READ_ONLY)`);
      try {
        const reader = await duck.runAndReadAll(
          `SELECT table_name FROM information_schema.tables WHERE table_catalog = '${alias.replace(/'/g, "''")}' ORDER BY table_name`
        );
        return reader.getRowObjects().map((r: Record<string, unknown>) => String(r.table_name));
      } finally {
        await duck.run(`DETACH ${quoteIdent(alias)}`);
      }
    });
    return {
      ok: true,
      tables,
      message: `Connected to SQLite (${tables.length} tables found)`
    };
  }

  throw new Error(`Unsupported database type: ${conn.type}`);
}

export async function importExternalTablesToDuckDB(
  workspaceId: string,
  conn: ExternalConnection,
  tableNames: string[],
  limitRows = 500000
): Promise<TableSchema[]> {
  const imported: TableSchema[] = [];

  if (conn.type === 'sqlite') {
    assertAttachPathAllowed(conn.database || "", { anyExtension: true });
    const escapedPath = conn.database.replace(/\\/g, '/').replace(/'/g, "''");
    const alias = `ext_${sanitizeTableName(conn.name || 'sqlite')}`;
    const created: string[] = [];
    await withConnection(workspaceId, async (duck) => {
      await duck.run(`INSTALL sqlite; LOAD sqlite;`);
      await duck.run(`ATTACH '${escapedPath}' AS ${quoteIdent(alias)} (TYPE SQLITE, READ_ONLY)`);
      try {
        for (const t of tableNames) {
          const dest = sanitizeTableName(t);
          await duck.run(
            `CREATE OR REPLACE TABLE ${quoteIdent(dest)} AS SELECT * FROM ${quoteIdent(alias)}.${quoteIdent(t)} LIMIT ${limitRows}`
          );
          created.push(dest);
        }
      } finally {
        await duck.run(`DETACH ${quoteIdent(alias)}`);
      }
    });
    invalidateSchema(workspaceId);
    for (const dest of created) imported.push(await profileTable(workspaceId, dest));
    return imported;
  }

  // For PostgreSQL / MySQL: fetch rows and materialize into DuckDB columnar table so cross-joins with CSVs are instant
  const rowsByTable: Record<string, Record<string, unknown>[]> = {};

  if (conn.type === 'postgres') {
    const client = new pg.Client({
      host: conn.host || 'localhost',
      port: conn.port || 5432,
      database: conn.database,
      user: conn.username,
      password: decryptSecret(conn.password),
      ssl: sslOption(conn.ssl),
      ...PG_TIMEOUTS
    });
    await client.connect();
    try {
      for (const t of tableNames) {
        const safeT = `"${t.replace(/"/g, '""')}"`;
        const res = await client.query(`SELECT * FROM ${safeT} LIMIT ${limitRows}`);
        rowsByTable[t] = res.rows;
      }
    } finally {
      await client.end();
    }
  } else if (conn.type === 'mysql') {
    const connection = await mysql.createConnection({
      host: conn.host || 'localhost',
      port: conn.port || 3306,
      database: conn.database,
      user: conn.username,
      password: decryptSecret(conn.password),
      ssl: sslOption(conn.ssl),
      connectTimeout: 8000
    });
    try {
      for (const t of tableNames) {
        const safeT = `\`${t.replace(/`/g, '``')}\``;
        const [rows] = await connection.query(`SELECT * FROM ${safeT} LIMIT ${limitRows}`);
        rowsByTable[t] = rows as Record<string, unknown>[];
      }
    } finally {
      await connection.end();
    }
  }

  // Write JSON temp and load with DuckDB read_json_auto for blazing fast schema typing
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { getUploadsDir, newId } = await import('./store.js');

  for (const [t, rows] of Object.entries(rowsByTable)) {
    const dest = sanitizeTableName(t);
    const tmpJson = path.join(getUploadsDir(), `${newId('ext')}.json`);
    fs.writeFileSync(
      tmpJson,
      JSON.stringify(rows, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)),
      'utf-8'
    );
    const ep = tmpJson.replace(/\\/g, '/').replace(/'/g, "''");
    try {
      if (rows.length === 0) throw new Error(`Table "${t}" is empty — nothing to import.`);
      await withConnection(workspaceId, (duck) =>
        duck.run(`CREATE OR REPLACE TABLE ${quoteIdent(dest)} AS SELECT * FROM read_json_auto('${ep}', maximum_object_size=1073741824)`)
      );
    } finally {
      try {
        fs.unlinkSync(tmpJson);
      } catch {
        // ignore
      }
    }
    invalidateSchema(workspaceId);
    imported.push(await profileTable(workspaceId, dest));
  }

  return imported;
}

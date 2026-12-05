import { createHash, randomUUID } from 'node:crypto';
import { PGlite, type Transaction } from '@electric-sql/pglite';
import pg from 'pg';
import { openDatabase, type Database, type Sql } from '../src/db.js';

/**
 * Test database. By default an embedded PGlite instance (PostgreSQL compiled to WebAssembly). When
 * `ATLAS_TEST_DATABASE_URL` names a real PostgreSQL server, each call uses its own database on that server instead,
 * so the same tests run against production PostgreSQL. A `directory` maps to a stable database name, which is how the
 * restart tests reopen the same data.
 */
export function testDatabase(directory?: string): Database {
  const server = process.env.ATLAS_TEST_DATABASE_URL;
  return server ? realDatabase(server, directory) : embedded(directory);
}

export const usingRealPostgres = () => !!process.env.ATLAS_TEST_DATABASE_URL;

function realDatabase(server: string, directory?: string): Database {
  const name = 'atlas_test_' + createHash('sha256').update(directory ?? randomUUID()).digest('hex').slice(0, 20);
  const target = new URL(server);
  target.pathname = '/' + name;
  let opened: Database | undefined;
  const ready = (async () => {
    const admin = new pg.Client({ connectionString: server });
    await admin.connect();
    try {
      const exists = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
      if (!exists.rowCount) await admin.query('CREATE DATABASE ' + name);
    } finally { await admin.end(); }
    opened = openDatabase(target.href);
    return opened;
  })();
  const drop = async () => {
    const admin = new pg.Client({ connectionString: server });
    await admin.connect();
    try { await admin.query('DROP DATABASE IF EXISTS ' + name + ' WITH (FORCE)'); } finally { await admin.end(); }
  };
  return {
    query: async (text, params) => (await ready).query(text, params),
    executeScript: async (text) => (await ready).executeScript(text),
    transaction: async (run, isolation) => (await ready).transaction(run, isolation),
    async close() {
      await (await ready).close();
      // Databases named after a directory survive a close, like PGlite data directories; others are discarded.
      if (!directory) await drop();
    },
  };
}

function embedded(directory?: string): Database {
  const client = new PGlite(directory);

  function executor(connection: Pick<Transaction, 'query' | 'exec'>): Sql {
    return {
      async query<Row extends Record<string, unknown>>(text: string, params?: unknown[]): Promise<Row[]> {
        return (await connection.query<Row>(text, params)).rows;
      },
      async executeScript(text) {
        await connection.exec(text);
      },
    };
  }

  return {
    ...executor(client),
    transaction: (run, isolation) => client.transaction(async (transaction) => {
      if (isolation === 'repeatable read')
        await transaction.exec('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      return run(executor(transaction));
    }),
    close: () => client.close(),
  };
}

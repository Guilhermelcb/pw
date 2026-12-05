import { readFile } from 'node:fs/promises';
import pg from 'pg';

export interface Sql {
  query<Row extends Record<string, unknown> = Record<string, unknown>>(text: string, params?: unknown[]): Promise<Row[]>;
  executeScript(text: string): Promise<void>;
}

export interface Database extends Sql {
  transaction<T>(run: (sql: Sql) => Promise<T>, isolation?: 'repeatable read'): Promise<T>;
  close(): Promise<void>;
}

type Executor = Pick<pg.Pool, 'query'>;

function executor(connection: Executor): Sql {
  return {
    async query(text, params) {
      return (await connection.query(text, params)).rows;
    },
    async executeScript(text) {
      await connection.query(text);
    },
  };
}

export function openDatabase(connectionString: string, max = 10): Database {
  const pool = new pg.Pool({ connectionString, max, connectionTimeoutMillis: 15_000 });
  // Idle connection failures are surfaced as unavailable connections to subsequent queries.
  pool.on('error', () => {});
  return {
    ...executor(pool),
    async transaction(run, isolation) {
      const client = await pool.connect();
      let discard = false;
      try {
        await client.query(isolation === 'repeatable read' ? 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY' : 'BEGIN');
        const result = await run(executor(client));
        await client.query('COMMIT');
        return result;
      } catch (error) {
        try {
          await client.query('ROLLBACK');
        } catch {
          discard = true;
        }
        throw error;
      } finally {
        client.release(discard);
      }
    },
    close: () => pool.end(),
  };
}

const migrations = ['0001_shared_campaign.sql', '0002_change_reversal.sql', '0090_player_participation.sql'];

export async function migrate(db: Database): Promise<void> {
  await db.transaction(async (sql) => {
    await sql.query('SELECT pg_advisory_xact_lock(582036147)');
    await sql.query(`CREATE TABLE IF NOT EXISTS pa_schema_migrations (
      name text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    )`);
    const applied = new Set((await sql.query<{ name: string }>('SELECT name FROM pa_schema_migrations')).map((row) => row.name));
    for (const name of migrations) {
      if (applied.has(name)) continue;
      await sql.executeScript(await readFile(new URL(`../migrations/${name}`, import.meta.url), 'utf8'));
      await sql.query('INSERT INTO pa_schema_migrations (name) VALUES ($1)', [name]);
    }
  });
}

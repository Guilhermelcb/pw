import { PGlite, type Transaction } from '@electric-sql/pglite';
import type { Database, Sql } from '../src/db.js';

export function testDatabase(directory?: string): Database {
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

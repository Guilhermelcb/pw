import Dexie, { type Table } from 'dexie';
import { catalogSchema, emptyCatalog, type Catalog } from '../domain/catalog/catalog.js';

type Row = { id: string; version: number; savedAt: string; catalog: Catalog };

/**
 * Browser storage for reference catalogs. Catalogs are independent of scenarios, so they live in their own database
 * and never change a stored scenario. Saves are optimistic: a save names the version it replaces.
 */
export class CatalogRepository extends Dexie {
  declare catalogs: Table<Row, string>;
  constructor(name = 'pacific-atlas-catalogs') {
    super(name);
    this.version(1).stores({ catalogs: 'id,savedAt' });
  }
  async current(id = 'pacific-atlas-reference'): Promise<Catalog> {
    const row = await this.catalogs.get(id);
    return row ? catalogSchema.parse(row.catalog) : emptyCatalog(id);
  }
  async list() { return (await this.catalogs.toArray()).map((row) => ({ id: row.id, version: row.version, savedAt: row.savedAt, name: row.catalog.name })); }
  async save(catalog: Catalog, expectedVersion: number | null) {
    const parsed = catalogSchema.parse(catalog);
    await this.transaction('rw', this.catalogs, async () => {
      const existing = await this.catalogs.get(parsed.id);
      const current = existing?.version ?? null;
      if (current !== expectedVersion && !(current === null && expectedVersion === 0))
        throw Error('The catalog changed in another tab (now version ' + current + '). Reload it before saving.');
      await this.catalogs.put({ id: parsed.id, version: parsed.version, savedAt: new Date().toISOString(), catalog: parsed });
    });
    return parsed;
  }
}

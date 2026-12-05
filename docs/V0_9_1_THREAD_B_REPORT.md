# v0.9.1 report, Thread B: military database and game usability

Branch `claude/v0.9.1-thread-b-catalog`, from main at `14ef0e2` (v0.8.1 and v0.9.0 merged). Not pushed.

## Delivered

- **Research specification (7).** `pnpm research:pack` generates `docs/research/` from the joint December 1941 scenario: a researcher specification, one brief per entity type, machine-readable inventories in JSON and CSV (73 aircraft types, 159 ship classes or unclassified ships, 90 ground formation types, 184 equipment types, 82 installations, 8 mobility categories, 5 resources), a JSON Schema, the characteristic dictionary and fictional examples. No historical research was done.
- **Reference catalog (8).** Versioned `pacific-atlas-catalog` documents in a separate browser database, with every observation and import retained. Catalog updates never change a campaign by themselves.
- **Separation and overrides (9).** Historical characteristics (catalog), gameplay rules (gameplay packages) and campaign state (records) stay separate. Scenario values that differ are kept as overrides unless the administrator chooses otherwise.
- **Import format (10).** JSON primary, CSV per observation, JSON Schema. Unknown is `null` and never 0; missing values are never defaulted; gameplay fields are refused; units are converted to canonical units.
- **Import workflow (11).** Validate, match by catalog ID, flag ambiguous names, aliases and inventory references, preview, show conflicts, choose a strategy (add only, upgrade, overwrite with approval, evidence only), commit atomically with provenance and version, and revert.
- **Apply to scenarios (12).** Per-template preview with Set, Replace provisional, Update, Keep override and Keep scenario value. Quantities, damage, positions and organization are untouched. Affected orders, executions and air missions are listed; movement orders go stale and air missions get a diagnostic. One reversible journal event. Available in local mode and in shared mode (`catalog.apply`).
- **Completeness dashboard (13).** Per record and simulation use: Complete, Provisional, Partial, Unknown or Blocked, filterable by faction, type, template, use and state, with navigation to the record or template.
- **Joint acceptance (14).** On a disposable copy of the 2,202-record joint scenario: simultaneous Japanese and Chinese division movements, a detached destroyer division and a naval station, a Ki-27 patrol, a 12-hour advance equal to three 4-hour advances, and fictional research replacing provisional values with the affected destroyer order shown as stale.
- **Shared-mode administration (15).** Added the missing server-backed controls: attach to a formation or host, reassign administrative, operational or command links, create, edit and remove campaign clock regions, revise mission recovery, resolve unresolved recoveries, and delete map features.
- **Usability (16).** The new panels use the existing tab, pagination and record-navigation patterns; completeness rows open the record or template directly. No broader usability review of existing screens was done in this thread.

Documentation: [REFERENCE_CATALOG.md](REFERENCE_CATALOG.md), [decisions](DECISIONS.md#reference-catalog-and-research-import-v091), and a link from [MILITARY_DOMAIN.md](MILITARY_DOMAIN.md).

## Tests added

- `tests/unit/research-format.test.ts` (6): schema, Unknown versus zero, sources, curves, units, gameplay refusal, CSV.
- `tests/unit/catalog.test.ts` (8): matching, ambiguity, strategies, atomic commit, revert, application, overrides, stale orders.
- `tests/unit/joint-acceptance.test.ts` (4): the joint scenario acceptance above.
- `tests/browser/catalog.spec.ts` (1): import a dataset, apply it to a template, review completeness.
- `tests/shared/two-clients.spec.ts` (+1): an administrator creates a clock region from a polygon and the other client receives it.
- `apps/server/tests/admin.test.ts` (+1): `catalog.apply`, and a malformed catalog returns 422.

## Validation

All checks ran on 5 December 2026 in a Linux cloud container with Node 22.

| Check | Result |
| --- | --- |
| `pnpm typecheck`, `pnpm lint` | Pass |
| `pnpm test` (unit) | 221 passed |
| `pnpm test:server` | 28 passed, 1 failed: the existing SSE `Last-Event-ID` test times out in `afterEach`. It fails the same way on unmodified main in this container. |
| `pnpm test:e2e` (browser) | 36 passed |
| `pnpm test:shared` | 4 passed |
| `pnpm build`, `pnpm build:offline`, `pnpm test:offline` | Pass, 19 offline tests |

Playwright could not download its browser in the container, so the tests ran against the preinstalled Chromium headless shell through `PLAYWRIGHT_BROWSERS_PATH`.

## Limitations

- Catalogs live in each administrator's browser. There is no shared server-side catalog yet; export and import the JSON to move one.
- Mobility categories and resources have inventories but are not applied to profiles or resource definitions.
- `authorizedEquipment` is recorded but not applied to templates.
- Ships that already have a class must be linked to a catalog entry explicitly.
- The joint scenario has no Allied gameplay values or regional clocks, so acceptance uses labeled test regions and one labeled naval test fixture.
- No historical values are included; every example is fictional.

## Blockers

None for this thread. The server SSE test failure above is pre-existing and was reported to the deployment thread.

## Decisions made without explicit guidance

See [decisions](DECISIONS.md#reference-catalog-and-research-import-v091): browser storage for catalogs, no portable-format change, ID-only matching, Upgrade as default, templates-only application, reference-only mobility categories and resources, `authorizedEquipment` not applied, and the provisional package applied to every faction in the disposable acceptance copy.

## Hosted CI

Not run for this branch, which has not been pushed. The latest main run (`Editor checks` on `14ef0e2`) passed.

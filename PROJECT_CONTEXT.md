# Pacific Atlas — Project Context and Development Handover

**Snapshot:** 6 December 2026  
**Repository:** https://github.com/Guilhermelcb/pw  
**Local development workspace:** `~/pw4` (project owner's Mac)  
**Verified main:** [`9d454f7cadec29c35019c267daac4a3cdc0bf740`](https://github.com/Guilhermelcb/pw/commit/9d454f7cadec29c35019c267daac4a3cdc0bf740), merged PR #16  
**Validation:** [main CI run 47624444530](https://github.com/Guilhermelcb/pw/actions/runs/47624444530) passed.  
**Milestone:** v0.9.1 integrated, with subsequent aviation/naval characteristic revisions, US OOB and naval logistics. v0.9.2 UI/UX redesign is specified, not verified as implemented.

## 0. How to use this document

This is a consolidated project handover, combining project-owner requirements and decisions discussed in the Pacific Atlas ChatGPT project with repository documentation and the latest reviewed merged source. It is intended to orient Claude, Codex, ChatGPT research sessions and new contributors without requiring them to reconstruct the entire discussion history.

Read this document first, then inspect current code, `AGENTS.md` and the relevant subsystem documents before making changes. The source code, schemas and tests at the actual checkout determine current behavior. A future commit may supersede this snapshot. Do not mistake recommendations, test fixtures or future features for implemented functionality. Where the older repository documents conflict with newer source or decisions, flag and reconcile the discrepancy; do not silently assume the old description is authoritative.

Status conventions used here:
- **Owner direction:** a requirement or preference established in project discussions.
- **Implemented:** observed in merged source/documentation or its tests; this does not imply exhaustive real-world or production validation.
- **Provisional:** temporary test configuration, explicitly not established historical fact.
- **Planned:** requested or recommended, not verified as delivered.
- **Open:** known limitation, issue or dependency requiring resolution.

This file contains no credentials, private account tokens or unrelated personal context. It does not authorize repository publication, paid infrastructure or changes to active campaigns.

## 1. Product vision

Pacific Atlas is a browser-based, map-centered strategic multiplayer campaign simulation of the Pacific War, initially beginning on **8 December 1941**. It is intended for a Discord-based group of approximately 40 participants, with human players commanding military formations and human administrators/umpires managing the campaign.

The product is not a conventional turn-based hex wargame and is not intended to automate the entire war. It combines the functions of a historical geographical editor, a military order-of-battle database, an operational planning tool, a campaign state engine and a shared campaign administration application.

### Core goals

- Continuous geography: actual coordinates, distances, routes and terrain, rather than an artificial hex or square grid.
- Credible historical starting data and reusable military reference characteristics.
- Flexible human-directed operations on land, at sea and in the air.
- A centralized authoritative multiplayer campaign, with local and offline scenario editing retained.
- Human-controlled campaign time, approvals, intelligence and adjudication.
- Configurable game rules, not hard-coded historical assumptions or an inflexible ruleset.
- Efficient operation for thousands of military records and dozens of simultaneous users.
- A practical, understandable interface for players and administrators, not simply a technical editor.

### Development philosophy

Use English for UI, source code, tests, documentation and research deliverables. Prefer clear, simple, maintainable designs. Avoid overengineering and unnecessary dependencies. Expand capabilities incrementally, use existing domain functions, preserve working behavior, and add regression tests for demonstrated defects. Historical research is a separate workstream from software development. The software team verifies usability, integration and behavior, rather than independently redoing the historical OOB research.

## 2. Current implementation at a glance

| Area | State at snapshot |
|---|---|
| Geographic editor | Implemented: continuous MapLibre map, layers, vector editing, historical imagery, import/export, measurements |
| Military model | Implemented: hierarchical records, templates, physical positions, organization, inventories, map counters |
| Movement | Implemented: manual ground/naval routes, assessment, execution, terrain and infrastructure constraints |
| Campaign time | Implemented: regional clocks, scheduling, preview and commit, transfers, resource accounting |
| Air operations | Implemented: mission planning, allocations, flight phases, fuel, recovery, moving carriers and seaplane hosts |
| Multiplayer | Implemented: Fastify/PostgreSQL, Discord OAuth, SSE, authoritative changes and role-based access |
| Player participation | Implemented: restricted views, order proposals and approval, manual intelligence and adjudication |
| Reference catalog | Implemented: research import, evidence, conflicts, versioning, template application, completeness |
| Naval logistics | Implemented: administrative fuel transfer, embarkation, disembarkation, convoys, seaplane capacity |
| Opening OOB | Implemented source-derived draft: 2,668 records across five factions; not a historical accuracy certification |
| UI overhaul | Planned: dedicated pages, shared shell, routes, full-width OOB and improved player workflows |
| Hosted campaign | Open: live backend, real Discord sign-in, production networking and human playtesting not verified in chat |

## 3. Architecture and technical stack

### System structure

```mermaid
flowchart TB
  UI[React + TypeScript application] --> MAP[MapLibre GL JS / derived overlays]
  UI --> STORE[Zustand local store / shared client]
  STORE --> DOMAIN[Shared pure domain operations]
  STORE --> LOCAL[ScenarioRepository / IndexedDB]
  STORE --> API[Fastify HTTP API + SSE]
  API --> DOMAIN
  API --> PG[PostgreSQL authoritative rows]
  API --> AUTH[Discord OAuth2 / sessions]
  DOMAIN --> GEO[Terrain providers / GIS manifests / historical corrections]
  DOMAIN --> MIL[Military / movement / campaign / aviation / resources]
  UI --> CAT[Versioned historical reference catalog / separate IndexedDB]
  CAT --> DOMAIN
```

The diagram describes relationships, not a promise that every connection is an independent service. Local and shared modes use common domain logic; the server is optional in local mode.

### Stack and repository areas

| Area | Technology / responsibility |
|---|---|
| `apps/web` | React, TypeScript, Vite, MapLibre GL JS; editor and shared client |
| `packages/domain` | Zod-backed schemas and validation; geography, military, terrain, mobility, movement, campaign, aviation, resources, catalog |
| `packages/persistence` | Repository abstraction, IndexedDB persistence and catalog storage |
| `packages/terrain-data` | PAAT raster decoding, analytical providers, caching and registered datasets |
| `packages/shared-campaign` | Shared protocol, row mapping, restricted views, access control, participation |
| `apps/server` | Fastify, PostgreSQL, Discord OAuth2, sessions, authoritative operations, SSE |
| `scenarios/japan-oob` | Source snapshots, converters' outputs, opening scenario and provisional playable configuration |
| `tools` | Data conversion, GIS preprocessing, research-pack generation, deployment helpers and validation |
| `docs` | Architecture, subsystem guides, decision records, research specifications and milestone reports |
| `tests` and `apps/server/tests` | Vitest unit/domain tests, Playwright browser and shared tests, server tests |

Development uses pnpm, strict TypeScript and reproducible builds. Node 24 and pnpm 11.25.0 are documented in the current README; consult current package configuration and CI before choosing toolchain versions. Geographic operations use existing domain geodesic utilities and GIS preprocessing, not arbitrary pixel distances.

### Persistence and authoritative state

- Local editor: repository abstraction over IndexedDB, revision/mtime conflict protection, queued saves, portable import/export and undo/redo with compensating journal events.
- Shared campaigns: PostgreSQL record-level rows, transactional revision-checked changes, server-authoritative domain functions, per-campaign write serialization and SSE committed updates. Restricted clients receive server-built views, not the full scenario filtered in the browser.
- Portable scenario: current documentation refers to schema version 7, with additive changes and migration-on-read. Confirm actual schema before changing it. Participation records are shared-server data (`play.*` rows), not part of the normal portable scenario. Administration export is separate; restricted player exports are non-importable views.
- Reference catalog: separate browser IndexedDB database `pacific-atlas-catalogs`; transferable catalog JSON. Applying selected characteristics to a campaign is explicit. A centrally stored shared catalog remains a possible improvement, not a current requirement of the storage design.
- Frontend must never directly manipulate authoritative persistence or reimplement the simulation. Use existing domain operations through the store/repository or shared API.
- Preserve old files, stable record identifiers, user-defined properties and provenance. Document migrations and test compatibility before changing portable formats.

### Distribution

- Vite production build served as a static frontend (Vercel configuration exists).
- Standalone HTML build `dist/Pacific-Atlas.html`, including bundled geography, application assets and notices, remains supported. It is not dependent on the backend for local editing. Browser file-origin storage behavior varies; a localhost HTTP server can provide stable IndexedDB origin.
- Optional Fastify backend and persistent PostgreSQL hosting (Render blueprint present); Vercel rewrite `/api/v1/:path*` targets the configured Render backend. API responses must not be cached across users. Do not treat committed deployment configuration as proof of live service operation.
- Shared campaign authentication uses Discord OAuth2 with PKCE and secure sessions; preserve server validation, secure cookies and same-origin protections.

## 4. Geography, GIS and map representation

### Owner direction

Use MapLibre GL JS, center the opening map in the Philippine Sea (initial fictional sandbox documented at 130° E, 17° N). Use detailed modern geographic reference where useful, alongside historical geography and optional relief. Geography must be continuous and usable for operational planning across the entire Pacific and Asian theater, including the antimeridian.

### Separate visual and analytical geography

The visual basemap is for interpretation and interaction, not the movement engine's source of truth. OpenFreeMap/OpenStreetMap-derived styles, Natural Earth fallback and optional Mapterhorn relief provide visual context. Historical sheets may be registered as georeferenced raster overlays with metadata, attribution, ordering, opacity and zoom settings.

The analytical system uses versioned, documented datasets and scenario corrections. Modern elevation, land cover, water and coastlines form a baseline; dated historical corrections replace inappropriate modern features; campaign changes take precedence over historical corrections. Equal-precedence inconsistencies should be visible, not silently resolved. Analytical providers are independent of MapLibre and React. PAAT browser tiles are a documented implementation decision, with QGIS/GDAL/GeoTIFF or other appropriate preprocessing inputs.

Use real vector geometry for roads, railway lines, rivers, coastlines, waterways, bridges, facilities, boundaries and occupation. Do not automatically assume a modern transportation network existed in 1941. Modern roads may be provisionally imported and labeled as such. Use actual geodesic distances, continuous lines and geometry-aware intersections, including holes and date-line crossings.

### Infrastructure rules

- Routes are manually plotted; users may snap or trace existing road/rail features. No automatic pathfinding is required in the initial game.
- Historical roads and railways constrain the applicable movement modes; account for surface, condition, slope, terrain, crossings and unknown data.
- Owner direction: road/rail intersections with rivers generally imply a bridge unless a ford, ferry, absence or other override is documented. Crossings should be identifiable and damage/repair can affect movement. Registered crossings and dated conditions have stable references.
- Continuous land/water geometry is important for maritime movement. Coarse land/water data must produce warnings/unknowns rather than unjustifiably block a valid passage. Fine evidence or approved scoped assumptions determine feasibility.
- Historical and campaign corrections are editable and date-sensitive. Analytical samples and previews are derived overlays, not independent authoritative geometry.
- Pilot regional terrain and shoreline packages exist (Singapore/Johor, Luzon and related coverage). Full-theater high-resolution historical coverage is not complete. Keep dataset delivery versioned, attributed and separable from application code.

## 5. Military model and hierarchy

The domain uses discriminated military records for factions, commands, ground formations, naval formations, ships, air units, installations and reference templates. IDs must remain stable across imports, updates and exported scenarios.

### Independent relationships

Maintain independent concepts for:
- **Administrative organization:** permanent or source-established parent organization.
- **Operational organization:** temporary operational assignment and control relationship.
- **Command assignment:** command authority and responsibility.
- **Physical organization:** what moves together, independent of administrative links.
- **Hosting:** a unit physically aboard a vessel or at an installation.

Physical position can be independent, formation-relative, hosted or unresolved as supported by the schema. Use actual geographic poses rather than assuming that a hierarchy determines location. Naval formation members retain relative arrangements and rotate with heading. Ground formations are dispersed by default; they may be physically grouped for movement when explicitly configured. Hosting and attachment are not identical to organizational assignment.

### Composition and aggregation

Separate templates (reference characteristics) from individual records (actual state). An entity can override template values for its own configuration. Maintain original source quantities and evidence. Direct personnel/equipment contributions and reported aggregate subtotals must not be counted twice. Reported, modeled, authorized, present, operational and damaged quantities have different meanings. Unknown is not zero. Do not infer readiness or invent a complete equipment breakdown from a broad category total.

### Map display

Derive counters from true resolved poses and current zoom/display policy. Same-location units use stacked counters with counts, selectable lists and hit cycling. Zoom-based detail, selection, filtering, formation expansion and isolation must never change authoritative coordinates. Show physical and organizational context clearly.

## 6. Campaign mechanics and administration

### 6.1 Human-directed movement

Ground and naval movement uses manually authored routes, reviewable route assessments, explicit departures and execution driven by campaign time. Structural changes and changed dependencies may invalidate previously assessed orders. Preserve route geometry and references for review; do not silently replace a player's route.

Ground movement uses configurable profiles for road/off-road movement, terrain, slopes, crossing loads, duty cycles, mode transitions and railway loading/unloading. The slowest physical mover constrains a formation. Unknown data is handled by explicit policy (Strict, Warning or Assumption); no hidden universal multiplier of 1.0. Railway transport requires appropriate mode transitions and infrastructure.

Naval movement uses speed and fuel characteristics, with documented speed-dependent consumption where available. Avoid extrapolating or inventing a fuel curve when the source data are insufficient. A fleet's speed is constrained by its physical members. Navigation respects analytical land/water restrictions and scoped administrative decisions. Movement, position and organizational grouping should remain independent.

### 6.2 Regional campaign clocks

The administrator controls simulated time independently for campaign regions. These are campaign progression clocks, not real-world time zones. Keep per-subject simulation timestamps and avoid progressing or billing a subject twice.

- Preview the effects of advancement, then explicitly confirm.
- Scheduled departures and ongoing operations advance using the relevant region time.
- Pending regional transfers wait for destination time to catch up, unless an explicit audited exception is allowed.
- Administrative repositioning/correction is not automatically simulated movement and should not silently consume fuel or campaign time.
- One long advance and several equivalent shorter advances should agree within appropriate numerical tolerances.
- Dated infrastructure changes can interrupt and later resume movement within a single advancement; a v0.9.1 fix addresses bridge repairs during an advancement.
- Surface completed, blocked, interrupted and continuing operations, consumption and exceptions in usable summaries.

### 6.3 Aviation

Air units belong to organizational commands and can be hosted at airfields, ships or naval formations. Aircraft-type specifications are separate from present/operational/damaged/allocated aircraft quantities. Host compatibility, capacity, condition, fuel and mission feasibility must be explicit. The engine represents preparation, launch, outbound, station, return and recovery phases as applicable, including moving-carrier recovery. Use actual host state at the relevant simulated time, and account for fuel once without duplicating debit. Preserve current mission state and flag changed characteristics for review.

External fuel figures are absolute values for a documented tank configuration; internal fuel capacity excludes external tanks. Keep different tank fits separate, select a consistent configuration, and never infer combat radius by simply halving a published range. Seaplane-host capability is distinct from conventional carrier capability. No automated mission effects, reconnaissance detection or combat resolution are required for the initial campaign.

### 6.4 Resources and logistics

Use typed resource definitions, explicit canonical units, capacities, reserves, quantities and consumption. Distinguish stored quantities from design capacity. Prefer composition-based resource accounting where justified by researched evidence rather than assigning all divisions the same fixed quantities. Avoid overlap between aggregate formation consumption and personnel, animal, vehicle or subordinate consumption. Do not turn unverified historic allowances into universal gameplay rules.

Owner preference: avoid unnecessary naval supply micromanagement; naval fuel is the main immediate naval resource requirement. Historical evidence may be retained without making every supply category a simulation mechanic. Detailed ammunition expenditure, automated supply distribution and combat remain outside the initial scope.

### 6.5 Naval transportation (merged PR #16)

New administrative operations cover ship-to-ship/fleet fuel transfer, embarkation and disembarkation of ground and air units, and abstract convoys. Embarked units follow the host. Air units carried by a non-aviation-capable host are cargo, not operational squadrons. Conventional and seaplane slots are separate. Known troop capacity can warn or block under capacity policy; unknown capacity is explicitly unverified.

Abstract convoys may have an administrator-specified speed, without pretending actual ship capacity is known. An emptied abstract convoy is removed unless it retains ships. Transfer distances are reported, but not constrained; loading/unloading/transfer duration and geographical proximity are not fully simulated. These operations currently need to be understood as manual administrative abstractions, not fully modeled logistics. Review resource conservation/rounding, expanded fleet receiver revision coverage, transport capacity and geographical restrictions before competitive play. Do not silently invent new operational rules during the UI milestone.

## 7. Multiplayer model and security

### Roles and authority

- Owner: campaign administration, membership and configuration; cannot be removed/demoted through ordinary membership operations.
- Administrator/umpire: authoritative campaign management, order review, advancement, adjudication and intelligence.
- Player: permitted forces and information; propose orders and request supported actions; no direct unrestricted simulation execution.
- Observer: permitted read-only campaign information.

Grants support faction/record/organizational-branch scope and view/edit/order authority. Organizational inheritance is not physical attachment. The most specific applicable rule controls; deny wins at equal specificity. Edit/order imply appropriate view authority. Visibility can vary by category (identity, position, composition, strength, inventories, readiness, orders, intelligence, etc.) and audience.

### Order lifecycle

Players prepare proposals; the administrator reviews, approves, modifies, requests revision or rejects. Authoritative executable orders are created on approval, using current eligible state. Submission history is immutable. Approval reversal preserves history and marks the submission Reversed rather than leaving it falsely Approved. Related execution states, cancellation and interruption must remain consistent. Dependent orders cannot be blindly batch-approved together. Campaign progression remains server-authoritative.

### Information model

- Restricted views are constructed on the server, with per-viewer SSE diffs and reset on access changes. Hidden and nonexistent records must be indistinguishable to unauthorized users.
- Player intelligence represents reported observations, not live authoritative enemy positions. Reports can carry observation time, source, confidence, uncertainty and audience-specific disclosure. Human administrators publish or adjudicate information.
- No hidden identifiers, coordinates, strengths, routes, resource quantities, messages or authoritative objects in restricted clients, caches, search results, export, summaries, diagnostics or map overlays.
- The v0.9.1 security audit replaced many nested object copies with explicit field allowlists, added canary tests and improved reversal/permission handling. Residual concerns include hosted passengers revealing a hidden host's position, template names in free text and campaign revision side channels. Information already disclosed cannot be recalled. Do not describe security as conclusively proven.
- The unrestricted testing mode deliberately exposes the scenario; never confuse it with the restricted competitive mode.

## 8. Historical data and the reference catalog

### 8.1 Separate three layers

| Layer | Examples | Rule |
|---|---|---|
| Historical characteristics | Aircraft speed/fuel, ship design displacement, runway dimensions, vehicle capacity | Reusable evidence-based catalog, independent of campaign state |
| Gameplay configuration | Duty cycle, terrain multipliers, fuel reserves, loading times, administrative policies | Explicit configurable assumptions, not historical fact |
| Current campaign state | Unit positions, quantities, inventories, damage, orders, readiness | Mutable authoritative scenario data |

A template update must not silently change an active campaign. Preview affected records and operations, preserve scenario overrides and current quantities/damage/positions, and journal the application. Historical data must remain reusable beyond December 1941.

### 8.2 Research workstreams

Separate project chats research aviation, naval classes, ground formations/equipment/mobility, logistics/resources and installations. Historical geographical infrastructure is a further planned workstream (historical transport networks, boundaries, overlays, terrain corrections). Research and coding can progress independently. The user supplies original OOB spreadsheets; do not conflate usability testing with historical verification of source values.

All research must preserve exact variant identity, stable IDs, original observations/units, sources, dates, conditions, confidence and unknowns. Prefer primary technical and archival documentation, then credible specialist references. Preserve conflicting observations, avoid manufactured precision, do not equate design capacity with actual inventory, and mark estimates or derived values as such. Use the actual schema's status vocabulary and units, not a research prompt's older proposed names.

### 8.3 Official interchange

- Research dataset: `pacific-atlas-research`, format version 1.
- Characteristic dictionary revision: **4** at this snapshot.
- Existing published research pack inventory fingerprint: **`2tw8-hnytc`**, based on the earlier 2,202-record scenario. This is not the fingerprint of the expanded opening OOB. Preserve it on datasets prepared against it until intentionally reconciled.
- Files: `docs/research/RESEARCH_SPECIFICATION.md`, `briefs/`, `inventories/`, `schemas/characteristics.json`, `schemas/research-dataset.v1.schema.json`, `examples/`.
- Catalog interchange is separately named `pacific-atlas-catalog`. JSON primary; CSV observations supported. The schema uses explicit statuses Reported, Estimate, Unknown and Not applicable; Unknown is null, not 0. Reported observations must cite evidence. Check the schema for complete requirements and confidence fields.
- Import: validate, ID-based match, flag ambiguous names/aliases, preview conflicts, choose strategy (Add only, Upgrade, Overwrite with approval, Evidence only), commit atomically with provenance and version, allow appropriate reversal. Preserve every observation regardless of which value is selected.
- Applying research to templates is separate from catalog import. Mobility/resource observations are currently reference-only; authorized equipment is preserved but not automatically applied. Some already-classified ships require explicit catalog linkage. Catalog values do not automatically fix active operations.

### 8.4 Current research field decisions

Aviation: retire minimum runway length and reconnaissance-specific range as aircraft fields (airfield runway information remains relevant). Preserve retired evidence. Distinguish internal fuel and external tank capacity; add external-fuel range/radius and configuration, passenger and cargo capacity, and a seaplane flag. Record a consistent external tank fit rather than combining figures from several configurations.

Naval: use standard displacement in metric tonnes; retire full-load displacement and fuel type from requested research. Use unified naval fuel resource. Include overall length, seaplane capacity, troop capacity, cargo mass and volume, aviation fuel capacity, tanker capacity, commissioning date. The class date is the first vessel's commissioning date, with individual overrides. Distinguish propulsion bunkers, transferable tanker cargo, aviation fuel, conventional aircraft and seaplane slots. Preserve retired evidence on import/read. Use the dictionary's actual field keys.

### 8.5 Urgent research inventory synchronization

The US addition expanded the scenario, but the checked-in generated research pack still uses the old inventory fingerprint and counts. Regenerate against integrated main with `pnpm research:pack`, preserve stable existing IDs and create a machine-readable old-to-new inventory difference. Identify only new entries, changed mappings and genuinely affected observations. Do not restart completed research. Retain evidence and maintain backward compatibility with already generated batch datasets and their consolidated JSONs. Validate against the current schema; verify import behavior as well as schema validity.

## 9. Opening scenario and source policy

The source-derived opening scenario begins on 8 December 1941. The built-in `/japan1941` name is legacy; the scenario now includes five factions. The source snapshots and conversion scripts must be preserved alongside the generated scenario. A user's saved local copy does not automatically receive later OOB additions; use appropriate military imports or a fresh built-in instance.

| Current record kind | Count |
|---|---:|
| Ground | 1,325 |
| Command | 228 |
| Faction | 5 |
| Equipment type | 20 |
| Air | 216 |
| Installation | 96 |
| Aircraft type | 96 |
| Naval formation | 111 |
| Ship | 527 |
| Ship class | 44 |
| **Total** | **2,668** |

Factions: Empire of Japan, Republic of China, British Commonwealth, Netherlands, United States. These counts come from `scenarios/japan-oob/review.json` at the pinned commit. Research inventory entries need not equal template or unit counts: deduplication, class identification and generic categories matter.

US import added 466 records including 110 ground, 43 air, 205 ship, 25 naval formation, 41 command, 22 aircraft templates, 15 installations, 4 equipment types and 1 faction. Of the 205 ships, 42 are named and 163 are unnamed hulls from count/class/role rows. Preserve 1942 reinforcements as source evidence outside the opening roster. The US-only military import supports existing saves.

Use source-derived scenario data with confidence and provenance. Representative city/region/base anchors, inherited deployments and owner-directed approximations are not exact historical positions. Source discrepancies remain visible rather than silently corrected. No historical accuracy audit is implied by a successful converter or game-usability test.

The provisional playable package is only a test aid. The original playable copy and historical joint roster have evolved at different times; verify their actual coverage instead of assuming they are identical. Do not apply arbitrary Japanese provisional values to all factions in a real campaign. Disposable acceptance fixtures can be used with prominent labels and no permanent changes to source quantities. Historical research replaces provisional fields explicitly.

## 10. v0.9.2 — comprehensive UI/UX overhaul (owner-requested)

The next major development priority is a comprehensive visual and organizational overhaul while independent historical research continues. **Dedicated pages are mandatory**, particularly a full-width Order of Battle. The map is a peer workspace, not the permanent container for every administrative function. This is not merely a CSS refresh. The current frontend has a modal-centered military workspace, competing map inspector panels, and separate local/shared navigation patterns. No pushed UI overhaul branch was observed at this snapshot.

### Proposed information architecture

Group dedicated pages under coherent primary navigation, adapted to role and permission:

| Primary workspace | Pages and functions |
|---|---|
| Overview | Campaign situation, pending decisions, alerts, activity and operational summaries |
| Map | Strategic map, layers, forces, overlays, spatial editing and route plotting |
| Forces | **Order of battle**, command organization, ground forces, naval forces, air forces, installations, individual record details |
| Operations | All operations, ground/naval movement, air missions, player submissions, order review, departures, executions, adjudication |
| Intelligence | Contacts, reports, uncertainty, history and disclosure |
| Logistics | Fuel, supplies, formation/installation inventories, capacity, reserves, shortages, replenishment |
| Reference database | Aircraft, ships, ground templates, equipment, installations, mobility/resources, imports and completeness |
| Administration | Campaign settings, regional clocks, participants, permissions, geography/datasets, rules, import/export and history |

Exact grouping and route names may be refined following actual browser audit. Provide a simplified player shell (Overview, Map, My forces, My orders, Intelligence, Resources, Activity) and read-only observer experience. Major pages must not require opening dialogs. Modal dialogs remain appropriate for confirmations and short contextual edits.

### Application architecture and navigation

- Unified shell for local/shared modes with campaign identity, simulated time, regional context, role and save/connection state.
- Real routing: deep links, direct URLs, reload, browser history, existing built-in routes and standalone/offline compatibility. Use hash navigation/fallbacks where needed. Do not leak whether unauthorized entity routes exist.
- OOB and map integration: Locate on map, Open in OOB, Open formation details; preserve selected records, hierarchy expansion, filters, sorting, map camera and unsaved drafts as appropriate.
- Full-width OOB: expandable command tree, sortable/filterable table and collapsible detail pane; search, multi-select, bulk edits, entity creation/reassignment and permitted exports; usable with 2,668+ records.
- Dedicated formation, operation and installation detail pages. Keep primary information understandable, advanced properties available via secondary sections. Distinguish direct/aggregate/authorized strength and current state/reference characteristics.
- Map remains visible for spatial tasks. Collapsible/resizable panels, clear active interaction mode, finish/cancel/Escape, legend, contextual actions and coordinate-preserving counters. Do not require an always-present map on a database page.
- Operations: guided movement and air mission workflow, understandable feasibility diagnostics, queue/list filters, clear order lifecycle, full-width order review with map preview and batch actions. Advancement preview and committed results must be unmistakable.
- Integrate new naval logistics panels and capacity/embarkation/convoy/seaplane/fuel transfer controls into the appropriate pages. Label manual administrative changes distinctly from simulated operations.
- Catalog imports should explain validation, conflicts, evidence, mapping and template application without requiring users to edit raw JSON. Provide actionable completeness links.
- Permissions administration should explain effective grants/inheritance, and preview restricted views using server-generated read models.

### Visual design and usability

Owner priority order: usability, understandability, information architecture, workflow efficiency, visual hierarchy, consistency, accessibility, performance, visual polish. Suggested design direction (not a fixed owner color specification): professional dark slate/charcoal, restrained brass/sand accent, readable neutral typography, compact data-dense tables and consistent semantic states. Avoid camouflage, excessive decoration, giant cards, or styling that hides essential information. Use shared design tokens and reusable components, not independent per-feature design systems. Color is never the sole status indicator. Explicit units and meaningful unknown/provisional markers are required. Avoid invented progress or readiness percentages.

Audit actual rendered application before redesign. Capture before/after desktop and laptop screenshots (1920x1080, 1440x900, 1280x800, 1024x768), tablet landscape and mobile player views. Desktop administration is the primary design target; mobile player participation should remain practical. Aim for WCAG 2.2 AA where feasible, keyboard navigation, focus management, appropriate touch targets and accessible alternatives. Measure actual workflows and performance rather than inventing usability results. Preserve existing meaningful tests and update selectors rather than deleting assertions.

### Suggested coordinated workstreams

A owns routing, information architecture, shell, design tokens/components, map, OOB and force browsers. B owns overview, operations, movement, aviation, review, advancement, logistics and intelligence. C owns reference catalog, data completeness, administration, permissions, geography, history and simplified player participation. B/C can audit in parallel but share A's foundation rather than inventing incompatible layouts. Use dedicated branches/worktrees and integrate against current main. Keep historical research independent.

## 11. Infrastructure, performance and deployment

### Target and observed evidence

The target is roughly 40 connected participants, including multiple administrators, players with different grants and observers. The v0.9.1 deployment team ran controlled Docker experiments against real PostgreSQL and the then-current 2,202-record scenario, not a verified hosted service. Representative developer-reported p95 results:

| Measurement | 0.1 CPU | 0.5 CPU | 1 CPU |
|---|---:|---:|---:|
| 40 concurrent snapshots | 12.287 s | 1.980 s | 1.207 s |
| Concurrent admin edits | 43.693 s | 8.288 s | 2.876 s |
| Edit-to-client delivery | 53.802 s | 10.604 s | 4.042 s |
| 30 simultaneous player orders | 250.694 s | 39.561 s | 19.698 s |
| Peak server memory | 228 MiB | 229 MiB | 242 MiB |

CPU is a demonstrated bottleneck, not memory at this workload. One CPU core is a suggested initial full-campaign hosting target, not a guarantee of adequate performance after roster growth. Free hosting may be useful for setup and small tests; confirm actual provider limits, persistence/expiry and latency before deciding. Do not purchase services without owner approval. Avoid distributed infrastructure unless measured requirements demand it.

Implemented optimizations include per-campaign write queues, longer SSE idle checks with immediate commit wakeups, shutdown with open streams, connection-pool overload responses and cached physical-root indexing. Maintain transactional consistency and restricted-view security when optimizing. Benchmark against the new 2,668-record roster and eventual larger campaigns. Test realistic concurrent orders, batch review, reconnection, revocation, restart and backup/restore.

### Deployment acceptance remains open

Verify actual hosted backend health, frontend API proxy, real Discord sign-in/out, secure cookies, SSE streaming and reconnect, import body limits, membership and restricted roles, production backup/restore, restart and a complete multiplayer campaign exercise. The merged Vercel/Render configuration does not prove this has happened. Previous tests exercised local PostgreSQL and automated clients; no independently verified hosted human playtest has been established.

## 12. Development process and verification

### Team organization

The project owner coordinates development using Claude and Codex in separate threads/worktrees, with ChatGPT project chats doing historical research and repository review. Do not assume other chats or agents share uncommitted local files. Publish agreed schemas and handover context in repository docs; pin commits when reviewing. Historical research threads should keep a master inventory, batch datasets, consolidated game JSON and evidence. Software threads should not independently redo historical research.

When reviewing the latest changes, check main, relevant branches, merged/open PRs, individual CI steps and the actual source/tests, not just developer summaries. Distinguish what is merged, what is only on a remote branch, and what may be unpushed. When giving instructions to a coding agent, include the actual current baseline and any parallel changes to integrate. Do not claim independent execution of tests based on a green CI badge alone.

### Validation checklist

Consult current package scripts and CI workflow for exact commands. Documented/common checks:

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm lint
pnpm test
pnpm test:server
pnpm --dir apps/server test
pnpm --dir apps/server build
# Production validation requires appropriate disposable PostgreSQL configuration:
node apps/server/tools/validate-production.mjs
pnpm build
pnpm exec playwright install chromium
pnpm test:e2e
pnpm test:shared
pnpm build:offline
pnpm test:offline
```

`pnpm oob:japan` regenerates scenario and military imports from the source snapshots. `pnpm research:pack` regenerates research inventories, dictionaries, briefs, schema and fictional examples. These commands may modify generated files: inspect diffs, validate IDs and commit only intended changes. Do not run destructive production checks against real campaigns. Use disposable databases and fictional operational fixtures. README documents `PW_DISABLE_TS_ESM=1` for pinned Playwright on Node 24; use the actual current configuration.

Latest integrated main CI at the snapshot passed typecheck, lint, unit tests, server suites including real PostgreSQL, production validation, frontend build, browser/shared tests and offline build/tests. This is a hosted CI observation, not an independently executed local test run. New UI work must include actual rendered screenshots, route navigation acceptance, preservation of workflows and security regression tests.

## 13. Current priorities and open backlog

### Immediate

1. Synchronize research pack with the expanded opening OOB; preserve existing IDs and produce the inventory delta. Coordinate dictionary revision 4 with existing research batches. Avoid losing source evidence or unnecessarily restarting research.
2. Carry out the requested v0.9.2 UI overhaul on current main, including dedicated pages and proper routing, with OOB as a central deliverable. Integrate newly merged naval logistics controls and respect restricted views.
3. Continue independent historical research and consolidated schema-validated dataset delivery. Apply data only via previewed catalog workflow; expose real operational gaps.
4. Verify hosted multiplayer and real Discord/network behavior; preserve offline and local compatibility.

### Before first operational competitive campaign (suggested v1.0 acceptance)

- Resolve remaining security disclosure concerns, including host-position implications and template-name text leaks. Extend regression coverage for summaries, routes, search, navigation, caching and permission loss.
- Review naval administrative abstractions, aggregate capacity, resource conservation, rounding and revisions. Make intentionally manual rules explicit.
- Complete useful integration of researched mobility/resource characteristics and equipment reference data without corrupting historical evidence or active campaign state.
- Establish approved gameplay configuration, sufficient historical data and relevant geography coverage. Do not treat missing optional historical detail as a blanket release blocker; distinguish operationally blocking fields.
- Test the expanded joint campaign with actual hosted backend, representative players/admins, opposing factions, orders, approvals, ground/naval/air execution, regional clocks, resource consumption, intelligence, adjudication, notifications and correction/reversal.
- Benchmark the larger roster and confirm hosting capacity, backups and restore. Consider shared catalog storage if multiple administrators need coordinated edits.

### Later / explicitly outside current UI milestone

Automated combat resolution, automatic pathfinding, automated intelligence generation/detection and detailed radar/reconnaissance simulation, automated logistics distribution, automatic campaign time progression, AI-controlled factions, speculative large-scale infrastructure and detailed ammunition simulation are not requirements of the current milestone. Human adjudication and configurable mechanics come first. These can be reconsidered only when the project owner establishes requirements.

## 14. Repository documentation map

Start with [README.md](README.md), [AGENTS.md](AGENTS.md), [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), [docs/DECISIONS.md](docs/DECISIONS.md) and this file. The following paths are relative to a proposed root-level placement of `PROJECT_CONTEXT.md`.

| Topic | Authoritative supporting documents |
|---|---|
| Architecture and format | `docs/ARCHITECTURE.md`, `docs/DATA_MODEL.md`, `docs/PAAT_FORMAT.md` |
| Geography and analytical data | `docs/MAP_SYSTEM.md`, `docs/TERRAIN_DATASETS.md`, `docs/TERRAIN_ANALYTICS.md`, `docs/HISTORICAL_TERRAIN_CORRECTIONS.md` |
| Military organization | `docs/MILITARY_DOMAIN.md`, `docs/DATA_MODEL.md` |
| Movement and infrastructure | `docs/MOVEMENT_ORDERS.md`, `docs/MOVEMENT_EXECUTION.md`, `docs/GROUND_MOBILITY.md`, `docs/INFRASTRUCTURE_CROSSINGS.md` |
| Time and resources | `docs/CAMPAIGN_CLOCKS.md`, `docs/RESOURCES.md` |
| Aviation | `docs/AIR_OPERATIONS.md` |
| Multiplayer, authority, hosting | `docs/MULTIPLAYER.md`, `docs/PERMISSIONS.md`, `docs/DEPLOYMENT.md` |
| Historical data | `docs/REFERENCE_CATALOG.md`, `docs/research/RESEARCH_SPECIFICATION.md`, `docs/research/schemas/` |
| Scenario sources and usage | `scenarios/japan-oob/README.md`, `review.json`, `ACCEPTANCE.md`, `PLAYABLE.md`, `source/` (within scenario directory) |
| Recent milestone validation | `docs/V0_9_0_REPORT.md`, `docs/V0_9_1_SECURITY_REPORT.md`, `docs/V0_9_1_THREAD_B_REPORT.md`, `docs/V0_9_1_DEPLOYMENT_REPORT.md` |

Relevant merged PRs: [#13 v0.9.1](https://github.com/Guilhermelcb/pw/pull/13), [#14 aircraft/naval characteristics](https://github.com/Guilhermelcb/pw/pull/14), [#15 US OOB](https://github.com/Guilhermelcb/pw/pull/15), [#16 naval logistics](https://github.com/Guilhermelcb/pw/pull/16). The latest source at time of writing is available at [pinned repository tree](https://github.com/Guilhermelcb/pw/tree/9d454f7cadec29c35019c267daac4a3cdc0bf740).

## 15. Handover maintenance and limitations

This consolidated document is a snapshot, not a replacement for exact domain specifications. It incorporates project conversations and reviewed repository sources. Current implementation and counts were checked against merged code, source reports, scenario review data and CI; no independent application execution, current live deployment check, historical OOB accuracy audit or unpushed workspace inspection was performed for this handover. Some earlier documentation (`REQUIREMENTS.md`, `GAME_RULES.md`, `ROADMAP.md`, parts of `ARCHITECTURE.md`, `AGENTS.md`) still describes older milestones; later reports and code supersede those descriptions. The inventory fingerprint discrepancy is explicitly unresolved here.

Owner-directed requirements include continuous geography, manual routes, administrator-controlled time/approval/adjudication, separate organizational and physical relationships, independent historical research, practical scale, and dedicated full-width OOB/major pages. Suggested navigation grouping, visual aesthetic, exact routing, version labels, hosting target and suggested milestone sequencing are proposals or reversible implementation decisions, not all explicitly approved rules. Consult `docs/DECISIONS.md` for other implementation choices made without owner guidance.

When accepting major changes, update this snapshot's commit/date, implemented/planned states, counts, schema revisions, inventory fingerprint, known blockers and next milestone. Keep detailed rule semantics in subsystem documents, not duplicated here. A concise root `AGENTS.md` can direct coding agents to read this file and the relevant technical documents; do not replace its existing development constraints without review. The purpose is to make project continuity durable across agents and conversations.
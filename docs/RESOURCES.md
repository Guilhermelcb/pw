# Resources and consumption

v0.6.3 tracks naval fuel, ground fuel, aviation fuel and general supplies for military entities. Movement and campaign advancement consume them. Previews show the consumption before anything changes. Ammunition rows are kept unchanged and are not consumed.

## Resource catalog

| ID | Name | Base unit | Other units |
| --- | --- | --- | --- |
| `ship-fuel` | Ship fuel | t | kg |
| `ground-fuel` | Ground fuel | L | m3, kL |
| `aviation-fuel` | Aviation fuel | L | m3, kL |
| `general-supplies` | General supplies | t | kg |

Scenario resource definitions in `military.settings` can replace every built-in except `ship-fuel`. Quantities are converted to the base unit for consumption, and an inventory row keeps the unit it was entered in.

## Inventories, capacity and reserves

An inventory row has a resource, a unit, an optional quantity, an optional capacity and an optional `reserve`. **A blank quantity is unknown, which is different from zero.** An unknown inventory is listed in previews as untracked and is never charged, so no figure is invented.

Capacity is taken from the first of these that is set:

1. the inventory row;
2. the entity's `resourceProfile.capacities`;
3. the template's `resourceProfile.capacities`;
4. for ship fuel only, the ship class `fuelCapacityTonnes`.

Reserves follow the same order. Movement stops when an inventory reaches its reserve, so the reserve is never used for movement.

## Consumption rules

`resourceProfile.rules` on a template or an entity holds consumption rules:

| Field | Meaning |
| --- | --- |
| `resourceId` | The resource consumed. |
| `activity` | `Moving`, `Loading`, `Unloading`, `Waiting` or `Stationary`. |
| `perHour` | Base units per hour of that activity. |
| `perKm` | Base units per kilometre moved, for `Moving` only. |
| `modes` | Movement modes the rule applies to. Without it, a `Moving` rule applies to every mode except railways. |
| `terrainModifiers` | Multipliers by dominant terrain class. A missing class means ×1. |
| `status`, `note` | Provenance, for example `Demonstration`. |

An entity rule replaces the template rule for the same resource and activity. `Loading`, `Unloading` and `Waiting` fall back to the `Stationary` rule when no specific rule exists. **Nothing is consumed without a rule.** A nonmotorized unit without a fuel rule uses no fuel. A railway leg uses no ordinary ground fuel unless a rule names the railway mode. No historical rates are built in.

### Ship fuel

Each ship consumes its own fuel from its class `fuelProfile` (speed in knots against tonnes per hour). Values between two profile points are interpolated linearly. A speed outside the profile is unknown and is never extrapolated. An unknown rate blocks movement only for a ship whose fuel quantity is tracked. Rules cannot replace a ship's moving fuel use.

## Who consumes

Consumption follows authoritative ownership, so nothing is counted twice:

- The moving consumers of a subject are its active participants that hold their own resources: ships, the formation itself when it holds inventories, and attached units.
- Attached regiments consume their own inventories. A division's totals are derived and are never charged.
- In a naval formation every ship consumes its own fuel. A controller without ships of its own consumes nothing.
- Independent subordinates do not consume because their parent moves. They consume only when they move themselves.
- Hosted aircraft and embarked units do not consume because their carrier moves. They are stationary for the whole window.

Derived formation totals (shown as "Derived totals (not authoritative)") are computed for display only.

## Movement and exhaustion

During a manual advance or a campaign advance, consumption accrues alongside the movement engine:

- **Moving** is charged by time and distance at the actual speed, mode and dominant terrain of each interval.
- **Loading and unloading** are charged by their transition time.
- **Waiting** is charged for simulated time while an execution is open but stopped.
- Time spent at a regional boundary waiting for synchronization is not simulated yet, so it is never charged.

If a consumer would go below its reserve, the engine computes the largest distance and time that it can still cover, stops the whole subject there and reports, for example, "Resources exhausted: Tern Task Force · Skua reached its reserve of 4 t." Only the fuel actually used is consumed. Completed movement is kept, the execution is blocked, and the clocks continue to the target. A formation does not detach a ship that runs out.

## Stationary consumption

In a campaign advance, every entity with a `Stationary` or `Waiting` rule is charged for the simulated time its root did not spend moving:

- For a root that moved, this is the campaign time minus its active time.
- For any other root, it is from its subject time to the target.

Stationary use is not limited by reserves. A quantity that would go below zero stops at zero and records "Shortage: … ran out at …" with an approximate time. Manual per-execution advances charge only movement, transitions and waiting. Administrative repositioning, edits and replenishment charge nothing, and consumption is never charged retroactively for time before an advance.

## Inspecting and replenishing

The **Resources** section of the military inspector shows each consumer's quantity, capacity, fill, use while moving, endurance and range at a planning speed and mode. It also names the limiting unit or ship. For naval subjects the planning speed defaults to the slowest cruising speed.

**Replenish or correct** can fill to capacity, add a quantity, set a quantity or mark it unknown, with an optional reason. Each change is one atomic commit with a **Resource replenishment** journal event and can be undone. Rules and capacities are edited in the record form, and terrain modifiers through JSON import.

Movement and campaign previews list consumption per entity, shortages, the limiting entity and untracked inventories. Confirmed advances record the changed inventories in their journal event with the codes **Resource consumption** and **Resource exhaustion**.

## Demonstration

**Campaign clocks sandbox** includes fictional values labelled "Fictional demonstration value, not a historical figure":

- **Tern Task Force** is limited by Skua, which carries little fuel above its reserve.
- **Brass Motor Regiment** and **Copper Motor Brigade** use ground fuel by distance. Copper's railway leg uses none.
- **Ash** and **Fern** regiments use general supplies while moving and while stationary.
- **Lark Company** uses supplies while stationary.
- **Puffin Flight** holds aviation fuel for later air operations.

## For air operations

Aviation fuel already exists in the catalog. Air missions can reuse the engine without changing it:

- `ResourceActivity` is an open string. Add a `Flight` activity and rules with `perHour` or `perKm` against `aviation-fuel`.
- `new ResourceTracker(records, settings, consumers)` gives `rates(context)`, `maxSeconds(rates)` and `maxMetres(rates, metresPerHour)` to cap a mission at its reserve, `charge(...)` to record use and `summary()` for previews.
- `applyConsumption(records, summary, settings)` writes tracked use to the records. `consumptionChanges(summary)` produces the journal fields.
- Hosted aircraft are already excluded from carrier movement and charged as stationary. A sortie should charge the aircraft that fly, from their own inventories, and the squadron or host should not be charged as well.
- Campaign previews carry `resources` and include it in the outcome digest. `SubjectAdvance` carries `resources` and `activeSeconds`.
- Schema version 7 is in use. A portable format change for air missions should move to version 8 with a documented migration.

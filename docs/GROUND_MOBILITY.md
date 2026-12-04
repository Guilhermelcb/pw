# Ground mobility and naval speed

Movement rates are **game rules supplied by the project owner**. The editor stores them in the scenario's `mobility` collection and never invents a value. Profiles in the sandbox have status `Demonstration`. They are fictional and are not historical rates or approved rules.

Speeds are stored in metres per hour. The interface shows km/h for ground movement and knots for naval movement (1 knot = 1,852 m/h exactly).

## Mobility profiles

Edit profiles and rules in **Movement orders → Mobility profiles and movement rules** (a validated JSON editor; saving records a journal event and makes dependent assessments stale).

| Field | Meaning |
| --- | --- |
| `offRoadMetersPerHour`, `roadMetersPerHour` | Base speeds. Missing means unknown. |
| `roadClassModifiers` | Multiplier by road `classification` (case-insensitive). |
| `roadConditionModifiers` | Multipliers for `Damaged` and `Unknown` roads. A damaged road without a modifier is unknown. Closed and destroyed roads are impassable. |
| `roadSlopeSensitive` | Apply the slope table on roads too. |
| `terrainModifiers` | Multiplier by land-cover class. `null` or 0 marks the class impassable. A missing class is unknown when it covers at least 5 % of the cell. |
| `impassableFractionLimit` | A cell is impassable when impassable classes exceed this share (default 0.5). |
| `slopeModifiers`, `maxSlopeDegrees` | Stepwise slope table and a hard limit on mean slope. |
| `riverCrossing` | `Bridge or documented crossing`, `Allowed` or `Unknown`. |
| `railway` | Eligibility, speed, loading and unloading seconds. |
| `transitionSeconds` | Extra delay at any mode change. |
| `dutyCycle` | Optional share of elapsed time spent moving (rest and halts). Without it, rest periods are excluded and reported as such. |
| `minimumMetersPerHour`, `provisionalMetersPerHour` | Lower bound, and a suggested provisional speed for unknown intervals. |

Scenario rules set the assessment policy (Strict, Warning, Assumption), the sampling distance, the sample cap, the naval heading default and whether fine land evidence blocks naval routes.

## Profile resolution

A ground entity uses, in order:

1. its own `mobilityProfileId`;
2. its template's `mobilityProfileId`;
3. a legacy `movementProfile` text that matches a profile id or name.

A profile id that no longer exists is reported as missing, not silently replaced.

## Speed for one route piece

- **Road** (a leg traced on a Roads feature): road speed × road-class modifier × road-condition modifier, × slope modifier only when `roadSlopeSensitive`. Campaign infrastructure conditions apply.
- **Railway**: the profile's railway speed. The profile must be eligible and the line must be neither closed nor destroyed. Loading and unloading happen at the mode boundaries.
- **Off-road**:
  - water (`sea`, `inland-water` or land fraction below 0.5) is impassable with fine evidence and unknown with coarse evidence;
  - otherwise the base speed is multiplied by a land-cover modifier, time-weighted over the composition: `covered / Σ(share / modifier)`;
  - then by the slope modifier, and the slope must stay at or below the maximum.

Modifiers multiply. Unknown input gives an **Unknown** result with its reason, never a default of 1.0.

## Formations

`describeSubject` resolves the physical movement group, separating roles:

- **anchor**: the root;
- **controller**: a headquarters that commands a moving group without being an extra mover, unless its `movementRole` is `Controller and mover`;
- **physical mover**;
- **passive passenger**: hosted aircraft;
- **nonparticipant**: independently positioned subordinates.

Resource responsibility (direct or aggregate) is recorded for later consumption rules so that controllers are not counted twice.

A ground formation moves at the speed of its **slowest physical mover**. Any impassable mover blocks; any unknown mover makes the piece unknown. The limiting entity is named in the assessment. Independently positioned subordinates do not move. The `movementRole` field (Automatic, Controller only, Controller and mover) is on ground units.

## Transitions

At each leg boundary with a mode change, the delay is the largest required by any mover: `transitionSeconds`, plus railway unloading when leaving a railway, plus railway loading when joining one. An unconfigured loading or unloading time makes the transition unknown.

## Naval speed

For each moving ship or aggregate naval formation, the speed is the requested speed (or its cruising speed when none is requested), limited by its maximum speed and any explicit `speedRestriction`. The formation moves at the slowest result and names the limiting ship. A missing maximum, or no requested or cruising speed, is unknown. Ship values come from the class and the ship's overrides. Aggregate naval formations can carry `aggregateMaximumKnots` and `aggregateCruisingKnots`.

Naval routes are checked for land. Fine analytical land, or a documented correction, on an untraced naval leg is blocking when the rule is `Fine evidence only`. Coarse or mixed evidence produces a warning to verify the passage against detailed charts. No tactical manoeuvre, current or weather model exists. Ship fuel use comes from class fuel profiles; see [Resources and consumption](RESOURCES.md).

## Editing profiles

In **Movement orders**, open **Mobility profiles and movement rules** and choose a profile in the structured editor. It exposes ground and rail speeds, rail eligibility and delays, crossing policy, slope modifiers, terrain modifiers, duty fraction, and road classification and condition factors. The preview uses the entered terrain class and slope. The advanced JSON editor remains available for the complete configuration.

## River crossings and retained rail transportation

Road and railway movement uses operational inferred bridges by default at applicable river intersections. The scenario can document a bridge, ford, ferry, causeway, tunnel or explicitly absent crossing. If configured, a mover's maximum individual crossing load and profile must satisfy the selected crossing's restriction. Damage-specific delays, profile permissions and load limits apply when present.

Free movement uses the formation's river-crossing rules. A waypoint can explicitly select a compatible registered crossing at that position. A profile requiring a documented crossing blocks an unverified ford attempt. A profile with unknown crossing rules surfaces a scoped review.

Railway loading and unloading apply at route endpoints as well as mode changes. A formation retained aboard continues at the same railway component when the endpoint and physical cohort match. See [Movement execution](MOVEMENT_EXECUTION.md) and [Infrastructure crossings](INFRASTRUCTURE_CROSSINGS.md).

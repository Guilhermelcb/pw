# Regional campaign clocks and scheduling

The campaign begins at 00:00 UTC on 8 December 1941. Every scenario has a **Campaign-wide** default region that covers everywhere outside other regions. An administrator can define further regions. Each region has a stable ID, a name, a boundary polygon, its own clock, an optional display color and an administrative history. All clocks count the same campaign chronology. They are not time zones: 06:00 in one region is the same instant as 06:00 in another, which may simply not have been simulated yet. No clock advances in real time.

Open the clock button in the header to show the **Regional campaign clocks** panel. The button shows the campaign-wide date and time, the number of regions and a badge when formations wait at a regional boundary.

## Regions

Draw or select a polygon, for example on a **Regions** layer, then use **Create region from selected polygon**. **Use selected polygon** replaces a region's boundary. Edit the polygon with the ordinary vertex tools to change its extent. Boundaries render as dashed outlines in the region color. A new region starts at the campaign-wide clock.

A position belongs to the first listed region whose polygon contains it, otherwise to the campaign-wide region. Overlapping regions are allowed and resolved by list order. A formation that has not moved since its last simulation keeps its recorded region. A formation waiting at a boundary keeps its origin region. Region creation, modification and removal are journalled. A region with pending transfers cannot be removed.

## Subject clocks

Each independently simulated subject has a `lastSimulatedAt` time. This applies to an independent ground formation, a naval formation or an independent ship. Attached units, hosted aircraft and ships in a formation follow their physical root and have no clock of their own. A subject without a stored row uses its region's clock. The engine stores a row once it simulates a subject or when the subject is ahead of its region. It removes the row when the subject is back in step and has no open movement.

Every simulation starts from the later of the subject's time and its execution clock. Time already simulated is therefore never simulated again. This holds after an advance of one region, several regions or all regions, after a regional transfer, after a resume and after an organizational change. A newly detached entity inherits its former root's clock. Administrative repositioning moves a formation without simulating time and does not change its clock.

The existing per-execution **Preview advance** remains available. It advances that formation ahead of its region and records the new subject time. A later regional advance continues from that time.

## Scheduled departures

Prepare and validate an order until its review state is **Ready**. In the order's **Execution** section, choose a departure time and **Schedule departure**. The time cannot precede the subject's current time, and an order can have only one open schedule. The panel's **Scheduled movement** queue lists every schedule with its status. Scheduled departures can be paused, resumed or cancelled there. Each change is journalled with an optional reason.

Nothing moves before the departure time. During an advance, a schedule whose time falls inside the window starts its execution at that time through the ordinary execution workflow. If the route assessment is missing or stale, the engine assesses it at the departure time first. If the order is no longer valid, the schedule stays **Scheduled** with a diagnostic, and the clock still advances. Scheduling does not generate routes or resolve conflicts between orders.

## Advancing campaign time

Choose one or more regions, a duration or a target time, and **Preview advancement**. Each selected region advances to the target. The preview reuses the execution engine for every movement root located in those regions. It shows:

- the current and proposed time of each region;
- departures, arrivals, distance and final position or heading per formation;
- campaign, moving and waiting time per formation;
- blocked executions with their reason;
- pending transfers and condition changes in the window.

**Show on map** highlights a formation's simulated progress. **Confirm advancement** commits clocks, positions and headings, executions, subject clocks, schedules, transfers and one **Campaign advanced** journal event in a single revision-checked transaction. **Discard preview** leaves the scenario unchanged. A preview made stale by any later edit is rejected at confirmation and must be recomputed.

An example with six hours from 06:00:

- a formation moving at 06:00 receives up to six hours of movement;
- a departure scheduled for 08:00 receives up to four hours;
- a formation that arrives at 10:00 stops there and waits;
- a route blocked by an obstacle stops at the obstacle;
- a formation without an order stays where it is.

Every selected clock reaches 12:00 whether or not anything could move. Campaign time minus moving time is the waiting or stopped time.

### Effective conditions

The engine stops at every effective condition boundary within the window. These include dated infrastructure destruction and repair, closures, terrain corrections, flooding, transition delays and restrictions. At each boundary it checks the execution's dependencies. If any have changed, it reassesses the route at that instant and adopts the new assessment if it remains feasible, then continues. Unchanged dependencies keep the existing assessment. A crossing that becomes impassable stops the formation before it and records the reason.

## Synchronization between regions

The engine uses the existing continuous intersection tools to find where a route crosses into another region. It computes the arrival time at that boundary:

- If the destination region's clock is at or beyond that time, or the destination is advancing in the same operation, the formation transfers and continues under the destination's target.
- Otherwise the formation stops at the boundary with a **pending transfer**. Its clock stays at the arrival time.

A later advance of the destination completes the transfer from the arrival time. Multi-region advances evaluate transfers against the target time of each region in the same operation. Several boundaries along one route are handled in turn.

An administrator can override a pending transfer with a recorded reason. **Preview admission now** simulates from the boundary under the destination's geography but is bounded by the origin clock. **Hold in origin region** removes the transfer and pauses the execution. Both actions record a **Synchronization override** event.

## Persistence and limits

Regional clocks are part of schema version 6. See [Data model](DATA_MODEL.md#version-6-regional-campaign-clocks). Export, import, branching and undo or redo carry them like any other scenario state.

Advances consume fuel and supplies as described in [Resources and consumption](RESOURCES.md). Schema version 7 adds no clock fields.

### v0.6.3 corrections

- A route that ends exactly on a region boundary arrives without a transfer. A formation standing on a boundary transfers at its current time when its route continues into the other region.
- Reaching the simulation step limit (64 steps per subject by default) is reported as an explicit diagnostic.
- Editing a region boundary reassesses which region governs each subject. A subject without a clock row keeps its former time in its new region. A subject within 1 m of a boundary keeps its region.
- A departure scheduled exactly at the advancement target starts at that time with no movement.
- When an independent formation is attached to a root whose clock is behind, the root takes the later time and the gap is not simulated. Detached units keep the root's time.

Out of scope: pathfinding, combat, air missions, multiplayer, permissions and real-time simulation.


### Aviation in v0.7.0

A single advancement previews ground and naval movement, then uses the resulting timestamped carrier intervals to advance air missions. Aircraft can hold at a regional boundary while their destination clock catches up. The preview and commit use the mission state and the shared resource inventories to guard against stale or duplicate progress. The journal records flight phases, recovery or interruption, and the host inventory debit. See [Air operations](AIR_OPERATIONS.md).

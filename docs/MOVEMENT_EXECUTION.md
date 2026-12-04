# Movement execution

Execution turns a Ready movement order into actual, administrator-controlled movement. It is deterministic, previewed before it changes anything, and recorded in the journal. It consumes fuel and supplies as described in [Resources and consumption](RESOURCES.md), and stops at the furthest point the resources allow. It does not consume ammunition, crews or equipment, and a manual advance does not move any regional campaign clock. [Regional campaign clocks](CAMPAIGN_CLOCKS.md) advance whole regions through the same engine.

## Readiness

An order shows separate readiness facets:

- **Planning**: Draft, Ready or Requires review (from route validation and the participant snapshot).
- **Terrain assessment**: Not assessed, Current or Stale (with the changed dependencies).
- **Feasibility**: Feasible, Feasible with warnings, Incomplete or Blocked.
- **Movement rules**: Available, Incomplete or Not evaluated.
- **Execution**: none, Active, Paused, Completed or Cancelled.

Starting requires all of the following:

- a Ready order that needs no review;
- a current assessment that is not Blocked;
- the subject at the route origin, within 1 m;
- no participant held by another active or paused execution.

Ready alone never implies terrain feasibility.

## Execution record

`executions` (schema v5) stores, separately from the planned order:

- status, cumulative distance, elapsed, moving and waiting seconds;
- any transition in progress and completed transitions;
- the last committed position and heading, and the heading policy (`Follow route` or `Keep heading`);
- approved assumptions;
- the dependency fingerprints, structure signature and participants captured at start;
- review reasons and revision.

## Preview and commit

**Preview advance** computes the outcome of a requested duration without changing state. Starting from the stored cumulative distance it repeats:

1. finish any pending transition delay (waiting time);
2. at a leg boundary with a mode change, start that transition;
3. stop at a crossing that is not passable;
4. find the assessment interval covering the distance and its speed under the policy;
5. move to the next stop (interval end, transition, gate or arrival), or as far as the remaining time allows.

The preview reports:

- distance travelled and remaining;
- consumed and unused time, split into moving and waiting;
- start and end position and heading;
- completed legs and the active mode;
- participants, movers and hosted passengers;
- assumptions used, warnings in the advanced span, any blocking reason and excluded factors.

The map shows the traversed part of the route and the previewed segment.

Movement stops exactly at the destination, and unused time is reported. Splitting an advance into several steps gives the same result as one advance, within 10⁻⁶ m and 10⁻⁶ s. Position always derives from the cumulative route distance.

**Confirm advance** checks a guard fingerprint of the execution revision, the order, the subject, the assessment, the dependencies and the participants. It rejects a preview made against a different state. Only the movement root's position (and heading for naval subjects) and the execution record change. Attached units and ships follow through the existing pose resolver. Hosted aircraft follow their carrier, and independent subordinates stay in place. One repository transaction writes the military row, the execution row and the journal event, so a failure leaves the previous state intact.

## Policies and assumptions

- An **impassable** interval always blocks.
- An **unknown** interval blocks under the Strict policy. Under Warning and Assumption it continues only when an administrator approves a **Provisional speed for unknown intervals** for that execution.
- **Speed override** replaces interval speeds, and **Accept rule warnings** allows unverified crossings and unconfigured transitions.
- A profile duty cycle scales all speeds.

Each approval records the reason, actor and time in the execution and in the journal.

## Pause, resume, cancel, completion

- Pause and resume change only the status. Resume re-checks for review conditions.
- Cancel ends the execution and keeps committed movement.
- Reaching the destination completes the execution.

Each step writes a journal event: Execution started, advanced, paused, resumed, cancelled, completed, Assumption approved, Execution reconciled.

## Changes during execution

Before each advance the execution is compared with the scenario. It needs review when any of these has changed:

- the order (revised or removed);
- the subject structure or characteristics;
- the subject's position or heading, through an administrative reposition;
- the participants;
- any dependency: datasets, corrections near the route, infrastructure conditions, traced infrastructure or mobility rules.

Committed progress is never recalculated. **Reconciliation** offers:

- **Accept current dependencies** after a fresh assessment (not for position or order changes);
- **Restore the last committed position**;
- **Terminate**;
- **Replan**: cancels and drafts a new order from the current position through the remaining waypoints.

A reason is required. Progress is never inferred from a corrected position.

## Undo and redo

Advances, pauses, approvals and reconciliations are ordinary store commands. Undo restores the previous execution record and positions together and appends a compensating journal event; redo reapplies them. As elsewhere in the editor, the undo history belongs to the browser session and is cleared on reload. Saved execution state persists.

## Out of scope

Pathfinding, combat, regional campaign clocks, scheduled or synchronized time advancement, automatic resource consumption, weather, air missions and tactical naval manoeuvre remain future work. v0.6.0 is expected to drive this engine from regional campaign clocks.

## Condition review in v0.6.0

An execution keeps a condition evaluation clock anchored to when it starts. A preview limits its simulated elapsed duration at an upcoming geographical condition boundary. After committing to that boundary, reassess and accept current dependencies before resuming. The campaign date and committed progress remain available as separate records.

Provisional speed applies to unknown intervals and is capped by known naval speed restrictions. A documented physical obstacle remains a blocking condition. Review approvals carry the current dependency fingerprint, actor, reason and timestamp. A change in effective dependencies requires a new approval for the updated assumptions. Existing legacy assumption records remain readable in history.

## Open reservations, railway endpoints and condition time

Open executions reserve their root, committed participants and all current physical followers, including hosted passengers. A transfer that would overlap two reservations is rejected. Detach within the original execution, reconcile and release its old reservation, then attach to the other formation. Accepting a reconciliation checks the independent movement root, committed pose, route validity, current assessment and reservation conflicts. Restore explicitly returns an independent root to its last committed position. Replan and terminate preserve the previous execution record. Committing a preview rechecks the scenario and recalculates permitted progress.

Railway orders apply configured loading at departure and unloading on arrival. **Remain aboard** retains rail transportation state. A subsequent order on the same traced railway component, or on a railway component connected to it at the committed position, continues aboard if the committed endpoint and participant set agree. A road or off-road departure from a retained rail state first unloads. An unconnected railway component or a changed participant set requires unloading and a new load. Loading, aboard and unloading states persist in the execution with remaining transition time. When an execution is paused, interrupted or cancelled during loading or unloading, the retained rail state keeps that phase and the remaining seconds. A repeated order then needs only the remaining loading time, and an interrupted unloading completes before onward movement. The next order's condition clock inherits the previous committed time of the same root.

When a relevant change takes effect, the preview commits at most the movement and waiting time preceding the boundary. The new condition takes precedence over an arrival at the same campaign instant. Assessment must be refreshed before crossing a newly unavailable structure or continuing a transition that depends on changed effective conditions. A crossing already behind committed progress cannot invalidate remaining execution by itself. Repair restores the same crossing when its effective condition becomes operational. Timestamp comparisons use millisecond campaign time. The editor advances each execution's condition time while retaining the scenario-wide campaign date.

Provisional speed approvals cover specific unknown intervals and are limited by known mover and requested speed bounds. Warning approvals cover named crossings, shoreline reviews or transportation transitions. Matching uses the assessed dependency revision. Known restrictions and closed crossings require a resolution through the applicable geography, infrastructure or administrative workflow. Rule decisions, progress, reservation changes and rail transitions appear in the administrative journal.

## Regional advancement

A regional campaign advance runs this engine for each formation in the selected regions. It starts scheduled departures at their time, stops at condition boundaries and regional boundaries, and commits all results at once. The manual per-execution preview remains available and records the formation's new subject time, so a regional advance never repeats it. See [Regional campaign clocks](CAMPAIGN_CLOCKS.md).

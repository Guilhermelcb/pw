# Player participation, permissions and information (v0.9.0)

Local mode is unchanged: the editor stores scenarios in the browser profile, and local files and exports hold the complete scenario.

Shared campaigns add player participation. Everything below is enforced on the server (`packages/shared-campaign/access.ts`, `view.ts`, and `apps/server/src/play.ts`). The browser never receives information it may not show.

## Roles

| Role | Can do |
| --- | --- |
| Owner | Everything an administrator can do. Cannot be removed or demoted. There is one owner per campaign, the account that created it. |
| Administrator | Read the full authoritative campaign, edit it, manage members, permissions, visibility and intelligence, review orders, adjudicate and advance time. |
| Player | Read the restricted view, submit and revise orders for records they may order, and edit permitted attributes of records they may edit. |
| Observer | Read the restricted view. No orders and no edits. |

Administrative authority is separate from player authority. An administrator's grants and faction assignments have no effect on what they can do, and a player's grants never give administrative rights. Membership and assignment changes are journalled, and `pa_membership_events` keeps the role history.

Campaign visibility:

- **Administrator-only:** only administrators may open the campaign.
- **Restricted player views:** players and observers get the filtered read model.
- **Unrestricted testing:** members read every scenario record, but participation records such as other players' orders stay personal.

## Control permissions

A **grant** gives one member rights over a target: `view` (full detail), `edit` (only the attributes in the settings' `editableAttributes`) and `order` (submit orders). The target can be:

- **A record:** a command, a formation, a naval formation, a ship, an air unit or an installation.
- **A branch:** the record and its descendants.
- **A faction:** every record whose `factionId` names it.

A branch follows only the organizational hierarchies the grant names: administrative (`parentId`), operational (`operationalId`) or command (`commandId`). The default is administrative. Physical attachment (hosting, transport, embarkation) is never followed. So a unit operationally attached to a player's division is not inherited unless the grant includes the operational hierarchy, and a formation that physically carries another does not control it.

Grants may be **deny** exceptions. For each right, the nearest grant wins. A grant on the record itself is nearer than one on its parent, which is nearer than one on the grandparent, and a faction grant is the furthest. At equal distance a deny wins. A deny grant names the rights it removes. An optional `kinds` list limits a grant to some record kinds.

## Information visibility

Records the player controls with `view` are fully visible. For every other record, each information category is decided by:

1. The most specific **visibility rule**. A rule on a record beats a rule on a branch (a branch rooted closer to the record beats one rooted further away), which beats a faction rule, which beats a rule on all records. Among those, a rule for the player beats one for a command, then one for a faction, then one for everyone. At a tie, hiding wins.
2. Otherwise the **defaults** in the participation settings. One set covers records of the viewer's own faction outside their command, another covers allied factions (a diplomacy record with `relation: Allied`), and enemy and neutral records are hidden.

The categories are unit identity, position, formation composition, personnel strength, equipment, resource inventories, readiness, movement orders, air missions and installations. Campaign-wide settings cover infrastructure conditions, regional clocks, administrative events and geography; map layers can also be hidden with a `layer` rule. A record whose identity is hidden is not sent at all. Map layer toggles in the interface are display preferences and never change what the server sends.

The server builds the restricted view from the authoritative state. Since v0.9.1 every section is rebuilt from an **allowlist** of fields: a field added to the data model is not sent to players until it is listed in `packages/shared-campaign/view.ts`.

- Hidden fields are removed and replaced by empty defaults.
- References to hidden records (parents, operational and command links, hosts, installations on routes, mission bases, transfer subjects, schedule and execution participants) are removed or replaced by `undisclosed`.
- A record whose physical host is hidden gets a resolved independent position, so the host cannot be inferred.
- Movement orders, executions, schedules, assessments, air missions and carrier motion appear only for records whose movement or air category is visible.
- The journal is included only when administrative events are visible, without actors or field values.
- Revision markers and `updatedAt` are normalized, so hidden activity leaves no timestamp.
- Orders, executions, assessments and missions keep only references to visible records and features. Diagnostics, crossings, intervals and the limiting record that mention hidden records are dropped; dependency hashes and signatures become `restricted`.
- Administrators appear as "Campaign administration" in acknowledgements, assumptions, submission history and journal events. Administrators' reasons and adjudication text are never sent.
- Journal events are included only if every change they record concerns a record in the view, so a grant or edit on a hidden record leaves no trace.
- Infrastructure conditions are sent only for features on visible layers, as "Reported condition".
- Templates (equipment, aircraft types and capabilities) are sent only when a visible record refers to them, when they belong to no faction, or when they belong to one of the viewer's factions.
- Free text that players can see (order notes, schedule text, notifications, outcomes and diagnostics) is scrubbed of the names, short names and IDs of hidden records, layers and features.

Search, hierarchy counts, map stacks and status-bar totals all work on this view, so they cannot reveal hidden records. Free-text diagnostics from feasibility checks, including unexpected errors thrown by the engine, are scrubbed of hidden record names. A request for a hidden record returns the same `404 unavailable`, with the same body, as a record that does not exist. This is tested for every player request that takes a record ID (`apps/server/tests/play.test.ts`).

## Intelligence

Intelligence contacts are written by administrators. Each holds a reported position, an accuracy radius, the observation time, the estimated identity, type and size, a confidence level, a source, disclosed characteristics and an audience (factions, commands, players or everyone).

- A contact is a report: it never follows a real record. `linkedRecordId` and the administrator notes are kept for umpires and are never sent to players.
- Administrators can reveal, update, correct or withdraw a contact. Its history is kept, and players see it without the umpires' names.
- Withdrawn contacts disappear from players' views.
- On the map, contacts are hollow diamonds with dashed accuracy circles and italic labels that show the observation time and confidence. They look nothing like friendly counters.

## Orders

Players propose orders. They never change the authoritative campaign. See the [order lifecycle](MULTIPLAYER.md#player-orders-and-review).

If a player loses control of a record after submitting, an administrator's approval is refused with `409 player_lacks_authority`, and the player's further submissions and checks for that record are refused. The submission keeps its history; the administrator may reject it or request a revision.

When the player loses sight of the records an operation concerns, their submission shows only the history entries the player made, and progress of the operation is no longer sent.

## Live sessions and revocation

- Administrators receive the unrestricted change log. Every other member receives a per-viewer diff of their own read model. The unrestricted log is never sent to them, and `/updates` and `/events` replay only diffs of the current view.
- Each view carries an **access fingerprint** of the member's role, factions, grants, rules and settings. When it changes, the server sends `reset`, closes the stream, and the client reloads a fresh restricted snapshot.
- When membership ends, the server sends `revoked` and closes the stream, and every later request is refused. The client discards the campaign from memory.
- **Information already received cannot be erased.** A player who saw something before their access changed may have kept it, in a screenshot, a downloaded export or browser memory. Revocation stops future disclosure only.

## Exports

- An administrator's export is the complete portable scenario.
- The administration export (`/export/administration`) holds the roster with names and account IDs plus the participation records. It never includes session tokens, OAuth data or secrets.
- A player's export (`pacific-atlas-player-view`) holds only their read model, intelligence, their own orders, reports and notifications. It is a record of what the player was allowed to see, not an importable scenario.

/**
 * Corrective actions for diagnostic codes. Engines report what is wrong; this catalog tells the administrator what
 * to do about it, in the terms of the editor's own panels. Codes without an entry fall back to a generic hint.
 */
const actions: Record<string, string> = {
  // Movement orders
  scenario: 'Open the order in the scenario it belongs to, or recreate it here.',
  subject: 'Choose an independent unit or formation. Detach an attached unit in its formation panel first.',
  'trace-required': 'Snap both ends of the leg to the same road or railway (or a shared junction) and press "Trace along infrastructure".',
  'stale-trace': 'The traced road or railway changed. Trace the leg again.',
  'stale-snap': 'A snapped waypoint no longer matches its infrastructure. Snap it again.',
  'stale-origin': 'The unit moved since the order was planned. Rebase the route on the current position.',
  'stale-subject': 'The formation changed. Review the participants and save the order again.',
  'stale-crossing': 'A crossing changed. Reassess the route.',
  'stale-installation': 'A referenced installation changed. Review the waypoint.',
  'snapshot-participants': 'Participants changed since the order was prepared. Review and save the order again.',
  'zero-length': 'Move the waypoint or delete the empty leg.',
  waypoints: 'Add at least one destination waypoint.',
  mode: 'Choose a movement mode for which the subject is eligible (road, railway, off-road; naval modes for ships).',
  transition: 'Add a transition waypoint (for example a railway station) where the mode changes.',
  connectivity: 'Connect the legs: each leg must start where the previous one ends.',
  availability: 'The infrastructure is not available at this date. Choose another route or acknowledge the warning with a reason.',
  'future-origin': 'The order starts after the subject\'s current clock. Advance the region or acknowledge with a reason.',
  conflict: 'Another open order or execution uses the same subject. Cancel or complete it first.',
  'execution-conflict': 'Resolve the existing execution of this subject (complete, cancel or reconcile it) first.',
  'override-conflict': 'Another synchronization override is pending. Confirm or discard it first.',
  // Route assessment
  datasets: 'Register an analytical terrain dataset that covers the route (Terrain & movement › Analytical datasets).',
  'terrain-missing': 'Register analytical terrain for this area, or approve the mobility profile\'s provisional speed for unknown intervals when starting the movement.',
  'terrain-unknown': 'Land cover is unknown here. Add a modifier for this land cover to the mobility profile or approve a provisional speed.',
  slope: 'Choose a flatter route, or raise the profile\'s maximum slope if the value is a deliberate game rule.',
  wetland: 'Route around the wetland or set a wetland modifier in the mobility profile.',
  'coast-mixed': 'Mixed land and water evidence: check the plotted section and adjust the route.',
  'river-crossing': 'Register the crossing (bridge, ford or ferry) on the river in Terrain & movement › Crossings, or route via a documented crossing.',
  'ground-water': 'The ground route enters water. Move the waypoint ashore or register a crossing.',
  'ground-water-uncertain': 'Water evidence is uncertain here. Check the section, then accept or reroute.',
  'naval-land': 'Move the naval route offshore.',
  'naval-detailed-land': 'Move the route offshore, or record a shoreline exception with a reason if the modern coastline is wrong for 1941.',
  'naval-land-uncertain': 'Shoreline evidence is coarse here. Check the section; register detailed coast data if needed.',
  'naval-speed': 'Enter a requested speed within the formation\'s known maximum, or record the missing ship class speeds.',
  'mobility-profile': 'Assign a mobility profile: bulk-assign a template or profile in Military › Bulk edit.',
  // Air missions
  origin: 'Select an existing airbase or carrier as the departure host.',
  recovery: 'Select an existing recovery airbase or carrier.',
  alternate: 'Select an existing alternate recovery host, or clear it.',
  speed: 'Record the aircraft type\'s cruise speed (Templates, or the gameplay configuration) or enter a mission speed.',
  types: 'Give every allocation an aircraft type.',
  type: 'Allocate an aircraft type the unit actually has.',
  unit: 'Allocate aircraft from an aviation unit.',
  based: 'Allocate units based at the departure host, or rehost the unit first.',
  host: 'Choose an open airfield that supports the aircraft type, or record its runway length and supported types.',
  launch: 'Record launch and recovery rates on the airfield capability to model launch time.',
  horizon: 'Shorten the mission: it does not complete within the planning horizon.',
  ferry: 'Shorten the ferry flight or plan a staging airfield.',
  radius: 'Move the target closer, use a longer-range profile, or launch from a closer airfield.',
  endurance: 'Shorten the time on station or the route.',
  fuel: 'Reduce the route or time on station; the aircraft cannot carry enough fuel.',
  'fuel-stock': 'Replenish aviation fuel at the departure host (Resources › Replenish).',
  unverified: 'Record the missing aircraft characteristic in its template, or accept that this limit is not checked.',
  provisional: 'Provisional values are in use. Replace them with reviewed values when available.',
  flight: 'Review the flight diagnostics: the route or recovery could not be completed as planned.',
};

export function correctiveAction(code: string | undefined): string | undefined {
  return code ? actions[code] : undefined;
}

/** Message plus corrective action, for compact displays. */
export function explain(diagnostic: { code?: string; message: string }): string {
  const action = correctiveAction(diagnostic.code);
  return action && !diagnostic.message.includes(action) ? diagnostic.message + ' What to do: ' + action : diagnostic.message;
}

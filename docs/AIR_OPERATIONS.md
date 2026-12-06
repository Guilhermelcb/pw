# Air operations

Use **Air operations** to open the mission queue. Select a saved mission or choose **New air mission**, set the departure and recovery hosts, and assign aircraft by unit and type. A ferry can fly directly to the recovery host. Other missions use the last waypoint as the destination or operating area. The planner shows the proposed phases, distance, flight time, recovery estimate and applicable performance warnings. Save the draft before validating and scheduling a revision.

Air units and aircraft types are edited through the military workspace. A hosted unit follows its installation or carrier while based there. During flight the allocated aircraft use the mission position. The remaining aircraft stay with the unit. Airbase and carrier inspectors show hosted units, available capacity and aircraft availability. The airfield inspector can close, damage, repair and reopen the field with a recorded reason. The administrator can revise recovery instructions, recall an active mission or record a recovery outcome.

Route and range overlays use the aviation layer toggle. Selected routes and active allocations can appear at strategic zoom. Each active symbol represents one mission. Range overlays distinguish ferry range, combat radius, a recorded profile's reach and remaining endurance. Provisional specifications remain labeled. The campaign sandbox uses fictional data.

## Fuel configurations

Each mission plans with internal fuel only (the default) or with the aircraft types' documented external fuel configuration. With external fuel, ferry missions use `externalFuelRangeKm` and other missions use `externalFuelCombatRadiusKm`. Both are absolute distances: they are never the internal figure plus an increment, and a radius is never derived from a range. Fuel capacity is internal plus external fuel and is checked against the consumption profile. The internal endurance figure does not describe a flight with external tanks, so endurance is unverified for that configuration unless a mission profile documents it. When a type has no external figure the limit is reported as unverified; internal values are never substituted. Mission profiles still take precedence over type values in both configurations.

Aircraft have no runway requirement. Runway length is an airfield characteristic used for display and site research. Reconnaissance missions use the standard combat radius. Passenger capacity, cargo capacity and mission payload are separate characteristics and are never combined.

## Campaign advancement

The campaign clock preview shows air missions alongside ground and naval movement. Flight phases include preparation, launch, outbound, on station, return and recovery. Ferry missions omit return and on-station activity. A flight waits at a regional boundary when the receiving clock has yet to reach its arrival time. Its flight time and fuel advance only for simulated activity. A scheduled mission enters preparation when its departure instant is reached exactly.

Planning uses the carrier's current position or an estimate from its movement order. Execution uses its simulated position at the relevant campaign time. Active and scheduled missions can retain the necessary movement intervals in the aviation collection. When the clocks of involved carriers differ, the preview limits flight progression to the time for which their positions are available. An unreachable or unavailable recovery produces an alternate recovery where configured or an outcome for administrative review. A completed ferry of an entire unit can rehost it automatically.

## Aviation fuel

A host with a tracked aviation fuel inventory loads the assigned aircraft at launch. The preview shows the debit to that host and flight consumption from the onboard allocations. A limited stock can provide a partial proportional load. The reserve stays with the host. An exhausted allocation interrupts the flight. The mission record retains unused onboard fuel at recovery for administrative accounting. The editor does not automatically credit it to another stock.

Legacy scenarios with missing or untracked aviation stock retain their configured endurance and get an explicit fuel warning. A known stock requires a configured aircraft capacity and rate. Existing inventory units are converted with the resource catalog. Aircraft aboard a moving carrier do not debit aviation fuel from the carrier's movement. See [Shared resources](RESOURCES.md) and [Campaign clocks](CAMPAIGN_CLOCKS.md).

# Campaign rules for later milestones

The proposed campaign uses manual movement routes, optional road and rail snapping, administrator approval and separate regional clocks. Future movement should store position, organizational parent, temporary attachment and command authority independently. Resource and terrain definitions should remain configurable. Ship groups, ground formations and air squadrons will require separate composition models.

The initial campaign timestamp is informational in the geographical editor. Future administrators will adjudicate combat manually.

## Proposed routes

A draft or Ready route records an administrator's intended route. Preparation checks the plan's structure and dependencies and records the subject and participants at review. Ready is an authoring state. Departure metadata can be used to review source availability. It does not progress regional or scenario time.

## Implemented in v0.5.0

An administrator can assess a Ready route against analytical terrain and execute it in previewed steps of elapsed time (see [movement execution](MOVEMENT_EXECUTION.md)). Execution moves units and ships but consumes nothing and does not change the campaign date. Assessment policy, mobility profiles, sampling distance and naval land rules are scenario settings. The values in the sandbox are fictional demonstrations, **not game rules**. The project owner still needs to supply approved values for:

- ground speeds and modifiers by unit type, terrain and slope;
- railway loading and unloading times;
- duty cycles;
- river-crossing rules;
- ship class speeds;
- which policy (Strict, Warning or Assumption) applies to the campaign.

Regional clocks, scheduling, consumption, combat, weather and player order approval remain future milestones.

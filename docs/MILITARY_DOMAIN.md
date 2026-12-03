# Military editor

Open **Military** to manage the order of battle, installations, templates, factions and commands. **Military sandbox** in Scenario files creates a separate fictional scenario with a carrier, an airfield, a naval base, a ground hierarchy and mixed physical positions.

## Relationships and map positions

Use **Organizational parent** for the administrative hierarchy, **Operational attachment** for a temporary assignment and **Command assignment** for the responsible command. These links are independent of physical position. Factions and alliances are configurable, and diplomatic relationships are entered manually. Installation controller is separate from faction ownership.

An independent entity has WGS 84 coordinates. A ship or naval formation can take its location from a naval formation. A ground formation can take its location from another ground formation. Both allow east and north offsets in metres. Air squadrons can use installations with aviation capability or carrier-capable ships. A host may have its own resolved position through another formation. The application checks missing references and cycles, and can warn or reject when assigned aircraft exceed declared capacity.

Use **Locate** to find a military record on the map. Use **Reposition on map** on an independent entity to correct coordinates. Change Position mode to **Independent** to detach at the last resolved coordinates. The editor uses static administrative positions and preserves inventories and campaign time during these edits. Military installations, formations and individual units have separate map controls. Hosted and relative units start hidden to reduce overlap and can be shown or selected through the order of battle.

Orders of battle use expandable branches and paginated lists. Search looks at names, short names, designations and record type. A ground record's strength basis records whether its figures are direct or aggregate. An aggregate entry remains a separately reported figure when subordinate records are added.

## Templates, capabilities and inventory

Ship class, aircraft, ground equipment, ground composition and installation capability templates use stable IDs. Class edits update characteristics read through the template and explicit ship overrides. Current fuel, crew, condition and inventories belong to the ship. Ground and capability templates remain reusable reference definitions. Select **Export template package** to move the library between scenarios. The package includes faction dependencies referenced by templates. Replace references before deleting a template in use.

Ship class measurements use tonnes and knots. Aircraft range and radius use kilometres, endurance uses hours, and payload uses kilograms. Explicit mission profiles carry separate values. Custom fields can declare type, unit, bounds and a default. Extra source data goes in Additional fields.

Inventories define a resource, quantity, unit, optional capacity and source. The same resource can use distinct units when needed. Capacity bounds and duplicate resource/unit pairs are checked. The latest quantity adjustment is retained with the owning record. Installation capabilities have their own configurable capacities, lengths, berths and status.

For a point in a geographic Installation layer, choose **Create military installation** from its geographic inspector. The new record keeps coordinates, source properties and a reference to the original feature. The map hides the duplicate GIS marker until **Show original GIS marker** is enabled on the military record.

## Import and recovery

In **Import military data**, upload a CSV, a JSON record array or a version 1 template package. CSV selects one record type per batch. Map columns to the displayed fields and supply longitude and latitude for positioned entities. Numeric multipliers convert source units to the field's documented units. JSON supports mixed categories, composition rows, inventories and linked positions. References can use stable IDs or unique names, designations and source identifiers.

Review the dry-run count, warnings and errors before confirming. The import is one undoable change. Duplicate IDs within an upload are errors, and an ID or typed source identifier already present can be explicitly skipped. Use a stable ID when names are ambiguous. Updating existing records is available through the editor.

Deletion previews detachment and replacement choices. Physical dependents retain their resolved coordinates. Administrative relationships may be detached or reassigned to compatible records. For a storage conflict, export the working scenario or reopen the newer local version.

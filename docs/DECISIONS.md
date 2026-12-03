# Implementation decisions

Use MapLibre interactions and draggable vertex markers for editing. They preserve multipart structures and interior rings in a single authoritative feature model. Domain operations are independent of the renderer.

Bundle generalized physical geography so a first run needs no key or external tile endpoint. Register larger historical rasters by URL. Keep field-level source metadata in scenario properties.

The standard development path uses Vite and strict TypeScript. A second offline build transpiles identical application sources against versioned local browser distributions. It adds a standalone HTML entry point and embeds third-party notices. Generated outputs are reproducible from the project contents with TypeScript installed.

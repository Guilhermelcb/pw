# Working in pw4

Write UI strings, code, tests, documentation and sample data in English.

Keep geometry validation, import/export, measurements and history in packages/domain. Work through the repository when changing persisted records. Render derived map sources from scenario state. UI interactions must never edit IndexedDB directly. Preserve existing schema-version semantics and user properties on import. Document a migration before changing the portable format.

Use fictional scenario fixtures. Add boundary tests for coordinate wrapping and edited geometries. Run the TypeScript check, unit tests, browser tests and build for changes to the editor. Regenerate the standalone build after source changes. Keep Git remotes and publication separate from local development until the project owner requests release.

## Project context

Before beginning development, read [PROJECT_CONTEXT.md](PROJECT_CONTEXT.md) for the consolidated project vision, architecture, established requirements, gameplay philosophy, implementation status and development priorities.

Then inspect the relevant subsystem documentation and current source code. Preserve established project decisions unless explicitly instructed otherwise. If the implementation differs from the documented project context, identify and explain the discrepancy.

Update `PROJECT_CONTEXT.md` when completing significant architectural changes or development milestones.

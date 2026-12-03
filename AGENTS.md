# Working in pw4

Write UI strings, code, tests, documentation and sample data in English. The current milestone is the local geographical scenario editor.

Keep geometry validation, import/export, measurements and history in packages/domain. Work through the repository when changing persisted records. Render derived map sources from scenario state. UI interactions must never edit IndexedDB directly. Preserve existing schema-version semantics and user properties on import. Document a migration before changing the portable format.

Use fictional scenario fixtures. Add boundary tests for coordinate wrapping and edited geometries. Run the TypeScript check, unit tests, browser tests and build for changes to the editor. Regenerate the standalone build after source changes. Keep Git remotes and publication separate from local development until the project owner requests release.

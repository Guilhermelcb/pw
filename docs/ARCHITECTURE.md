# Architecture

React components subscribe to a Zustand vanilla store through useSyncExternalStore. A user action clones the current scenario, changes the clone, validates the complete document and records the previous snapshot. The store queues Dexie writes in order. Each transaction checks the last known modification timestamp. A conflicting tab receives a save error and can export its working copy or reopen the latest saved version.

LocalRepository implements ScenarioRepository. The database stores one validated scenario per record. MapLibre renders derived GeoJSON and XYZ sources. Drawing coordinates, vertex handles, cursor readings and measurements are temporary UI state. The bounded history contains up to 50 completed document edits. Opening another document clears its history.

Map source reconstruction on document edits favors simplicity for small scenario files. Large real-world layers should be profiled before adding selective source updates or vector tiling.

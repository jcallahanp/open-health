-- Chunk 8 fixes (docs/DESIGN.md "Wearable ingest", keying rules).
-- start_ms / end_ms: the time span a stored row covers (epoch ms), set for Health Connect daily totals and for
-- Health Auto Export sleep segments (kind 'sleep_<stage>'). A daily total is one row per day whose span tells a later
-- total for the same day whether it replaces, adds to or overlaps the stored one; sleep segments are kept so a night
-- sent in two syncs is rebuilt from all its segments. NULL for every other row.
ALTER TABLE ingest_samples ADD COLUMN start_ms INTEGER;
ALTER TABLE ingest_samples ADD COLUMN end_ms INTEGER;

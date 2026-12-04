-- Chunk 8 recheck (docs/DESIGN.md "Wearable ingest", keying rules): every ingest_samples row now has its span in epoch
-- ms (an instant has start = end) and key "<start_ms>:<end_ms>", or "id:<metadata.id>" for a Health Connect raw
-- record. Rewrites rows stored with the older keys so a resend after the upgrade replaces them instead of adding.
-- 1. HC raw records (key = the bare vendor id, no span): prefix the id.
UPDATE ingest_samples SET key = 'id:' || key
WHERE source = 'health_connect' AND start_ms IS NULL AND key NOT GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T*' AND key NOT GLOB 'day:*';
-- 2. Time-text keys (HAE: ISO UTC instant; HC buckets / instants: the time as sent, with Z or an offset): the instant
--    in epoch ms. An old HC bucket's end was not stored; as an instant at its start it is replaced by the next span
--    sent over it.
UPDATE ingest_samples SET start_ms = CAST(ROUND((julianday(key) - 2440587.5) * 86400000) AS INTEGER)
WHERE start_ms IS NULL AND key GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T*' AND julianday(key) IS NOT NULL;
UPDATE ingest_samples SET end_ms = start_ms WHERE end_ms IS NULL AND start_ms IS NOT NULL;
-- 3. Re-key every row with a span: time-text keys, HC 'day:<date>' totals, sleep segments keyed by start ms.
UPDATE OR REPLACE ingest_samples SET key = start_ms || ':' || end_ms
WHERE start_ms IS NOT NULL AND key NOT GLOB 'id:*' AND key <> start_ms || ':' || end_ms;

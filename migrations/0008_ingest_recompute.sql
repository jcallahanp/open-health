-- Chunk 10b (docs/DESIGN.md "Wearable ingest", keying rules): migration 0007 re-keyed ingest_samples (UPDATE OR REPLACE
-- folded rows that were one sample sent twice) without rebuilding the daily totals built from them. Recompute each
-- day's steps / active kcal (sums) and resting HR / HRV / VO2 max (averages) from the stored records of the source that
-- wrote the day last, as the ingest does. Days and metrics without such records keep their value (hand-typed values).
-- HC raw records stored before 0007 have no times: they stay counted, are replaced when their id is resent, and a
-- full-day total for their date replaces them (src/ingest.ts resolveSpans).
UPDATE daily_metrics SET steps = (SELECT CAST(ROUND(SUM(value)) AS INTEGER) FROM ingest_samples s WHERE s.source = daily_metrics.source AND s.kind = 'steps' AND s.date = daily_metrics.date)
WHERE source IN ('apple_health', 'health_connect')
  AND EXISTS (SELECT 1 FROM ingest_samples s WHERE s.source = daily_metrics.source AND s.kind = 'steps' AND s.date = daily_metrics.date);
UPDATE daily_metrics SET active_kcal = (SELECT ROUND(SUM(value), 1) FROM ingest_samples s WHERE s.source = daily_metrics.source AND s.kind = 'active_kcal' AND s.date = daily_metrics.date)
WHERE source IN ('apple_health', 'health_connect')
  AND EXISTS (SELECT 1 FROM ingest_samples s WHERE s.source = daily_metrics.source AND s.kind = 'active_kcal' AND s.date = daily_metrics.date);
UPDATE daily_metrics SET resting_hr = (SELECT ROUND(AVG(value), 1) FROM ingest_samples s WHERE s.source = daily_metrics.source AND s.kind = 'resting_hr' AND s.date = daily_metrics.date)
WHERE source IN ('apple_health', 'health_connect')
  AND EXISTS (SELECT 1 FROM ingest_samples s WHERE s.source = daily_metrics.source AND s.kind = 'resting_hr' AND s.date = daily_metrics.date);
UPDATE daily_metrics SET hrv_ms = (SELECT ROUND(AVG(value), 1) FROM ingest_samples s WHERE s.source = daily_metrics.source AND s.kind = 'hrv_ms' AND s.date = daily_metrics.date)
WHERE source IN ('apple_health', 'health_connect')
  AND EXISTS (SELECT 1 FROM ingest_samples s WHERE s.source = daily_metrics.source AND s.kind = 'hrv_ms' AND s.date = daily_metrics.date);
UPDATE daily_metrics SET vo2max = (SELECT ROUND(AVG(value), 1) FROM ingest_samples s WHERE s.source = daily_metrics.source AND s.kind = 'vo2max' AND s.date = daily_metrics.date)
WHERE source IN ('apple_health', 'health_connect')
  AND EXISTS (SELECT 1 FROM ingest_samples s WHERE s.source = daily_metrics.source AND s.kind = 'vo2max' AND s.date = daily_metrics.date);

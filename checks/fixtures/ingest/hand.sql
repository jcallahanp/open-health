-- Chunk 8 check: values typed by hand before any wearable data (fake). The ingest must keep resting_hr (no vendor
-- value that day) and overwrite steps (vendor value present). Also CSV export probes: text starting with '-' and a
-- negative number.
INSERT INTO daily_metrics (date, steps, resting_hr, source) VALUES ('2026-11-13', 999, 61, 'manual');
INSERT INTO meals (entry_id, logged_at, description, kcal, created_at) VALUES ('csv-probe-1', '2026-11-13T12:00', '-2+3 probe', 100, '2026-11-13T20:00:00Z');
INSERT INTO bloodwork (entry_id, date, marker, value, value_text, unit, created_at) VALUES ('csv-probe-2', '2026-11-13', 'Base excess', -1.5, '-1.5', 'mmol/L', '2026-11-13T20:00:00Z');

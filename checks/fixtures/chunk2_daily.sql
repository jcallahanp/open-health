-- Fake wearable days for the chunk 2 get_daily_metrics check (no real data).
-- 2025-03-01 has its own weight; 2025-03-02 and 2025-03-03 have none (merged from body readings when present).
INSERT INTO daily_metrics (date, steps, active_kcal, resting_hr, hrv_ms, sleep_h, deep_h, rem_h, light_h, awake_h, bed_time, wake_time, weight_kg, body_fat_pct, source)
VALUES
  ('2025-03-01', 8432, 512, 58, 61, 7.2, 1.3, 1.6, 4.3, 0.5, '23:10', '06:55', 82.0, 19.1, 'fixture'),
  ('2025-03-02', 10211, 640, 57, 66, 6.4, 1.1, 1.4, 3.9, 0.6, '23:40', '06:40', NULL, NULL, 'fixture'),
  ('2025-03-03', 6020, 380, 60, 54, 7.8, 1.5, 1.9, 4.4, 0.4, '22:50', '07:05', NULL, NULL, 'fixture');

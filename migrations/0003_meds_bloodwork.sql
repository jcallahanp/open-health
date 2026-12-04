-- Chunk 4: med_log and bloodwork get created_at like the other logged tables (duplicate guard, re-send
-- lookup; writers set it, UTC 'YYYY-MM-DDTHH:MM:SSZ'). routine_items get duration_s (timed items,
-- e.g. plank 3 x 60 s).
-- med_protocol columns: schedule = times per day (a number, empty = 1); days = empty (daily),
-- weekdays 'Mon,Wed,Fri', or 'every N days' (counted from the row's start).
ALTER TABLE med_log ADD COLUMN created_at TEXT;
ALTER TABLE bloodwork ADD COLUMN created_at TEXT;
ALTER TABLE routine_items ADD COLUMN duration_s INTEGER;

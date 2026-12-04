-- body_readings gets created_at like the other logged tables (the duplicate guard looks at rows
-- written in the last 2 hours). SQLite cannot add a column with a non-constant default, so writers
-- set it explicitly (UTC 'YYYY-MM-DDTHH:MM:SSZ'); rows from before this migration keep NULL.
ALTER TABLE body_readings ADD COLUMN created_at TEXT;

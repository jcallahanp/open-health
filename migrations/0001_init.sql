-- open-health schema v1 (docs/DESIGN.md "Data").
-- Metric units stored. Times are local 'YYYY-MM-DDTHH:MM' in settings.timezone; dates 'YYYY-MM-DD'.
-- entry_id is the idempotency key of each logged entry (one entry may span several rows).

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE meals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entry_id TEXT NOT NULL,
  logged_at TEXT NOT NULL,
  meal_type TEXT,
  description TEXT NOT NULL,
  kcal REAL,
  protein_g REAL,
  carbs_g REAL,
  fat_g REAL,
  fiber_g REAL,
  sugar_g REAL,
  sodium_mg REAL,
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);
CREATE INDEX meals_entry_id ON meals(entry_id);
CREATE INDEX meals_logged_at ON meals(logged_at);

CREATE TABLE goals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  metric TEXT NOT NULL,
  target REAL NOT NULL,
  since TEXT NOT NULL
);
CREATE INDEX goals_metric_since ON goals(metric, since);

CREATE TABLE routines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  notes TEXT
);

CREATE TABLE routine_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  routine_id INTEGER NOT NULL REFERENCES routines(id) ON DELETE CASCADE,
  ord INTEGER NOT NULL,
  exercise TEXT NOT NULL,
  sets INTEGER,
  rep_min INTEGER,
  rep_max INTEGER,
  target_kg REAL,
  target_rpe REAL,
  rest_s INTEGER,
  notes TEXT
);
CREATE INDEX routine_items_routine ON routine_items(routine_id, ord);

CREATE TABLE workout_sets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entry_id TEXT NOT NULL,
  date TEXT NOT NULL,
  routine TEXT,
  exercise TEXT NOT NULL,
  set_no INTEGER,
  set_type TEXT,
  weight_kg REAL,
  reps INTEGER,
  rpe REAL,
  duration_s INTEGER,
  distance_m REAL,
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);
CREATE INDEX workout_sets_entry_id ON workout_sets(entry_id);
CREATE INDEX workout_sets_date ON workout_sets(date);
CREATE INDEX workout_sets_exercise_date ON workout_sets(exercise, date);

CREATE TABLE body_readings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entry_id TEXT NOT NULL,
  measured_at TEXT NOT NULL,
  weight_kg REAL,
  body_fat_pct REAL,
  systolic INTEGER,
  diastolic INTEGER,
  pulse INTEGER,
  source TEXT
);
CREATE INDEX body_readings_entry_id ON body_readings(entry_id);
CREATE INDEX body_readings_measured_at ON body_readings(measured_at);

CREATE TABLE daily_metrics (
  date TEXT PRIMARY KEY,
  steps INTEGER,
  active_kcal REAL,
  resting_hr REAL,
  hrv_ms REAL,
  sleep_h REAL,
  deep_h REAL,
  rem_h REAL,
  light_h REAL,
  awake_h REAL,
  bed_time TEXT,
  wake_time TEXT,
  weight_kg REAL,
  body_fat_pct REAL,
  vo2max REAL,
  source TEXT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE med_protocol (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  dose REAL,
  unit TEXT,
  schedule TEXT,
  days TEXT,
  start TEXT,
  "end" TEXT,
  notes TEXT
);
CREATE INDEX med_protocol_name_start ON med_protocol(name, start);

CREATE TABLE med_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entry_id TEXT NOT NULL,
  taken_at TEXT NOT NULL,
  name TEXT NOT NULL,
  dose REAL,
  unit TEXT,
  notes TEXT
);
CREATE INDEX med_log_entry_id ON med_log(entry_id);
CREATE INDEX med_log_taken_at ON med_log(taken_at);

CREATE TABLE bloodwork (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entry_id TEXT NOT NULL,
  date TEXT NOT NULL,
  marker TEXT NOT NULL,
  value REAL,
  value_text TEXT,
  unit TEXT,
  ref_low REAL,
  ref_high REAL,
  lab TEXT,
  grp TEXT
);
CREATE INDEX bloodwork_entry_id ON bloodwork(entry_id);
CREATE INDEX bloodwork_date ON bloodwork(date);
CREATE INDEX bloodwork_marker_date ON bloodwork(marker, date);

CREATE TABLE ingest_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  received_at TEXT NOT NULL,
  source TEXT NOT NULL,
  records INTEGER NOT NULL DEFAULT 0,
  error TEXT
);
CREATE INDEX ingest_log_received_at ON ingest_log(received_at);

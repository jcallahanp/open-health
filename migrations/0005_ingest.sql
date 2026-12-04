-- Chunk 8: wearable ingest (docs/DESIGN.md "Wearable ingest").
-- ingest_samples: the additive or averaged wearable values (steps, active energy, resting HR, HRV, VO2 max) one row
-- per vendor record, keyed by the vendor's record id or time. The apps send only what is new since their last sync,
-- so a day's total is rebuilt from every record of that day; a resend replaces its own rows and changes nothing.
CREATE TABLE ingest_samples (
  source TEXT NOT NULL,
  kind TEXT NOT NULL,
  key TEXT NOT NULL,
  date TEXT NOT NULL,
  value REAL NOT NULL,
  PRIMARY KEY (source, kind, key)
);
CREATE INDEX ingest_samples_date ON ingest_samples(source, date);

-- Wearable body readings have entry_id 'ingest:<source>:<measured_at>': one row per source and minute, so a resend
-- updates it instead of adding a second one. Hand-logged readings never use that prefix.
CREATE UNIQUE INDEX body_readings_ingest ON body_readings(entry_id) WHERE entry_id GLOB 'ingest:*';

-- Records of a request that were not used (unknown metric, out-of-range value, unreadable time).
ALTER TABLE ingest_log ADD COLUMN ignored INTEGER NOT NULL DEFAULT 0;

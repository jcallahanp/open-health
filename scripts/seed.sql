-- Demo seed (fake data only). Placeholder: chunk 5 adds ~60 days of fake data for every table.
-- Must stay re-runnable: npm run demo applies it on every start.
INSERT OR IGNORE INTO settings (key, value) VALUES ('timezone', 'UTC'), ('units', 'metric');

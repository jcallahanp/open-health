-- Chunk 4 fix: med_protocol.stopped = 1 on a row ended by update_med_protocol stop (not a fixed course), so a
-- restart can reopen it, and the every-N-days cycle restarts after a stop. A planned-only medication that is
-- stopped keeps one row with end = start - 1 (never in effect), so it stays listed as stopped.
ALTER TABLE med_protocol ADD COLUMN stopped INTEGER NOT NULL DEFAULT 0;
-- Rows from before this column: a row whose end is in the past with no row of the same name starting the next day was
-- stopped (or a finished course; either way nothing runs on from it); so was a cancelled plan (end = start - 1).
UPDATE med_protocol SET stopped = 1
WHERE "end" < start
   OR ("end" IS NOT NULL AND "end" < date('now') AND NOT EXISTS (SELECT 1 FROM med_protocol n
       WHERE n.id <> med_protocol.id AND lower(n.name) = lower(med_protocol.name) AND n.start = date(med_protocol."end", '+1 day')));

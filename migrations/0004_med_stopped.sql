-- Chunk 4 fix: med_protocol.stopped = 1 on a row ended by update_med_protocol stop (not a fixed course), so a
-- restart can reopen it, and the every-N-days cycle restarts after a stop. A planned-only medication that is
-- stopped keeps one row with end = start - 1 (never in effect), so it stays listed as stopped.
ALTER TABLE med_protocol ADD COLUMN stopped INTEGER NOT NULL DEFAULT 0;

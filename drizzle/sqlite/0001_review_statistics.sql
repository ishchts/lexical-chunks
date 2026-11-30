ALTER TABLE `progress` ADD `last_reviewed_at` integer;
--> statement-breakpoint
-- Before this migration, a zero interval meant a 10-minute delay.
UPDATE `progress`
SET `last_reviewed_at` = `next_review_at` - CASE
  WHEN `interval_ms` = 0 THEN 600000
  ELSE `interval_ms`
END;

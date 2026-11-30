CREATE TABLE `chunks` (
	`id` text PRIMARY KEY NOT NULL,
	`ru` text NOT NULL,
	`en` text NOT NULL,
	`examples` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `progress` (
	`chunk_id` text PRIMARY KEY NOT NULL,
	`interval_ms` integer NOT NULL,
	`next_review_at` integer NOT NULL,
	FOREIGN KEY (`chunk_id`) REFERENCES `chunks`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `progress_next_review_at` ON `progress` (`next_review_at`);
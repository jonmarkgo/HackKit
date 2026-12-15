CREATE TABLE `mlh_links` (
	`clerk_id` text(255) PRIMARY KEY NOT NULL,
	`mlh_user_id` text(36) NOT NULL,
	`participation_id` text(36),
	`participation_status` text(20),
	`profile_snapshot` text,
	`last_synced_at` integer,
	`last_error` text,
	FOREIGN KEY (`clerk_id`) REFERENCES `user_common_data`(`clerk_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `mlh_links_mlh_user_id_unique` ON `mlh_links` (`mlh_user_id`);

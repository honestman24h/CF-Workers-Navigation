ALTER TABLE `bookmarks` ADD COLUMN `pinned` integer NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE `bookmarks` ADD COLUMN `pinned_order` integer;
--> statement-breakpoint
CREATE INDEX `bookmarks_pinned_order_idx` ON `bookmarks` (`pinned_order`, `id`) WHERE `pinned` = 1;

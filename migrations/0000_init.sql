CREATE TABLE `categories` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `parent_id` integer,
  `name` text NOT NULL,
  `slug` text NOT NULL,
  `icon` text,
  `visibility` text DEFAULT 'private' NOT NULL,
  `sort_order` integer DEFAULT 0 NOT NULL,
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  `updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  FOREIGN KEY (`parent_id`) REFERENCES `categories`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `categories_slug_idx` ON `categories` (`slug`);
--> statement-breakpoint
CREATE INDEX `categories_parent_sort_idx` ON `categories` (`parent_id`, `sort_order`);
--> statement-breakpoint
CREATE INDEX `categories_visibility_parent_idx` ON `categories` (`visibility`, `parent_id`);
--> statement-breakpoint
CREATE TRIGGER `categories_depth_insert` BEFORE INSERT ON `categories`
WHEN NEW.`parent_id` IS NOT NULL AND (
  NEW.`parent_id` = NEW.`id`
  OR EXISTS (SELECT 1 FROM `categories` WHERE `id` = NEW.`parent_id` AND `parent_id` IS NOT NULL)
  OR EXISTS (SELECT 1 FROM `categories` WHERE `parent_id` = NEW.`id`)
)
BEGIN
  SELECT RAISE(ABORT, 'category_depth_limit');
END;
--> statement-breakpoint
CREATE TRIGGER `categories_depth_update` BEFORE UPDATE OF `parent_id` ON `categories`
WHEN NEW.`parent_id` IS NOT NULL AND (
  NEW.`parent_id` = NEW.`id`
  OR EXISTS (SELECT 1 FROM `categories` WHERE `id` = NEW.`parent_id` AND `parent_id` IS NOT NULL)
  OR EXISTS (SELECT 1 FROM `categories` WHERE `parent_id` = OLD.`id`)
)
BEGIN
  SELECT RAISE(ABORT, 'category_depth_limit');
END;
--> statement-breakpoint
INSERT INTO `categories` (`name`, `slug`, `icon`, `parent_id`, `sort_order`, `visibility`)
VALUES ('常用', 'common', 'Star', NULL, 0, 'public');
--> statement-breakpoint
CREATE TABLE `bookmarks` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `category_id` integer,
  `title` text NOT NULL,
  `url` text NOT NULL,
  `url_normalized` text DEFAULT '' NOT NULL,
  `description` text,
  `icon_url` text,
  `visibility` text DEFAULT 'private' NOT NULL,
  `sort_order` integer DEFAULT 0 NOT NULL,
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  `updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  FOREIGN KEY (`category_id`) REFERENCES `categories`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `bookmarks_category_sort_idx` ON `bookmarks` (`category_id`, `sort_order`, `id`);
--> statement-breakpoint
CREATE INDEX `bookmarks_visibility_category_idx` ON `bookmarks` (`visibility`, `category_id`);
--> statement-breakpoint
CREATE INDEX `bookmarks_url_normalized_idx` ON `bookmarks` (`url_normalized`);
--> statement-breakpoint
CREATE UNIQUE INDEX `bookmarks_category_url_normalized_idx` ON `bookmarks` (`category_id`, `url_normalized`) WHERE `category_id` IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX `bookmarks_uncategorized_url_normalized_idx` ON `bookmarks` (`url_normalized`) WHERE `category_id` IS NULL;
--> statement-breakpoint
CREATE TABLE `settings` (
  `key` text PRIMARY KEY NOT NULL,
  `value` text NOT NULL,
  `updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE TABLE `auth_sessions` (
  `id` text PRIMARY KEY NOT NULL,
  `token_hash` text NOT NULL,
  `user_agent` text,
  `ip` text,
  `location` text,
  `created_at` integer NOT NULL,
  `last_seen_at` integer DEFAULT 0 NOT NULL,
  `expires_at` integer NOT NULL,
  `persistent` integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `auth_sessions_token_hash_idx` ON `auth_sessions` (`token_hash`);
--> statement-breakpoint
CREATE INDEX `auth_sessions_expires_at_idx` ON `auth_sessions` (`expires_at`);

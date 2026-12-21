ALTER TABLE `categories` ADD COLUMN `name_key` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `categories` ADD COLUMN `system_key` text;
--> statement-breakpoint
UPDATE `categories`
SET `name_key` = CASE
  WHEN `slug` = 'common' AND `name` = '常用' THEN '常用'
  ELSE `slug`
END
WHERE `name_key` = '';
--> statement-breakpoint
UPDATE `categories`
SET `system_key` = 'common'
WHERE `id` = (
  SELECT `id` FROM `categories`
  WHERE `parent_id` IS NULL AND `slug` = 'common'
  ORDER BY `sort_order`, `id`
  LIMIT 1
)
AND NOT EXISTS (SELECT 1 FROM `categories` WHERE `system_key` = 'common');
--> statement-breakpoint
UPDATE `categories`
SET `system_key` = 'common'
WHERE `id` = (
  SELECT `id` FROM `categories`
  WHERE `parent_id` IS NULL AND `name_key` = '常用'
  ORDER BY `sort_order`, `id`
  LIMIT 1
)
AND NOT EXISTS (SELECT 1 FROM `categories` WHERE `system_key` = 'common');
--> statement-breakpoint
INSERT INTO `categories` (`name`, `slug`, `name_key`, `icon`, `parent_id`, `sort_order`, `visibility`, `system_key`)
SELECT
  '常用',
  CASE
    WHEN EXISTS (SELECT 1 FROM `categories` WHERE `slug` = 'common') THEN 'common-pinned'
    ELSE 'common'
  END,
  '常用',
  'Star',
  NULL,
  COALESCE((SELECT MIN(`sort_order`) - 1 FROM `categories` WHERE `parent_id` IS NULL), 0),
  'public',
  'common'
WHERE NOT EXISTS (SELECT 1 FROM `categories` WHERE `system_key` = 'common');
--> statement-breakpoint
CREATE UNIQUE INDEX `categories_system_key_idx` ON `categories` (`system_key`) WHERE `system_key` IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX `categories_root_name_key_idx` ON `categories` (`name_key`) WHERE `parent_id` IS NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX `categories_child_name_key_idx` ON `categories` (`parent_id`, `name_key`) WHERE `parent_id` IS NOT NULL;
--> statement-breakpoint
CREATE TRIGGER `categories_system_protect_delete` BEFORE DELETE ON `categories`
WHEN OLD.`system_key` IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'system_category_protected');
END;
--> statement-breakpoint
CREATE TRIGGER `categories_system_protect_update` BEFORE UPDATE OF `parent_id` ON `categories`
WHEN OLD.`system_key` IS NOT NULL AND NEW.`parent_id` IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'system_category_protected');
END;

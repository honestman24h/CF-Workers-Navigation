ALTER TABLE `categories` ADD COLUMN `view_mode` text DEFAULT 'comfortable' NOT NULL;
--> statement-breakpoint
UPDATE `categories`
SET `icon` = 'star'
WHERE `icon` = 'Star';
--> statement-breakpoint
UPDATE `categories`
SET `name_key` = CASE
  WHEN NOT EXISTS (
    SELECT 1 FROM `categories` AS `c`
    WHERE `c`.`id` != `categories`.`id`
      AND (`c`.`parent_id` IS NULL OR `c`.`parent_id` = `categories`.`parent_id`)
      AND `c`.`name_key` = `categories`.`name_key` || '-' || `categories`.`id`
  )
  THEN `name_key` || '-' || `id`
  ELSE `name_key` || '-promoted-' || `id`
END
WHERE `parent_id` IN (SELECT `id` FROM `categories` WHERE `system_key` = 'common')
  AND EXISTS (
    SELECT 1 FROM `categories` AS `root`
    WHERE `root`.`parent_id` IS NULL
      AND `root`.`name_key` = `categories`.`name_key`
      AND `root`.`id` != `categories`.`id`
  );
--> statement-breakpoint
UPDATE `categories`
SET
  `visibility` = CASE
    WHEN `visibility` = 'private'
      OR EXISTS (
        SELECT 1 FROM `categories` AS `p`
        WHERE `p`.`id` = `categories`.`parent_id` AND `p`.`visibility` = 'private'
      )
    THEN 'private'
    ELSE 'public'
  END,
  `sort_order` = MAX(0, `sort_order`) + MAX(0, COALESCE((SELECT MAX(`sort_order`) + 1 FROM `categories` WHERE `parent_id` IS NULL), 0)),
  `parent_id` = NULL,
  `updated_at` = CURRENT_TIMESTAMP
WHERE `parent_id` IN (SELECT `id` FROM `categories` WHERE `system_key` = 'common');
--> statement-breakpoint
CREATE TRIGGER `categories_common_no_children_insert` BEFORE INSERT ON `categories`
WHEN NEW.`parent_id` IS NOT NULL AND EXISTS (
  SELECT 1 FROM `categories` WHERE `id` = NEW.`parent_id` AND `system_key` = 'common'
)
BEGIN
  SELECT RAISE(ABORT, 'common_category_no_children');
END;
--> statement-breakpoint
CREATE TRIGGER `categories_common_no_children_update` BEFORE UPDATE OF `parent_id` ON `categories`
WHEN NEW.`parent_id` IS NOT NULL AND EXISTS (
  SELECT 1 FROM `categories` WHERE `id` = NEW.`parent_id` AND `system_key` = 'common'
)
BEGIN
  SELECT RAISE(ABORT, 'common_category_no_children');
END;

INSERT OR IGNORE INTO `settings` (`key`, `value`, `updated_at`)
SELECT 'common_view_mode', `view_mode`, CURRENT_TIMESTAMP
FROM `categories`
WHERE `system_key` = 'common'
  AND `view_mode` IN ('comfortable', 'compact')
LIMIT 1;
--> statement-breakpoint
UPDATE `bookmarks`
SET
  `pinned` = 1,
  `pinned_order` = `ranked`.`next_pinned_order`
FROM (
  SELECT
    `b`.`id`,
    MAX(0, COALESCE((
      SELECT MAX(`p`.`pinned_order`) + 1
      FROM `bookmarks` AS `p`
      WHERE `p`.`pinned` = 1
        AND (`p`.`category_id` IS NULL OR `p`.`category_id` NOT IN (SELECT `id` FROM `categories` WHERE `system_key` = 'common'))
    ), 0)) + ROW_NUMBER() OVER (ORDER BY `b`.`sort_order` ASC, `b`.`id` ASC) - 1 AS `next_pinned_order`
  FROM `bookmarks` AS `b`
  WHERE `b`.`category_id` IN (SELECT `id` FROM `categories` WHERE `system_key` = 'common')
) AS `ranked`
WHERE `bookmarks`.`id` = `ranked`.`id`;
--> statement-breakpoint
UPDATE `bookmarks`
SET
  `pinned` = 1,
  `pinned_order` = COALESCE(`bookmarks`.`pinned_order`, `matched`.`legacy_pinned_order`),
  `updated_at` = CURRENT_TIMESTAMP
FROM (
  SELECT
    (
      SELECT MIN(`other`.`id`)
      FROM `bookmarks` AS `other`
      WHERE (`other`.`category_id` IS NULL OR `other`.`category_id` NOT IN (SELECT `id` FROM `categories` WHERE `system_key` = 'common'))
        AND `other`.`url_normalized` = `cb`.`url_normalized`
    ) AS `target_id`,
    `cb`.`pinned_order` AS `legacy_pinned_order`
  FROM `bookmarks` AS `cb`
  WHERE `cb`.`category_id` IN (SELECT `id` FROM `categories` WHERE `system_key` = 'common')
) AS `matched`
WHERE `bookmarks`.`id` = `matched`.`target_id`;
--> statement-breakpoint
UPDATE `bookmarks`
SET
  `visibility` = `migrated`.`next_visibility`,
  `sort_order` = `migrated`.`next_sort_order`,
  `category_id` = NULL,
  `updated_at` = CURRENT_TIMESTAMP
FROM (
  SELECT
    `cb`.`id`,
    CASE
      WHEN `cb`.`visibility` = 'private' OR `c`.`visibility` = 'private'
      THEN 'private'
      ELSE 'public'
    END AS `next_visibility`,
    MAX(0, COALESCE((SELECT MAX(`u`.`sort_order`) + 1 FROM `bookmarks` AS `u` WHERE `u`.`category_id` IS NULL), 0))
      + ROW_NUMBER() OVER (ORDER BY `cb`.`pinned_order` ASC, `cb`.`id` ASC) - 1 AS `next_sort_order`
  FROM `bookmarks` AS `cb`
  INNER JOIN `categories` AS `c` ON `c`.`id` = `cb`.`category_id`
  WHERE `c`.`system_key` = 'common'
    AND NOT EXISTS (
      SELECT 1
      FROM `bookmarks` AS `other`
      WHERE (`other`.`category_id` IS NULL OR `other`.`category_id` NOT IN (SELECT `id` FROM `categories` WHERE `system_key` = 'common'))
        AND `other`.`url_normalized` = `cb`.`url_normalized`
    )
) AS `migrated`
WHERE `bookmarks`.`id` = `migrated`.`id`;
--> statement-breakpoint
DELETE FROM `bookmarks`
WHERE `category_id` IN (SELECT `id` FROM `categories` WHERE `system_key` = 'common');
--> statement-breakpoint
UPDATE `bookmarks`
SET `pinned_order` = `ordered`.`seq`
FROM (
  SELECT
    `id`,
    ROW_NUMBER() OVER (ORDER BY COALESCE(`pinned_order`, 2147483647) ASC, `id` ASC) - 1 AS `seq`
  FROM `bookmarks`
  WHERE `pinned` = 1
) AS `ordered`
WHERE `bookmarks`.`id` = `ordered`.`id`;
--> statement-breakpoint
UPDATE `bookmarks`
SET `pinned_order` = NULL
WHERE `pinned` = 0 AND `pinned_order` IS NOT NULL;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `categories_system_protect_delete`;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `categories_system_protect_update`;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `categories_common_no_children_insert`;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `categories_common_no_children_update`;
--> statement-breakpoint
DROP INDEX IF EXISTS `categories_system_key_idx`;
--> statement-breakpoint
DELETE FROM `categories` WHERE `system_key` = 'common';
--> statement-breakpoint
ALTER TABLE `categories` DROP COLUMN `system_key`;
--> statement-breakpoint
UPDATE `categories`
SET
  `slug` = CASE
    WHEN NOT EXISTS (SELECT 1 FROM `categories` AS `c` WHERE `c`.`slug` = 'common-category')
      THEN 'common-category'
    WHEN NOT EXISTS (SELECT 1 FROM `categories` AS `c` WHERE `c`.`slug` = 'common-' || `categories`.`id`)
      THEN 'common-' || `categories`.`id`
    ELSE 'common-category-' || `categories`.`id` || '-' || COALESCE((SELECT MAX(`id`) + 1 FROM `categories`), 1)
  END,
  `updated_at` = CURRENT_TIMESTAMP
WHERE `slug` = 'common';

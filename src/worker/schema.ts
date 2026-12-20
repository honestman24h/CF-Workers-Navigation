import { sql } from 'drizzle-orm';
import {
  AnySQLiteColumn,
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';

// parent_id 的两层约束由 0000_init.sql 的触发器维护；所有分类平等，无系统锁定。
export const categories = sqliteTable(
  'categories',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    parentId: integer('parent_id').references((): AnySQLiteColumn => categories.id, {
      onDelete: 'cascade',
    }),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    icon: text('icon'),
    visibility: text('visibility', { enum: ['public', 'private'] })
      .notNull()
      .default('private'),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: text('created_at')
      .notNull()
      .default(sql`CURRENT_TIMESTAMP`),
    updatedAt: text('updated_at')
      .notNull()
      .default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [
    uniqueIndex('categories_slug_idx').on(table.slug),
    index('categories_parent_sort_idx').on(table.parentId, table.sortOrder),
    index('categories_visibility_parent_idx').on(table.visibility, table.parentId),
  ],
);

export const bookmarks = sqliteTable(
  'bookmarks',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    categoryId: integer('category_id').references(() => categories.id, { onDelete: 'set null' }),
    title: text('title').notNull(),
    url: text('url').notNull(),
    urlNormalized: text('url_normalized').notNull().default(''),
    description: text('description'),
    iconUrl: text('icon_url'),
    visibility: text('visibility', { enum: ['public', 'private'] })
      .notNull()
      .default('private'),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: text('created_at')
      .notNull()
      .default(sql`CURRENT_TIMESTAMP`),
    updatedAt: text('updated_at')
      .notNull()
      .default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [
    index('bookmarks_category_sort_idx').on(table.categoryId, table.sortOrder, table.id),
    index('bookmarks_visibility_category_idx').on(table.visibility, table.categoryId),
    index('bookmarks_url_normalized_idx').on(table.urlNormalized),
    uniqueIndex('bookmarks_category_url_normalized_idx')
      .on(table.categoryId, table.urlNormalized)
      .where(sql`${table.categoryId} IS NOT NULL`),
    uniqueIndex('bookmarks_uncategorized_url_normalized_idx')
      .on(table.urlNormalized)
      .where(sql`${table.categoryId} IS NULL`),
  ],
);

export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updatedAt: text('updated_at')
    .notNull()
    .default(sql`CURRENT_TIMESTAMP`),
});

export const authSessions = sqliteTable(
  'auth_sessions',
  {
    id: text('id').primaryKey(),
    tokenHash: text('token_hash').notNull(),
    userAgent: text('user_agent'),
    ip: text('ip'),
    location: text('location'),
    createdAt: integer('created_at').notNull(),
    lastSeenAt: integer('last_seen_at').notNull().default(0),
    expiresAt: integer('expires_at').notNull(),
    persistent: integer('persistent', { mode: 'boolean' }).notNull().default(true),
  },
  (table) => [
    uniqueIndex('auth_sessions_token_hash_idx').on(table.tokenHash),
    index('auth_sessions_expires_at_idx').on(table.expiresAt),
  ],
);

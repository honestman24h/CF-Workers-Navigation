import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { describe, expect, it } from 'vitest';

const initSql = readFileSync(resolve(process.cwd(), 'migrations/0000_init.sql'), 'utf8');
const upgradeSql = readFileSync(
  resolve(process.cwd(), 'migrations/0001_common_favorites_and_scoped_categories.sql'),
  'utf8',
);

function execStatements(db: DatabaseSync, sqlText: string) {
  for (const statement of sqlText.split('--> statement-breakpoint')) {
    const trimmed = statement.trim();
    if (trimmed) db.exec(trimmed);
  }
}

describe('0001 migration upgrade safety on pre-existing databases', () => {
  it('succeeds when both (slug=common, name=常用) and (slug=常用, name=常用) already coexist at root', () => {
    const db = new DatabaseSync(':memory:');
    execStatements(db, initSql);
    db.exec(
      "INSERT INTO categories (name, slug, icon, parent_id, sort_order, visibility) VALUES ('常用', '常用', 'Folder', NULL, 1, 'public')",
    );

    execStatements(db, upgradeSql);

    const rows = db
      .prepare('SELECT id, name, slug, name_key, system_key FROM categories ORDER BY id')
      .all() as Array<{
      id: number;
      name: string;
      slug: string;
      name_key: string;
      system_key: string | null;
    }>;
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ slug: 'common', name_key: 'common', system_key: 'common' });
    expect(rows[1]).toMatchObject({ slug: '常用', name_key: '常用', system_key: null });
    db.close();
  });

  it('inserts a non-negative sort_order common root with collision-free slug when common was downgraded and common-pinned is taken', () => {
    const db = new DatabaseSync(':memory:');
    execStatements(db, initSql);
    db.exec(
      "INSERT INTO categories (name, slug, icon, parent_id, sort_order, visibility) VALUES ('研发', 'dev', 'Code', NULL, 0, 'public')",
    );
    db.exec(
      "INSERT INTO categories (name, slug, icon, parent_id, sort_order, visibility) VALUES ('Common Pinned', 'common-pinned', 'Folder', NULL, 1, 'public')",
    );
    // Move seeded 'common' under '研发'
    db.exec("UPDATE categories SET parent_id = 2 WHERE slug = 'common'");

    execStatements(db, upgradeSql);

    const common = db
      .prepare(
        "SELECT name, slug, name_key, parent_id, sort_order, system_key FROM categories WHERE system_key = 'common'",
      )
      .get() as {
      name: string;
      slug: string;
      name_key: string;
      parent_id: number | null;
      sort_order: number;
      system_key: string;
    };
    expect(common).toMatchObject({
      name: '常用',
      name_key: '常用',
      parent_id: null,
      sort_order: 0,
      system_key: 'common',
    });
    expect(common.slug).toMatch(/^common-system-\d+$/);

    const roots = db
      .prepare(
        'SELECT slug, sort_order FROM categories WHERE parent_id IS NULL ORDER BY sort_order',
      )
      .all() as Array<{ slug: string; sort_order: number }>;
    expect(roots.every((r) => r.sort_order >= 0)).toBe(true);
    expect(roots[0].slug).toBe(common.slug);
    db.close();
  });

  it('claims an existing root named 常用 when slug=common was previously deleted', () => {
    const db = new DatabaseSync(':memory:');
    execStatements(db, initSql);
    db.exec("DELETE FROM categories WHERE slug = 'common'");
    db.exec(
      "INSERT INTO categories (name, slug, icon, parent_id, sort_order, visibility) VALUES ('常用', '常用', 'Star', NULL, 0, 'private')",
    );

    execStatements(db, upgradeSql);

    const rows = db
      .prepare('SELECT name, slug, name_key, visibility, system_key FROM categories')
      .all() as Array<{
      name: string;
      slug: string;
      name_key: string;
      visibility: string;
      system_key: string | null;
    }>;
    expect(rows).toEqual([
      { name: '常用', slug: '常用', name_key: '常用', visibility: 'private', system_key: 'common' },
    ]);
    db.close();
  });
});

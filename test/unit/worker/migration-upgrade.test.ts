import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { describe, expect, it } from 'vitest';

const initSql = readFileSync(resolve(process.cwd(), 'migrations/0000_init.sql'), 'utf8');
const upgradeSql = readFileSync(
  resolve(process.cwd(), 'migrations/0001_common_favorites_and_scoped_categories.sql'),
  'utf8',
);
const upgrade0002Sql = readFileSync(
  resolve(process.cwd(), 'migrations/0002_common_no_children_and_category_view_mode.sql'),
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

  it('0002 promotes pre-existing children under private common with solidified privacy, normalizes Star icon and adds view_mode', () => {
    const db = new DatabaseSync(':memory:');
    execStatements(db, initSql);
    execStatements(db, upgradeSql);

    // Simulate pre-0002 state: private common with a public child whose name_key collides with an existing root
    db.exec("UPDATE categories SET visibility = 'private' WHERE system_key = 'common'");
    db.exec(
      "INSERT INTO categories (name, slug, name_key, icon, parent_id, sort_order, visibility) VALUES ('工具', 'tools-root', '工具', 'wrench', NULL, 1, 'public')",
    );
    db.exec(
      "INSERT INTO categories (name, slug, name_key, icon, parent_id, sort_order, visibility) VALUES ('工具', 'common-tools', '工具', 'wrench', 1, 0, 'public')",
    );

    execStatements(db, upgrade0002Sql);

    const common = db
      .prepare("SELECT icon, view_mode FROM categories WHERE system_key = 'common'")
      .get() as { icon: string; view_mode: string };
    expect(common).toEqual({ icon: 'star', view_mode: 'comfortable' });

    const promoted = db
      .prepare("SELECT parent_id, visibility, name_key FROM categories WHERE slug = 'common-tools'")
      .get() as { parent_id: number | null; visibility: string; name_key: string };
    expect(promoted.parent_id).toBeNull();
    expect(promoted.visibility).toBe('private');
    expect(promoted.name_key).toMatch(/^工具-\d+$/);

    // Post-0002 triggers forbid inserting a child under common
    expect(() =>
      db.exec(
        "INSERT INTO categories (name, slug, name_key, parent_id) VALUES ('Bad', 'bad', 'bad', 1)",
      ),
    ).toThrow('common_category_no_children');
    db.close();
  });
});

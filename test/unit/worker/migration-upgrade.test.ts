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
const upgrade0003Path = resolve(process.cwd(), 'migrations/0003_api_tokens.sql');
const upgrade0004Path = resolve(process.cwd(), 'migrations/0004_bookmark_pinned.sql');
const upgrade0005Path = resolve(process.cwd(), 'migrations/0005_contract_pinned_common.sql');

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

  it('0003 adds api_tokens with unique token_hash on a non-empty database without disturbing existing data or triggers', () => {
    const db = new DatabaseSync(':memory:');
    execStatements(db, initSql);
    execStatements(db, upgradeSql);
    execStatements(db, upgrade0002Sql);

    db.exec(
      "INSERT INTO bookmarks (category_id, title, url, url_normalized, visibility) VALUES (NULL, 'Example', 'https://example.com', 'https://example.com', 'public')",
    );
    db.exec("INSERT INTO settings (key, value) VALUES ('site_title', 'My Nav')");

    const upgrade0003Sql = readFileSync(upgrade0003Path, 'utf8');
    execStatements(db, upgrade0003Sql);

    const tables = (
      db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
        )
        .all() as Array<{ name: string }>
    ).map((r) => r.name);
    expect(tables).toEqual(['api_tokens', 'auth_sessions', 'bookmarks', 'categories', 'settings']);

    const existingBookmark = db
      .prepare("SELECT title FROM bookmarks WHERE url = 'https://example.com'")
      .get() as { title: string } | undefined;
    expect(existingBookmark?.title).toBe('Example');

    db.exec(
      "INSERT INTO api_tokens (id, name, token_prefix, token_hash, created_at) VALUES ('t1', 'Firefox', 'nav_1234', 'sha256-a', 1700000000)",
    );
    const inserted = db
      .prepare("SELECT name, last_used_at FROM api_tokens WHERE id = 't1'")
      .get() as { name: string; last_used_at: number };
    expect(inserted).toEqual({ name: 'Firefox', last_used_at: 0 });

    expect(() =>
      db.exec(
        "INSERT INTO api_tokens (id, name, token_prefix, token_hash, created_at) VALUES ('t2', 'Chrome', 'nav_5678', 'sha256-a', 1700000001)",
      ),
    ).toThrow(/UNIQUE constraint failed/);

    db.close();
  });

  it('0004 adds pinned, pinned_order and partial order index on a non-empty database without disturbing legacy common category or triggers', () => {
    const db = new DatabaseSync(':memory:');
    execStatements(db, initSql);
    execStatements(db, upgradeSql);
    execStatements(db, upgrade0002Sql);
    execStatements(db, readFileSync(upgrade0003Path, 'utf8'));

    db.exec(
      "INSERT INTO categories (name, slug, name_key, parent_id, sort_order, visibility) VALUES ('Dev', 'dev', 'dev', NULL, 1, 'public')",
    );
    db.exec(
      "INSERT INTO bookmarks (category_id, title, url, url_normalized, visibility, sort_order) VALUES (2, 'Docs', 'https://docs.example.com', 'https://docs.example.com', 'public', 0)",
    );
    db.exec(
      "INSERT INTO bookmarks (category_id, title, url, url_normalized, visibility, sort_order) VALUES (NULL, 'Loose', 'https://loose.example.com', 'https://loose.example.com', 'private', 0)",
    );

    execStatements(db, readFileSync(upgrade0004Path, 'utf8'));

    const existing = db
      .prepare('SELECT title, pinned, pinned_order FROM bookmarks ORDER BY id')
      .all() as Array<{ title: string; pinned: number; pinned_order: number | null }>;
    expect(existing).toEqual([
      { title: 'Docs', pinned: 0, pinned_order: null },
      { title: 'Loose', pinned: 0, pinned_order: null },
    ]);

    db.exec("UPDATE bookmarks SET pinned = 1, pinned_order = 0 WHERE title = 'Docs'");
    const pinnedRow = db
      .prepare("SELECT pinned, pinned_order FROM bookmarks WHERE title = 'Docs'")
      .get() as { pinned: number; pinned_order: number | null };
    expect(pinnedRow).toEqual({ pinned: 1, pinned_order: 0 });

    const plan = db
      .prepare(
        'EXPLAIN QUERY PLAN SELECT id FROM bookmarks WHERE pinned = 1 ORDER BY pinned_order ASC, id ASC',
      )
      .all() as Array<{ detail: string }>;
    expect(plan.some((row) => row.detail.includes('bookmarks_pinned_order_idx'))).toBe(true);

    // Legacy system common category and its protection triggers remain intact in expand phase
    const common = db
      .prepare("SELECT id, system_key FROM categories WHERE system_key = 'common'")
      .get() as { id: number; system_key: string } | undefined;
    expect(common?.system_key).toBe('common');
    expect(() => db.exec(`DELETE FROM categories WHERE id = ${common!.id}`)).toThrow(
      'system_category_delete_protected',
    );

    db.close();
  });

  it('0005 migrates legacy common bookmarks losslessly with deduplication, privacy solidification, view_mode backfill and schema cleanup', () => {
    const db = new DatabaseSync(':memory:');
    execStatements(db, initSql);
    execStatements(db, upgradeSql);
    execStatements(db, upgrade0002Sql);
    execStatements(db, readFileSync(upgrade0003Path, 'utf8'));
    execStatements(db, readFileSync(upgrade0004Path, 'utf8'));

    // Private legacy common category with custom view_mode = 'compact'
    db.exec(
      "UPDATE categories SET visibility = 'private', view_mode = 'compact' WHERE system_key = 'common'",
    );
    const commonId = (
      db.prepare("SELECT id FROM categories WHERE system_key = 'common'").get() as { id: number }
    ).id;

    // Create two regular categories
    db.exec(
      "INSERT INTO categories (name, slug, name_key, parent_id, sort_order, visibility) VALUES ('Frontend', 'frontend', 'frontend', NULL, 1, 'public')",
    );
    db.exec(
      "INSERT INTO categories (name, slug, name_key, parent_id, sort_order, visibility) VALUES ('Backend', 'backend', 'backend', NULL, 2, 'public')",
    );
    const feId = (
      db.prepare("SELECT id FROM categories WHERE slug = 'frontend'").get() as { id: number }
    ).id;
    const beId = (
      db.prepare("SELECT id FROM categories WHERE slug = 'backend'").get() as { id: number }
    ).id;

    // Pre-existing bookmarks outside common:
    // - GitHub exists in both Frontend (earlier id) and Backend (later id)
    // - LooseExisting exists in uncategorized with sort_order = 5
    db.exec(`
      INSERT INTO bookmarks (category_id, title, url, url_normalized, visibility, sort_order)
      VALUES
        (${feId}, 'GitHub FE', 'https://github.com', 'https://github.com/', 'public', 0),
        (${beId}, 'GitHub BE', 'https://github.com/', 'https://github.com/', 'public', 0),
        (NULL, 'Loose Existing', 'https://loose.example.com', 'https://loose.example.com/', 'public', 5),
        (NULL, 'Other Loose', 'https://other-loose.example.com', 'https://other-loose.example.com/', 'public', 2);
    `);

    // Legacy common bookmarks with interleaved order:
    // sort=0: only in common (explicit public under private common -> solidified private in uncategorized)
    // sort=1: duplicate of GitHub (must pin earlier Frontend id, delete copy)
    // sort=2: only in common (explicit private -> stays private in uncategorized)
    // sort=3: duplicate of Loose Existing (must pin existing uncategorized row, delete copy)
    db.exec(`
      INSERT INTO bookmarks (category_id, title, url, url_normalized, visibility, sort_order)
      VALUES
        (${commonId}, 'Only Common Public', 'https://only-pub.example.com', 'https://only-pub.example.com/', 'public', 0),
        (${commonId}, 'GitHub Copy', 'https://github.com', 'https://github.com/', 'public', 1),
        (${commonId}, 'Only Common Private', 'https://only-priv.example.com', 'https://only-priv.example.com/', 'private', 2),
        (${commonId}, 'Loose Copy', 'https://loose.example.com', 'https://loose.example.com/', 'public', 3);
    `);

    execStatements(db, readFileSync(upgrade0005Path, 'utf8'));

    // 1. common_view_mode backfilled from legacy common category
    const commonViewMode = db
      .prepare("SELECT value FROM settings WHERE key = 'common_view_mode'")
      .get() as { value: string } | undefined;
    expect(commonViewMode?.value).toBe('compact');

    // 2. Legacy common category deleted and system_key column removed
    const catCols = (
      db.prepare('PRAGMA table_info(categories)').all() as Array<{ name: string }>
    ).map((c) => c.name);
    expect(catCols).not.toContain('system_key');
    const remainingCategories = db
      .prepare('SELECT slug FROM categories ORDER BY id')
      .all() as Array<{ slug: string }>;
    expect(remainingCategories.map((c) => c.slug)).toEqual(['frontend', 'backend']);

    // 3. Old triggers and system_key index removed, depth triggers preserved
    const triggers = (
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' ORDER BY name")
        .all() as Array<{
        name: string;
      }>
    ).map((t) => t.name);
    expect(triggers).toEqual(['categories_depth_insert', 'categories_depth_update']);
    const indexes = (
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' ORDER BY name")
        .all() as Array<{
        name: string;
      }>
    ).map((i) => i.name);
    expect(indexes).not.toContain('categories_system_key_idx');

    // 4. Pinned bookmarks preserve exact legacy order with contiguous 0..N-1 pinned_order
    const pinned = db
      .prepare(
        'SELECT title, category_id, visibility, sort_order, pinned, pinned_order FROM bookmarks WHERE pinned = 1 ORDER BY pinned_order ASC, id ASC',
      )
      .all() as Array<{
      title: string;
      category_id: number | null;
      visibility: string;
      sort_order: number;
      pinned: number;
      pinned_order: number;
    }>;
    expect(pinned).toEqual([
      {
        title: 'Only Common Public',
        category_id: null,
        visibility: 'private',
        sort_order: 6,
        pinned: 1,
        pinned_order: 0,
      },
      {
        title: 'GitHub FE',
        category_id: feId,
        visibility: 'public',
        sort_order: 0,
        pinned: 1,
        pinned_order: 1,
      },
      {
        title: 'Only Common Private',
        category_id: null,
        visibility: 'private',
        sort_order: 7,
        pinned: 1,
        pinned_order: 2,
      },
      {
        title: 'Loose Existing',
        category_id: null,
        visibility: 'public',
        sort_order: 5,
        pinned: 1,
        pinned_order: 3,
      },
    ]);

    // 5. Later duplicate (GitHub BE) and unrelated loose bookmark stay unpinned; redundant copies removed
    const unpinned = db
      .prepare('SELECT title, pinned, pinned_order FROM bookmarks WHERE pinned = 0 ORDER BY id')
      .all() as Array<{ title: string; pinned: number; pinned_order: number | null }>;
    expect(unpinned).toEqual([
      { title: 'GitHub BE', pinned: 0, pinned_order: null },
      { title: 'Other Loose', pinned: 0, pinned_order: null },
    ]);

    db.close();
  });

  it('0005 preserves existing common_view_mode, normalizes mixed pinned orders, keeps public common-only visibility and disambiguates slug=common on regular categories', () => {
    const db = new DatabaseSync(':memory:');
    execStatements(db, initSql);

    // Pre-0001 state: seeded slug='common' was moved under a regular root so 0001 creates a separate system common
    db.exec(
      "INSERT INTO categories (name, slug, icon, parent_id, sort_order, visibility) VALUES ('研发', 'dev', 'Code', NULL, 0, 'public')",
    );
    db.exec(
      "INSERT INTO categories (name, slug, icon, parent_id, sort_order, visibility) VALUES ('Common Category', 'common-category', 'Folder', NULL, 1, 'public')",
    );
    db.exec("UPDATE categories SET parent_id = 2, name = '常用历史' WHERE slug = 'common'");

    execStatements(db, upgradeSql);
    execStatements(db, upgrade0002Sql);
    execStatements(db, readFileSync(upgrade0003Path, 'utf8'));
    execStatements(db, readFileSync(upgrade0004Path, 'utf8'));

    const commonId = (
      db.prepare("SELECT id FROM categories WHERE system_key = 'common'").get() as { id: number }
    ).id;
    const devId = (
      db.prepare("SELECT id FROM categories WHERE slug = 'dev'").get() as { id: number }
    ).id;

    // Admin already configured common_view_mode = 'comfortable' while legacy common had 'compact'
    db.exec(
      "UPDATE categories SET view_mode = 'compact', visibility = 'public' WHERE id = " + commonId,
    );
    db.exec("INSERT INTO settings (key, value) VALUES ('common_view_mode', 'comfortable')");

    // Two bookmarks were already pinned during 0004 expand phase with inverted id vs pinned_order (sparse)
    db.exec(`
      INSERT INTO bookmarks (category_id, title, url, url_normalized, visibility, sort_order, pinned, pinned_order)
      VALUES
        (${devId}, 'Already Pinned Second', 'https://already-2.example.com', 'https://already-2.example.com/', 'public', 0, 1, 20),
        (${devId}, 'Already Pinned First', 'https://already-1.example.com', 'https://already-1.example.com/', 'public', 1, 1, 5);
    `);
    // Public-only bookmarks inside public legacy common with inverted id vs sort_order
    db.exec(`
      INSERT INTO bookmarks (category_id, title, url, url_normalized, visibility, sort_order)
      VALUES
        (${commonId}, 'Public Common Later', 'https://pub-later.example.com', 'https://pub-later.example.com/', 'public', 10),
        (${commonId}, 'Public Common Earlier', 'https://pub-earlier.example.com', 'https://pub-earlier.example.com/', 'public', 2);
    `);

    execStatements(db, readFileSync(upgrade0005Path, 'utf8'));

    // Existing common_view_mode setting is NOT overwritten
    const setting = db
      .prepare("SELECT value FROM settings WHERE key = 'common_view_mode'")
      .get() as { value: string };
    expect(setting.value).toBe('comfortable');

    // Regular category that held slug='common' is disambiguated without colliding with 'common-category', keeping name intact
    const movedCommon = db
      .prepare("SELECT name, slug, name_key FROM categories WHERE name = '常用历史'")
      .get() as { name: string; slug: string; name_key: string };
    expect(movedCommon.name).toBe('常用历史');
    expect(movedCommon.slug).not.toBe('common');
    expect(movedCommon.slug).not.toBe('common-category');
    expect(db.prepare("SELECT id FROM categories WHERE slug = 'common'").get()).toBeUndefined();

    // Pinned bookmarks have contiguous 0-based pinned_order preserving inverted id vs order, and public visibility is preserved
    const pinned = db
      .prepare(
        'SELECT title, category_id, visibility, pinned_order FROM bookmarks WHERE pinned = 1 ORDER BY pinned_order ASC, id ASC',
      )
      .all() as Array<{
      title: string;
      category_id: number | null;
      visibility: string;
      pinned_order: number;
    }>;
    expect(pinned).toEqual([
      {
        title: 'Already Pinned First',
        category_id: devId,
        visibility: 'public',
        pinned_order: 0,
      },
      {
        title: 'Already Pinned Second',
        category_id: devId,
        visibility: 'public',
        pinned_order: 1,
      },
      {
        title: 'Public Common Earlier',
        category_id: null,
        visibility: 'public',
        pinned_order: 2,
      },
      {
        title: 'Public Common Later',
        category_id: null,
        visibility: 'public',
        pinned_order: 3,
      },
    ]);

    db.close();
  });
});

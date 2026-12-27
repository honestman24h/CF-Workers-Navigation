import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';

import { createCategory, resetDatabase } from './_helpers';

describe('5-table database schema and constraints', () => {
  beforeEach(() => resetDatabase());

  it('contains only the 5 core tables with api_tokens, system_key and name_key on categories and no FTS/tags/archive/trash', async () => {
    const tables = await env.DB.prepare(
      `SELECT name FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name != 'd1_migrations' ORDER BY name`,
    ).all<{ name: string }>();
    expect(tables.results.map((r) => r.name)).toEqual([
      'api_tokens',
      'auth_sessions',
      'bookmarks',
      'categories',
      'settings',
    ]);

    const apiTokenCols = await env.DB.prepare('PRAGMA table_info(api_tokens)').all<{
      name: string;
    }>();
    expect(apiTokenCols.results.map((c) => c.name)).toEqual([
      'id',
      'name',
      'token_prefix',
      'token_hash',
      'created_at',
      'last_used_at',
    ]);

    await env.DB.prepare(
      "INSERT INTO api_tokens(id,name,token_prefix,token_hash,created_at,last_used_at) VALUES('tok-1','Home Firefox','nav_abcd1234','hash-1',1700000000,0)",
    ).run();
    await expect(
      env.DB.prepare(
        "INSERT INTO api_tokens(id,name,token_prefix,token_hash,created_at,last_used_at) VALUES('tok-2','Work Chrome','nav_efgh5678','hash-1',1700000001,0)",
      ).run(),
    ).rejects.toThrow('UNIQUE constraint failed');

    const categoryCols = await env.DB.prepare('PRAGMA table_info(categories)').all<{
      name: string;
    }>();
    expect(categoryCols.results.map((c) => c.name)).toEqual(
      expect.arrayContaining(['system_key', 'name_key', 'view_mode']),
    );

    const bookmarkCols = await env.DB.prepare('PRAGMA table_info(bookmarks)').all<{
      name: string;
    }>();
    const bmNames = bookmarkCols.results.map((c) => c.name);
    expect(bmNames).toEqual(expect.arrayContaining(['pinned', 'pinned_order']));
    expect(bmNames).not.toContain('archived_at');
    expect(bmNames).not.toContain('deleted_at');
    expect(bmNames).not.toContain('is_pinned');

    const sessionCols = await env.DB.prepare('PRAGMA table_info(auth_sessions)').all<{
      name: string;
    }>();
    expect(sessionCols.results.map((c) => c.name)).toEqual(
      expect.arrayContaining(['ip', 'location', 'last_seen_at', 'persistent']),
    );

    const triggers = await env.DB.prepare(
      `SELECT name FROM sqlite_master WHERE type = 'trigger' ORDER BY name`,
    ).all<{ name: string }>();
    expect(triggers.results.map((t) => t.name)).toEqual([
      'categories_common_no_children_insert',
      'categories_common_no_children_update',
      'categories_depth_insert',
      'categories_depth_update',
      'categories_system_protect_delete',
      'categories_system_protect_update',
    ]);
  });

  it('enforces scoped category name_key uniqueness and protects the common system category via DB triggers', async () => {
    const rootA = await createCategory({ name: 'Frontend', visibility: 'public' });
    const rootB = await createCategory({ name: 'Backend', visibility: 'public' });

    // Same name_key under different parents (and vs root) is allowed at DB level
    await env.DB.prepare(
      "INSERT INTO categories(name,slug,name_key,parent_id) VALUES('Tools','tools','tools',NULL)",
    ).run();
    await env.DB.prepare(
      "INSERT INTO categories(name,slug,name_key,parent_id) VALUES('Tools','frontend-tools','tools',?)",
    )
      .bind(rootA.id)
      .run();
    await env.DB.prepare(
      "INSERT INTO categories(name,slug,name_key,parent_id) VALUES('Tools','backend-tools','tools',?)",
    )
      .bind(rootB.id)
      .run();

    // Duplicate name_key under same parent or at root is rejected
    await expect(
      env.DB.prepare(
        "INSERT INTO categories(name,slug,name_key,parent_id) VALUES('Tools 2','tools-dup','tools',NULL)",
      ).run(),
    ).rejects.toThrow('UNIQUE constraint failed');
    await expect(
      env.DB.prepare(
        "INSERT INTO categories(name,slug,name_key,parent_id) VALUES('Tools 2','frontend-tools-dup','tools',?)",
      )
        .bind(rootA.id)
        .run(),
    ).rejects.toThrow('UNIQUE constraint failed');

    // System category triggers block direct DELETE and moving under a parent
    const common = await env.DB.prepare(
      "SELECT id FROM categories WHERE system_key = 'common'",
    ).first<{ id: number }>();
    expect(common).not.toBeNull();
    await expect(
      env.DB.prepare('DELETE FROM categories WHERE id = ?').bind(common!.id).run(),
    ).rejects.toThrow('system_category_delete_protected');
    await expect(
      env.DB.prepare('UPDATE categories SET parent_id = ? WHERE id = ?')
        .bind(rootA.id, common!.id)
        .run(),
    ).rejects.toThrow('system_category_parent_protected');
    await expect(
      env.DB.prepare(
        "INSERT INTO categories(name,slug,name_key,parent_id) VALUES('UnderCommon','under-common','under-common',?)",
      )
        .bind(common!.id)
        .run(),
    ).rejects.toThrow('common_category_no_children');
    await expect(
      env.DB.prepare('UPDATE categories SET parent_id = ? WHERE id = ?')
        .bind(common!.id, rootA.id)
        .run(),
    ).rejects.toThrow('common_category_no_children');
  });

  it('uses bookmarks_url_normalized_idx for import URL lookups and bookmarks_pinned_order_idx for pinned ordering', async () => {
    const plan = await env.DB.prepare(
      `EXPLAIN QUERY PLAN SELECT id FROM bookmarks WHERE url_normalized IN ('https://a.example.com')`,
    ).all<{ detail: string }>();
    expect(plan.results.some((row) => row.detail.includes('bookmarks_url_normalized_idx'))).toBe(
      true,
    );

    const pinnedPlan = await env.DB.prepare(
      `EXPLAIN QUERY PLAN SELECT id FROM bookmarks WHERE pinned = 1 ORDER BY pinned_order ASC, id ASC`,
    ).all<{ detail: string }>();
    expect(
      pinnedPlan.results.some((row) => row.detail.includes('bookmarks_pinned_order_idx')),
    ).toBe(true);
  });

  it('enforces max two-level category depth via database triggers independently of API validation', async () => {
    const root = await createCategory({ name: 'Root', visibility: 'public' });
    const child = await createCategory({ name: 'Child', parentId: root.id, visibility: 'public' });
    const other = await createCategory({ name: 'Other', visibility: 'public' });

    await expect(
      env.DB.prepare("INSERT INTO categories(name,slug,parent_id) VALUES('Bad','bad',?)")
        .bind(child.id)
        .run(),
    ).rejects.toThrow('category_depth_limit');
    await expect(
      env.DB.prepare('UPDATE categories SET parent_id=? WHERE id=?').bind(other.id, root.id).run(),
    ).rejects.toThrow('category_depth_limit');
    await expect(
      env.DB.batch([
        env.DB.prepare("UPDATE categories SET name='Changed' WHERE id=?").bind(other.id),
        env.DB.prepare('UPDATE categories SET parent_id=? WHERE id=?').bind(child.id, other.id),
      ]),
    ).rejects.toThrow('category_depth_limit');
    expect(
      await env.DB.prepare('SELECT name FROM categories WHERE id=?').bind(other.id).first('name'),
    ).toBe('Other');
  });

  it('enforces scoped normalized URL uniqueness per category and in uncategorized', async () => {
    const catA = await createCategory({ name: 'Cat A', visibility: 'public' });
    const catB = await createCategory({ name: 'Cat B', visibility: 'public' });

    await env.DB.prepare(
      "INSERT INTO bookmarks(category_id,title,url,url_normalized,visibility) VALUES (?, 'One', 'https://dup.example.com', 'https://dup.example.com', 'public')",
    )
      .bind(catA.id)
      .run();
    // Same URL in another category is allowed
    await env.DB.prepare(
      "INSERT INTO bookmarks(category_id,title,url,url_normalized,visibility) VALUES (?, 'Two', 'https://dup.example.com', 'https://dup.example.com', 'public')",
    )
      .bind(catB.id)
      .run();
    // Same URL in same category is rejected
    await expect(
      env.DB.prepare(
        "INSERT INTO bookmarks(category_id,title,url,url_normalized,visibility) VALUES (?, 'Dup', 'https://dup.example.com', 'https://dup.example.com', 'public')",
      )
        .bind(catA.id)
        .run(),
    ).rejects.toThrow('UNIQUE constraint failed');

    // Uncategorized uniqueness
    await env.DB.prepare(
      "INSERT INTO bookmarks(category_id,title,url,url_normalized,visibility) VALUES (NULL, 'Loose', 'https://dup.example.com', 'https://dup.example.com', 'public')",
    ).run();
    await expect(
      env.DB.prepare(
        "INSERT INTO bookmarks(category_id,title,url,url_normalized,visibility) VALUES (NULL, 'Loose Dup', 'https://dup.example.com', 'https://dup.example.com', 'public')",
      ).run(),
    ).rejects.toThrow('UNIQUE constraint failed');
  });
});

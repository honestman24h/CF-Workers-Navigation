import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { buildExtension } from '../../../scripts/build-extension.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')) as {
  version: string;
};

describe('extension build artifacts and MV3 manifest contract', () => {
  it('builds Chromium and Firefox unpacked directories and zip archives with minimal MV3 manifests', async () => {
    const outDir = mkdtempSync(path.join(tmpdir(), 'hmn-ext-build-'));
    try {
      const result = await buildExtension({ outDir });

      for (const target of ['chromium', 'firefox'] as const) {
        const dir = path.join(outDir, target);
        for (const rel of [
          'manifest.json',
          'popup.html',
          'popup.css',
          'popup.js',
          'icons/icon-16.png',
          'icons/icon-32.png',
          'icons/icon-48.png',
          'icons/icon-128.png',
        ]) {
          expect(existsSync(path.join(dir, rel)), `Missing ${target}/${rel}`).toBe(true);
        }

        // 128px 图标须为有效 PNG 且含实际品牌字标笔画（非纯白空白块）
        const icon128 = readFileSync(path.join(dir, 'icons/icon-128.png'));
        expect(icon128.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
        expect(icon128.length).toBeGreaterThan(800);

        const zipPath = result.zips[target];
        expect(existsSync(zipPath), `Missing zip ${zipPath}`).toBe(true);
        const zipBuf = readFileSync(zipPath);
        // Valid ZIP local file header signature PK\x03\x04 and contains manifest.json + popup.js
        expect(zipBuf.subarray(0, 4).toString('binary')).toBe('PK\u0003\u0004');
        expect(zipBuf.includes(Buffer.from('manifest.json'))).toBe(true);
        expect(zipBuf.includes(Buffer.from('popup.js'))).toBe(true);
        expect(zipBuf.includes(Buffer.from('icons/icon-128.png'))).toBe(true);
      }

      const chromiumManifest = JSON.parse(
        readFileSync(path.join(outDir, 'chromium/manifest.json'), 'utf8'),
      ) as Record<string, unknown>;
      expect(chromiumManifest).toMatchObject({
        manifest_version: 3,
        name: 'HonestMan Nav快速添加',
        version: pkg.version,
        permissions: ['activeTab', 'storage', 'scripting'],
        action: {
          default_title: 'HonestMan Nav快速添加',
          default_popup: 'popup.html',
        },
        commands: {
          _execute_action: {
            suggested_key: { default: 'Alt+Shift+D' },
          },
        },
      });
      expect(chromiumManifest).not.toHaveProperty('host_permissions');
      expect(chromiumManifest).not.toHaveProperty('optional_host_permissions');
      expect(chromiumManifest).not.toHaveProperty('background');
      expect(chromiumManifest).not.toHaveProperty('browser_specific_settings');

      const firefoxManifest = JSON.parse(
        readFileSync(path.join(outDir, 'firefox/manifest.json'), 'utf8'),
      ) as Record<string, unknown>;
      expect(firefoxManifest).toMatchObject({
        manifest_version: 3,
        name: 'HonestMan Nav快速添加',
        version: pkg.version,
        permissions: ['activeTab', 'storage', 'scripting'],
        action: {
          default_title: 'HonestMan Nav快速添加',
          default_popup: 'popup.html',
        },
        commands: {
          _execute_action: {
            suggested_key: { default: 'Alt+Shift+D' },
          },
        },
        browser_specific_settings: {
          gecko: {
            id: 'cf-workers-nav@extension.local',
            strict_min_version: '140.0',
            data_collection_permissions: {
              required: ['none'],
            },
          },
        },
      });
      expect(firefoxManifest).not.toHaveProperty('host_permissions');
      expect(firefoxManifest).not.toHaveProperty('optional_host_permissions');
      expect(firefoxManifest).not.toHaveProperty('background');
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  });
});

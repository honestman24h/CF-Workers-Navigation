import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';

import { build as viteBuild } from 'vite';

const projectRoot = fileURLToPath(new URL('../', import.meta.url));
const extensionRoot = path.join(projectRoot, 'src/extension');
const sharedRoot = path.join(projectRoot, 'src/shared');

const ICON_SIZES = [16, 32, 48, 128];
const EXTENSION_NAME = 'HonestMan Nav快速添加';
const EXTENSION_DESCRIPTION = '一键将当前网页快速添加到自部署导航站的「未分类」。';
const DEFAULT_FIREFOX_GECKO_ID = 'cf-workers-nav@honestman.net';
const FIREFOX_MIN_VERSION = '140.0';
const FIREFOX_ANDROID_MIN_VERSION = '142.0';
const VALID_GECKO_ID_PATTERN =
  /^(\{[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\}|[a-z0-9-._]+@[a-z0-9-._]+)$/i;

function resolveFirefoxGeckoId(explicitId) {
  const candidate = (explicitId ?? process.env.FIREFOX_GECKO_ID ?? '').trim();
  const id = candidate || DEFAULT_FIREFOX_GECKO_ID;
  if (!VALID_GECKO_ID_PATTERN.test(id)) {
    throw new Error(
      `Invalid FIREFOX_GECKO_ID "${id}": must be an email-style ID (e.g. nav@example.com) or a braced UUID (e.g. {xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx})`,
    );
  }
  return id;
}

function createCrc32Table() {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let crc = i;
    for (let j = 0; j < 8; j += 1) {
      crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
    }
    table[i] = crc >>> 0;
  }
  return table;
}

const CRC32_TABLE = createCrc32Table();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc = CRC32_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** 将文件映射表打包为标准 ZIP Buffer（零外部系统命令依赖，跨平台可复现）。 */
function createZipBuffer(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const { name, data } of entries) {
    const nameBytes = Buffer.from(name, 'utf8');
    const compressed = deflateRawSync(data);
    const checksum = crc32(data);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6);
    localHeader.writeUInt16LE(8, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0x5421, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(data.length, 22);
    localHeader.writeUInt16LE(nameBytes.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBytes, compressed);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0x5421, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(data.length, 24);
    centralHeader.writeUInt16LE(nameBytes.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBytes);
    offset += localHeader.length + nameBytes.length + compressed.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

function createManifest(target, version, firefoxGeckoId) {
  const icons = Object.fromEntries(
    ICON_SIZES.map((size) => [String(size), `icons/icon-${size}.png`]),
  );
  const base = {
    manifest_version: 3,
    name: EXTENSION_NAME,
    version,
    description: EXTENSION_DESCRIPTION,
    icons,
    action: {
      default_title: EXTENSION_NAME,
      default_popup: 'popup.html',
      default_icon: icons,
    },
    permissions: ['activeTab', 'storage', 'scripting'],
    commands: {
      _execute_action: {
        suggested_key: {
          default: 'Alt+Shift+D',
        },
        description: '打开 HonestMan Nav快速添加 弹窗',
      },
    },
  };

  if (target === 'firefox') {
    return {
      ...base,
      browser_specific_settings: {
        gecko: {
          id: firefoxGeckoId,
          strict_min_version: FIREFOX_MIN_VERSION,
          data_collection_permissions: {
            required: ['none'],
          },
        },
        gecko_android: {
          strict_min_version: FIREFOX_ANDROID_MIN_VERSION,
        },
      },
    };
  }

  return base;
}

async function compilePopupScript() {
  const result = await viteBuild({
    configFile: false,
    logLevel: 'silent',
    resolve: {
      alias: {
        '@shared': sharedRoot,
      },
    },
    build: {
      write: false,
      minify: true,
      target: 'es2023',
      lib: {
        entry: path.join(extensionRoot, 'main.ts'),
        formats: ['iife'],
        name: '__hmnQuickAdd',
      },
    },
  });

  const outputs = Array.isArray(result) ? result : [result];
  for (const output of outputs) {
    if ('output' in output) {
      const chunk = output.output.find((item) => item.type === 'chunk');
      if (chunk && chunk.type === 'chunk') {
        return chunk.code;
      }
    }
  }
  throw new Error('Failed to compile extension popup script');
}

export async function buildExtension(options = {}) {
  const outDir = options.outDir ?? path.join(projectRoot, 'dist/extension');
  const firefoxGeckoId = resolveFirefoxGeckoId(options.firefoxGeckoId);
  const pkg = JSON.parse(readFileSync(path.join(projectRoot, 'package.json'), 'utf8'));
  const version = pkg.version;
  const popupJs = await compilePopupScript();
  const popupHtml = readFileSync(path.join(extensionRoot, 'popup.html'));
  const popupCss = readFileSync(path.join(extensionRoot, 'popup.css'));

  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });

  const zips = {};
  for (const target of ['chromium', 'firefox']) {
    const targetDir = path.join(outDir, target);
    const iconsDir = path.join(targetDir, 'icons');
    mkdirSync(iconsDir, { recursive: true });

    const manifestJson = Buffer.from(
      `${JSON.stringify(createManifest(target, version, firefoxGeckoId), null, 2)}\n`,
      'utf8',
    );
    const popupJsBuf = Buffer.from(popupJs, 'utf8');

    writeFileSync(path.join(targetDir, 'manifest.json'), manifestJson);
    writeFileSync(path.join(targetDir, 'popup.html'), popupHtml);
    writeFileSync(path.join(targetDir, 'popup.css'), popupCss);
    writeFileSync(path.join(targetDir, 'popup.js'), popupJsBuf);

    const zipEntries = [
      { name: 'manifest.json', data: manifestJson },
      { name: 'popup.html', data: popupHtml },
      { name: 'popup.css', data: popupCss },
      { name: 'popup.js', data: popupJsBuf },
    ];

    for (const size of ICON_SIZES) {
      const iconName = `icon-${size}.png`;
      const srcPath = path.join(extensionRoot, 'icons', iconName);
      const destPath = path.join(iconsDir, iconName);
      copyFileSync(srcPath, destPath);
      zipEntries.push({
        name: `icons/${iconName}`,
        data: readFileSync(srcPath),
      });
    }

    const zipPath = path.join(outDir, `honestman-nav-quick-add-${target}.zip`);
    writeFileSync(zipPath, createZipBuffer(zipEntries));
    zips[target] = zipPath;
  }

  return { outDir, version, firefoxGeckoId, zips };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = await buildExtension();
  console.log(
    `Built extension v${result.version}:\n` +
      `  Chromium: ${path.join(result.outDir, 'chromium')} (${result.zips.chromium})\n` +
      `  Firefox:  ${path.join(result.outDir, 'firefox')} (${result.zips.firefox})\n` +
      `  Gecko ID: ${result.firefoxGeckoId}`,
  );
}

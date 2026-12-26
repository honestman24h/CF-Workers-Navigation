import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const projectRoot = fileURLToPath(new URL('../../../', import.meta.url));
const scriptPath = path.join(projectRoot, 'scripts/d1-migrate-remote.mjs');

function withFakeCfBinary<T>(run: (ctx: { logPath: string; pathEnv: string }) => T): T {
  const directory = mkdtempSync(path.join(tmpdir(), 'nav-fake-cf-'));
  try {
    const logPath = path.join(directory, 'cf-args.json');
    const runnerPath = path.join(directory, 'cf-runner.mjs');
    writeFileSync(
      runnerPath,
      `import { writeFileSync } from 'node:fs';
writeFileSync(${JSON.stringify(logPath)}, JSON.stringify(process.argv.slice(2)));
process.exit(Number(process.env.FAKE_CF_EXIT_CODE ?? 0));
`,
    );
    if (process.platform === 'win32') {
      writeFileSync(
        path.join(directory, 'cf.cmd'),
        `@echo off\r\n"${process.execPath}" "${runnerPath}" %*\r\n`,
      );
    } else {
      const cfPath = path.join(directory, 'cf');
      writeFileSync(cfPath, `#!/bin/sh\nexec "${process.execPath}" "${runnerPath}" "$@"\n`);
      chmodSync(cfPath, 0o755);
    }
    return run({
      logPath,
      pathEnv: `${directory}${path.delimiter}${process.env.PATH ?? ''}`,
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

describe('scripts/d1-migrate-remote.mjs 远端 D1 迁移 CLI 守卫', () => {
  it('拒绝缺失、格式非法、非 v4 UUID 及所有占位 ID（含无连字符形式）且绝不调用 cf', () => {
    withFakeCfBinary(({ logPath, pathEnv }) => {
      for (const invalidId of [
        '',
        '   ',
        'DB',
        'nav-db',
        'abcdef12-1234-1234-1234-123456789abc',
        '00000000-0000-0000-0000-000000000000',
        '00000000-0000-4000-8000-000000000000',
        '00000000000000000000000000000000',
        '00000000000040008000000000000000',
      ]) {
        const result = spawnSync(process.execPath, [scriptPath], {
          env: { ...process.env, PATH: pathEnv, D1_DATABASE_ID: invalidId },
          encoding: 'utf8',
        });
        expect(result.status, `应拒绝非法 ID ${JSON.stringify(invalidId)}`).not.toBe(0);
        expect(result.stderr).toMatch(/D1_DATABASE_ID/);
        expect(existsSync(logPath)).toBe(false);
      }
    });
  });

  it('拒绝未知标志与多余位置参数，避免静默忽略参数误迁生产库', () => {
    withFakeCfBinary(({ logPath, pathEnv }) => {
      const validUuid = '11111111-1111-4111-8111-111111111111';
      for (const args of [
        [validUuid, '--unknown'],
        [validUuid, '--yes'],
        [validUuid, 'extra-arg'],
      ]) {
        const result = spawnSync(process.execPath, [scriptPath, ...args], {
          env: { ...process.env, PATH: pathEnv },
          encoding: 'utf8',
        });
        expect(result.status, `应拒绝非法参数组合 ${JSON.stringify(args)}`).not.toBe(0);
        expect(existsSync(logPath)).toBe(false);
      }
    });
  });

  it('支持 CLI 优先（含可选 -- 分隔符）、透传 --dry-run、小写归一化并透传 cf 退出码', () => {
    withFakeCfBinary(({ logPath, pathEnv }) => {
      const cliUuid = 'ABCDEF12-1234-4234-8234-123456789ABC';
      const envUuid = '11111111-1111-4111-8111-111111111111';
      const cliRun = spawnSync(process.execPath, [scriptPath, '--', cliUuid, '--dry-run'], {
        env: { ...process.env, PATH: pathEnv, D1_DATABASE_ID: envUuid },
        encoding: 'utf8',
      });
      expect(cliRun.status, cliRun.stderr).toBe(0);
      expect(JSON.parse(readFileSync(logPath, 'utf8'))).toEqual([
        'd1',
        'migrations',
        'apply',
        cliUuid.toLowerCase(),
        '--dry-run',
      ]);

      const hexId = 'ABCDEF1234567890ABCDEF1234567890';
      const envRun = spawnSync(process.execPath, [scriptPath], {
        env: {
          ...process.env,
          PATH: pathEnv,
          D1_DATABASE_ID: `  ${hexId}  `,
          FAKE_CF_EXIT_CODE: '42',
        },
        encoding: 'utf8',
      });
      expect(envRun.status).toBe(42);
      expect(JSON.parse(readFileSync(logPath, 'utf8'))).toEqual([
        'd1',
        'migrations',
        'apply',
        hexId.toLowerCase(),
      ]);
    });
  });
});

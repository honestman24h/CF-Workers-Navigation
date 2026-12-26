#!/usr/bin/env node
/**
 * 对远端 D1 数据库执行迁移：优先读取命令行参数，其次读取环境变量 D1_DATABASE_ID，
 * 仅允许可选 --dry-run 标志，拒绝缺失、格式非法、占位 ID 或未知参数。
 */
import { spawnSync } from 'node:child_process';

import { isValidRemoteD1DatabaseId, normalizeD1DatabaseId } from './d1-config.mjs';

const rawArgs = process.argv.slice(2);
const cliArgs = rawArgs[0] === '--' ? rawArgs.slice(1) : rawArgs;

let cliDatabaseId;
let dryRun = false;

for (const arg of cliArgs) {
  if (arg === '--dry-run') {
    dryRun = true;
    continue;
  }
  if (arg.startsWith('-')) {
    process.stderr.write(
      `不支持的参数：${arg}。用法：pnpm db:migrate:remote [<UUID>] [--dry-run]\n`,
    );
    process.exit(1);
  }
  if (cliDatabaseId !== undefined) {
    process.stderr.write(
      `发现多余的位置参数：${arg}。用法：pnpm db:migrate:remote [<UUID>] [--dry-run]\n`,
    );
    process.exit(1);
  }
  cliDatabaseId = arg;
}

const databaseId = normalizeD1DatabaseId(cliDatabaseId ?? process.env.D1_DATABASE_ID);

if (!isValidRemoteD1DatabaseId(databaseId)) {
  process.stderr.write(
    '请提供目标远端 D1 数据库 UUID：设置环境变量 D1_DATABASE_ID=<UUID>，或执行 pnpm db:migrate:remote <UUID>。\n',
  );
  process.exit(1);
}

const cfArgs = ['d1', 'migrations', 'apply', databaseId, ...(dryRun ? ['--dry-run'] : [])];
const result =
  process.platform === 'win32'
    ? spawnSync('cmd.exe', ['/d', '/s', '/c', 'cf', ...cfArgs], { stdio: 'inherit' })
    : spawnSync('cf', cfArgs, { stdio: 'inherit' });

if (result.error) {
  process.stderr.write(`${result.error.message}\n`);
  process.exit(1);
}

process.exit(result.status ?? 1);

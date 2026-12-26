import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  deploymentSha,
  recoveryBookmark,
  resolveDatabase,
  shouldCreateDatabase,
  smokeTest,
} from './deployment.mjs';

const commit = 'a'.repeat(40);
const databaseId = 'abcdef12-1234-4234-8234-123456789abc';

function trustedRun() {
  return {
    eventName: 'workflow_run',
    repository: 'owner/nav',
    sha: 'b'.repeat(40),
    event: {
      workflow_run: {
        conclusion: 'success',
        event: 'push',
        head_branch: 'main',
        head_repository: { full_name: 'owner/nav' },
        head_sha: commit,
      },
    },
  };
}

test('automatic deployment selects the successful CI commit instead of the workflow SHA', () => {
  assert.equal(deploymentSha(trustedRun()), commit);
});

test('automatic deployment rejects forks, pull requests, failed CI and other branches', () => {
  for (const overrides of [
    { head_repository: { full_name: 'fork/nav' } },
    { event: 'pull_request' },
    { conclusion: 'failure' },
    { head_branch: 'feature' },
    { head_sha: 'main' },
  ]) {
    const context = trustedRun();
    Object.assign(context.event.workflow_run, overrides);
    assert.throws(() => deploymentSha(context));
  }
  const missingRepository = trustedRun();
  delete missingRepository.repository;
  delete missingRepository.event.workflow_run.head_repository;
  assert.throws(() => deploymentSha(missingRepository));
});

test('manual deployment requires main and pins the dispatch SHA', () => {
  const context = {
    eventName: 'workflow_dispatch',
    event: {},
    ref: 'refs/heads/main',
    sha: commit,
  };
  assert.equal(deploymentSha(context), commit);
  assert.throws(() => deploymentSha({ ...context, ref: 'refs/heads/feature' }));
  assert.throws(() => deploymentSha({ ...context, sha: 'main' }));
});

test('D1 auto-creation only triggers when D1_DATABASE_ID is unset and NAME does not exist', () => {
  const existing = [{ name: 'nav-db', uuid: databaseId }];
  assert.equal(shouldCreateDatabase([], 'nav-db'), true);
  assert.equal(shouldCreateDatabase([{ name: 'other', uuid: databaseId }], 'nav-db'), true);
  assert.equal(shouldCreateDatabase(existing, 'nav-db'), false);
  assert.equal(shouldCreateDatabase([], 'nav-db', databaseId), false);
  assert.throws(() => shouldCreateDatabase([], ''));
  assert.throws(() => shouldCreateDatabase([], 'bad name'));
});

test('D1 resolution requires a unique existing target with matching name and optional ID', () => {
  const databases = [{ name: 'nav', uuid: databaseId }];
  assert.deepEqual(resolveDatabase(databases, 'nav'), { name: 'nav', id: databaseId });
  assert.deepEqual(resolveDatabase(databases, 'nav', databaseId), { name: 'nav', id: databaseId });
  assert.throws(() => resolveDatabase(databases, 'typo'));
  assert.throws(() => resolveDatabase(databases, 'nav', 'mismatched-id'));
  assert.throws(() => resolveDatabase([...databases, ...databases], 'nav'));
  assert.throws(() => resolveDatabase([{ name: 'nav', uuid: 'invalid' }], 'nav'));
  assert.throws(() =>
    resolveDatabase([{ name: 'nav', uuid: '00000000-0000-0000-0000-000000000000' }], 'nav'),
  );
  assert.throws(() =>
    resolveDatabase([{ name: 'nav', uuid: '00000000-0000-4000-8000-000000000000' }], 'nav'),
  );
  assert.throws(() =>
    resolveDatabase([{ name: 'nav', uuid: '00000000000040008000000000000000' }], 'nav'),
  );
});

test('recovery requires an actual bookmark before migrations proceed', () => {
  assert.equal(
    recoveryBookmark({ bookmark: '00000085-0000024c-00004c6d-abcdef' }),
    '00000085-0000024c-00004c6d-abcdef',
  );
  assert.equal(
    recoveryBookmark({ result: { bookmark: '00000085-0000024c-00004c6d-abcdef' } }),
    '00000085-0000024c-00004c6d-abcdef',
  );
  for (const info of [null, {}, { bookmark: '' }, { bookmark: 123 }, { bookmark: 'bad\noutput' }]) {
    assert.throws(() => recoveryBookmark(info));
  }
});

test('recovery CLI records target database metadata and bookmark into step summary', () => {
  const directory = mkdtempSync(join(tmpdir(), 'nav-recovery-'));
  try {
    const inputPath = join(directory, 'recovery.json');
    const summaryPath = join(directory, 'summary.md');
    writeFileSync(inputPath, JSON.stringify({ bookmark: '00000085-0000024c-00004c6d-abcdef' }));
    const result = spawnSync(
      process.execPath,
      ['.github/scripts/deployment.mjs', 'recovery', inputPath],
      {
        env: {
          ...process.env,
          DB_NAME: 'nav-db',
          DB_ID: databaseId,
          DEPLOYMENT_SHA: commit,
          GITHUB_STEP_SUMMARY: summaryPath,
        },
        encoding: 'utf8',
      },
    );
    assert.equal(result.status, 0, result.stderr);
    const summary = readFileSync(summaryPath, 'utf8');
    assert.match(summary, /`nav-db`/);
    assert.match(summary, new RegExp(`\`${databaseId}\``));
    assert.match(summary, /`00000085-0000024c-00004c6d-abcdef`/);
  } finally {
    rmSync(directory, { recursive: true });
  }
});

test('recovery CLI rejects missing metadata or placeholder database IDs', () => {
  const directory = mkdtempSync(join(tmpdir(), 'nav-recovery-invalid-'));
  try {
    const inputPath = join(directory, 'recovery.json');
    writeFileSync(inputPath, JSON.stringify({ bookmark: '00000085-0000024c-00004c6d-abcdef' }));
    for (const envOverrides of [
      { DB_NAME: '', NAME: '', DB_ID: databaseId },
      { DB_NAME: 'nav-db', DB_ID: '', D1_DATABASE_ID: '' },
      { DB_NAME: 'nav-db', DB_ID: '00000000-0000-0000-0000-000000000000' },
      { DB_NAME: 'nav-db', DB_ID: '00000000-0000-4000-8000-000000000000' },
      { DB_NAME: 'nav-db', DB_ID: '00000000000040008000000000000000' },
    ]) {
      const result = spawnSync(
        process.execPath,
        ['.github/scripts/deployment.mjs', 'recovery', inputPath],
        {
          env: {
            ...process.env,
            DEPLOYMENT_SHA: commit,
            ...envOverrides,
          },
          encoding: 'utf8',
        },
      );
      assert.notEqual(
        result.status,
        0,
        `expected recovery CLI to reject ${JSON.stringify(envOverrides)}`,
      );
    }
  } finally {
    rmSync(directory, { recursive: true });
  }
});

test('migrations CLI accepts valid cf JSON arrays and rejects malformed inventory output', () => {
  const directory = mkdtempSync(join(tmpdir(), 'nav-migrations-'));
  try {
    for (const validPayload of ['[]\n', JSON.stringify([{ Name: '0003_api_tokens.sql' }])]) {
      const inputPath = join(directory, 'valid.json');
      const summaryPath = join(directory, 'summary.md');
      writeFileSync(inputPath, validPayload);
      const result = spawnSync(
        process.execPath,
        ['.github/scripts/deployment.mjs', 'migrations', inputPath],
        {
          env: { ...process.env, GITHUB_STEP_SUMMARY: summaryPath },
          encoding: 'utf8',
        },
      );
      assert.equal(result.status, 0, result.stderr);
      const summary = readFileSync(summaryPath, 'utf8');
      assert.match(summary, /## Pending D1 migrations/);
      assert.match(summary, /```json/);
    }

    for (const invalidPayload of ['', 'not json', '{}', JSON.stringify([{ bad: 1 }])]) {
      const inputPath = join(directory, 'invalid.json');
      writeFileSync(inputPath, invalidPayload);
      const result = spawnSync(
        process.execPath,
        ['.github/scripts/deployment.mjs', 'migrations', inputPath],
        {
          env: { ...process.env },
          encoding: 'utf8',
        },
      );
      assert.notEqual(
        result.status,
        0,
        `expected migrations CLI to reject ${JSON.stringify(invalidPayload)}`,
      );
    }
  } finally {
    rmSync(directory, { recursive: true });
  }
});

test('smoke checks health and performs an unauthenticated public D1 read, including empty databases', async () => {
  const paths = [];
  await smokeTest('https://nav.example', async (url, options) => {
    paths.push(`${url.pathname}${url.search}`);
    assert.equal(options.credentials, 'omit');
    assert.equal(options.redirect, 'error');
    return Response.json(
      url.pathname === '/health' ? { ok: true } : { authed: false, categories: [], bookmarks: [] },
    );
  });
  assert.deepEqual(paths, ['/health', '/api/v1/snapshot']);
});

test('smoke fails on an HTML fallback, D1 error or private data response', async () => {
  for (const failure of [
    () => new Response('<html>Login</html>', { headers: { 'Content-Type': 'text/html' } }),
    () => Response.json({ error: 'D1 unavailable' }, { status: 500 }),
    () =>
      Response.json({
        authed: false,
        categories: [],
        bookmarks: [{ effectiveVisibility: 'private' }],
      }),
    () => Response.json({ authed: true, categories: [], bookmarks: [] }),
    () => Response.json({ categories: [] }),
  ]) {
    await assert.rejects(
      smokeTest('https://nav.example', async (url) =>
        url.pathname === '/health' ? Response.json({ ok: true }) : failure(),
      ),
    );
  }
  await assert.rejects(smokeTest('https://nav.example', async () => Response.json({ ok: false })));
});

test('smoke rejects ambiguous URLs before sending a request', async () => {
  for (const siteUrl of [
    'https://user:password@nav.example',
    'https://nav.example/path',
    'https://nav.example?key=value',
    'file:///tmp/site',
  ]) {
    await assert.rejects(smokeTest(siteUrl, () => assert.fail('Unexpected request')));
  }
});

test('unconfigured smoke CLI reports pending manual verification without claiming success', () => {
  const directory = mkdtempSync(join(tmpdir(), 'nav-deployment-'));
  try {
    const summaryPath = join(directory, 'summary.md');
    const result = spawnSync(process.execPath, ['.github/scripts/deployment.mjs', 'smoke'], {
      env: { ...process.env, SITE_URL: '', GITHUB_STEP_SUMMARY: summaryPath },
      encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr);
    const summary = readFileSync(summaryPath, 'utf8');
    assert.match(summary, /Pending manual verification/);
    assert.doesNotMatch(summary, /Passed/);
  } finally {
    rmSync(directory, { recursive: true });
  }
});

test('deploy workflow declares nav-db fallback and valid cf CLI commands', () => {
  const deployWorkflow = readFileSync('.github/workflows/deploy.yml', 'utf8');

  const workflowDbMatch = deployWorkflow.match(
    /NAME:\s*\$\{\{\s*vars\.NAME\s*\|\|\s*'([^']+)'\s*\}\}/,
  );
  assert.ok(workflowDbMatch, 'deploy.yml must declare fallback NAME');
  assert.equal(workflowDbMatch[1], 'nav-db', 'deploy.yml fallback NAME must match nav-db');

  assert.doesNotMatch(
    deployWorkflow,
    /\bwrangler\b/i,
    'deploy.yml must use cf CLI instead of Wrangler',
  );
  assert.match(
    deployWorkflow,
    /cf d1 create --name "\$NAME"/,
    'deploy.yml must create D1 databases with cf d1 create --name',
  );
  assert.match(
    deployWorkflow,
    /cf d1 time-travel get-bookmark "\$DB_ID"/,
    'deploy.yml must record a Time Travel bookmark via cf d1 time-travel get-bookmark',
  );
  assert.match(
    deployWorkflow,
    /cf d1 migrations list "\$DB_ID"/,
    'deploy.yml must inspect pending migrations by database UUID',
  );
  assert.match(
    deployWorkflow,
    /cf d1 migrations apply "\$DB_ID"(?!\s+(?:--remote|--yes|-y|--force))/,
    'deploy.yml must apply remote D1 migrations by database UUID without Wrangler-only flags',
  );
  assert.match(
    deployWorkflow,
    /cf deploy --prebuilt --no-provision --secrets-file /,
    'deploy.yml must deploy prebuilt Build Output with --no-provision and --secrets-file',
  );
});

test('package scripts and CI workflow stay aligned with cf and local D1 UUID', () => {
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
  const ciWorkflow = readFileSync('.github/workflows/ci.yml', 'utf8');
  const localId = '00000000-0000-4000-8000-000000000000';

  assert.equal(pkg.devDependencies?.wrangler, undefined, 'wrangler must be removed');
  assert.ok(pkg.devDependencies?.cf, 'cf must be pinned in devDependencies');
  assert.ok(
    pkg.devDependencies?.['@cloudflare/vite-plugin'],
    '@cloudflare/vite-plugin v2 must be declared in devDependencies',
  );
  assert.doesNotMatch(ciWorkflow, /\bwrangler\b/i, 'ci.yml must not reference Wrangler');

  assert.equal(
    pkg.scripts?.['db:migrate:local'],
    `cf d1 migrations apply ${localId} --local`,
    'db:migrate:local must target the local D1 placeholder UUID v4',
  );
  assert.equal(
    pkg.scripts?.deploy,
    'cf build && cf deploy --prebuilt --no-provision',
    'deploy script must build once and deploy prebuilt Build Output with --no-provision',
  );
  assert.equal(
    pkg.scripts?.['deploy:dry-run'],
    'cf build && cf deploy --prebuilt --dry-run',
    'deploy:dry-run script must validate prebuilt Build Output',
  );
});

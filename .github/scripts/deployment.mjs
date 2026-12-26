import { appendFileSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { isValidRemoteD1DatabaseId } from '../../scripts/d1-config.mjs';

const WORKER_NAME = 'nav';
const shaPattern = /^[a-f\d]{40}$/i;
const databaseNamePattern = /^[a-z\d][a-z\d_-]{0,62}$/i;

export function deploymentSha({ eventName, event, ref, sha, repository }) {
  let target;
  if (eventName === 'workflow_dispatch' && ref === 'refs/heads/main') {
    target = sha;
  } else if (eventName === 'workflow_run') {
    const run = event.workflow_run;
    if (
      run?.conclusion === 'success' &&
      run.event === 'push' &&
      run.head_branch === 'main' &&
      typeof repository === 'string' &&
      repository.length > 0 &&
      run.head_repository?.full_name === repository
    ) {
      target = run.head_sha;
    }
  }
  if (!shaPattern.test(target ?? '')) {
    throw new Error(
      'Deployment requires a successful main push from this repository or a main dispatch.',
    );
  }
  return target;
}

export function shouldCreateDatabase(databases, name, id = '') {
  if (!Array.isArray(databases) || typeof name !== 'string' || !databaseNamePattern.test(name)) {
    throw new Error('Expected a D1 database list and valid NAME.');
  }
  if (id) return false;
  return !databases.some((database) => (database.name ?? database.database_name) === name);
}

export function resolveDatabase(databases, name, id = '') {
  if (!Array.isArray(databases) || typeof name !== 'string' || !name) {
    throw new Error('Expected a D1 database list and non-empty NAME.');
  }
  const matches = databases.filter((database) => {
    const databaseName = database.name ?? database.database_name;
    const databaseId = database.uuid ?? database.id ?? database.database_id;
    return databaseName === name && (!id || databaseId === id);
  });
  const databaseId = matches[0]?.uuid ?? matches[0]?.id ?? matches[0]?.database_id;
  if (matches.length !== 1 || !isValidRemoteD1DatabaseId(databaseId)) {
    throw new Error(
      'D1 target not found or ambiguous. Create it explicitly and verify NAME and D1_DATABASE_ID.',
    );
  }
  return { name, id: databaseId };
}

export function recoveryBookmark(info) {
  const bookmark = info?.bookmark ?? info?.result?.bookmark;
  if (typeof bookmark !== 'string' || !/^[a-z\d-]+$/i.test(bookmark)) {
    throw new Error('D1 did not return a valid recovery bookmark; stopping before migrations.');
  }
  return bookmark;
}

export async function smokeTest(siteUrl, fetcher = fetch) {
  const base = new URL(siteUrl);
  if (
    !['https:', 'http:'].includes(base.protocol) ||
    base.username ||
    base.password ||
    base.search ||
    base.hash ||
    base.pathname !== '/'
  ) {
    throw new Error(
      'SITE_URL must be the public site origin without credentials, path, query or fragment.',
    );
  }
  for (const path of ['/health', '/api/v1/snapshot']) {
    const response = await fetcher(new URL(path, base), {
      headers: { Accept: 'application/json', 'Cache-Control': 'no-cache' },
      credentials: 'omit',
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) {
      throw new Error(`Smoke check failed: ${path} did not return successful JSON.`);
    }
    const data = await response.json();
    if (path === '/health') {
      if (data?.ok !== true) throw new Error('Smoke check failed: invalid health response.');
    } else if (
      data?.authed !== false ||
      !Array.isArray(data?.categories) ||
      !Array.isArray(data?.bookmarks) ||
      data.categories.some((item) => item?.effectiveVisibility !== 'public') ||
      data.bookmarks.some((item) => item?.effectiveVisibility !== 'public')
    ) {
      throw new Error('Smoke check failed: invalid public D1 snapshot response.');
    }
  }
}

function summary(text) {
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
  } else {
    process.stdout.write(`${text}\n`);
  }
}

async function main() {
  const [action, inputPath] = process.argv.slice(2);
  if (action === 'target') {
    const commit = deploymentSha({
      eventName: process.env.GITHUB_EVENT_NAME,
      event: JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8')),
      ref: process.env.GITHUB_REF,
      sha: process.env.GITHUB_SHA,
      repository: process.env.GITHUB_REPOSITORY,
    });
    if (!process.env.GITHUB_OUTPUT) throw new Error('GITHUB_OUTPUT is required.');
    appendFileSync(process.env.GITHUB_OUTPUT, `commit_sha=${commit}\n`);
    summary(`## Deployment\n\nCommit: \`${commit}\``);
  } else if (action === 'should-create') {
    const create = shouldCreateDatabase(
      JSON.parse(readFileSync(inputPath, 'utf8')),
      process.env.NAME,
      process.env.D1_DATABASE_ID,
    );
    if (!create) {
      process.exitCode = 1;
    }
  } else if (action === 'database') {
    const database = resolveDatabase(
      JSON.parse(readFileSync(inputPath, 'utf8')),
      process.env.NAME,
      process.env.D1_DATABASE_ID,
    );
    if (!process.env.GITHUB_OUTPUT) throw new Error('GITHUB_OUTPUT is required.');
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      `database_name=${database.name}\ndatabase_id=${database.id}\n`,
    );
  } else if (action === 'recovery') {
    const bookmark = recoveryBookmark(JSON.parse(readFileSync(inputPath, 'utf8')));
    const databaseName = process.env.DB_NAME || process.env.NAME;
    const databaseId = process.env.DB_ID || process.env.D1_DATABASE_ID;
    if (!databaseName || !isValidRemoteD1DatabaseId(databaseId)) {
      throw new Error('DB_NAME and valid DB_ID are required when recording recovery bookmark.');
    }
    summary(
      `\n## D1 recovery point\n\nRecorded at: ${new Date().toISOString()}\n\n` +
        `Worker: \`${WORKER_NAME}\`\n\nDatabase: \`${databaseName}\` ` +
        `(\`${databaseId}\`)\n\nCommit: \`${process.env.DEPLOYMENT_SHA}\`\n\n` +
        `Bookmark before migration tracking or application: \`${bookmark}\`\n\n` +
        'A database restore also rewinds writes made after this point. See docs/deployment.md before restoring.',
    );
  } else if (action === 'migrations') {
    const raw = readFileSync(inputPath, 'utf8');
    if (!raw.trim()) throw new Error('Missing D1 migration inventory.');
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error('D1 migration inventory must be a JSON array from `cf d1 migrations list`.');
    }
    if (
      !Array.isArray(parsed) ||
      parsed.some(
        (entry) =>
          !entry ||
          typeof entry !== 'object' ||
          typeof (entry.Name ?? entry.name) !== 'string' ||
          !(entry.Name ?? entry.name).trim(),
      )
    ) {
      throw new Error('D1 migration inventory must be a JSON array of named migrations.');
    }
    const formatted = JSON.stringify(parsed, null, 2);
    summary(`\n## Pending D1 migrations\n\n\`\`\`json\n${formatted.replaceAll('```', '')}\n\`\`\``);
  } else if (action === 'smoke') {
    if (!process.env.SITE_URL) {
      summary(
        '\n## Public smoke check\n\n**Pending manual verification:** SITE_URL is not configured. Verify /health and /api/v1/snapshot after deployment.',
      );
      process.stdout.write(
        'SITE_URL is not configured; public smoke checks require manual verification.\n',
      );
      return;
    }
    try {
      await smokeTest(process.env.SITE_URL);
      summary(
        '\n## Public smoke check\n\nPassed: /health and unauthenticated /api/v1/snapshot (D1 read).',
      );
    } catch (error) {
      summary(
        '\n## Public smoke check\n\n**Failed:** inspect the deployment and D1 compatibility before retrying. No automatic rollback was performed.',
      );
      throw error;
    }
  } else {
    throw new Error(
      'Expected target, should-create, database, recovery, migrations or smoke action.',
    );
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}

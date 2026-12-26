import type { Config } from 'drizzle-kit';

import { DEFAULT_LOCAL_D1_DATABASE_ID } from './scripts/d1-config.mjs';

export default {
  schema: './src/worker/schema.ts',
  out: './migrations',
  dialect: 'sqlite',
  driver: 'd1-http',
  dbCredentials: {
    accountId: process.env.CLOUDFLARE_ACCOUNT_ID ?? 'local',
    databaseId: process.env.D1_DATABASE_ID?.trim() || DEFAULT_LOCAL_D1_DATABASE_ID,
    token: process.env.CLOUDFLARE_API_TOKEN ?? 'local',
  },
} satisfies Config;

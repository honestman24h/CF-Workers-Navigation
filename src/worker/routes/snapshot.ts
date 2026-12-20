import type { AppEnv } from '../types';

import { Hono } from 'hono';

import { handleServiceError } from '../http';
import { getSnapshotPayload } from '../services/snapshot';

const snapshotRoutes = new Hono<AppEnv>();

snapshotRoutes.get('/', async (c) => {
  try {
    return c.json(
      await getSnapshotPayload(
        c.get('db'),
        c.get('authed'),
        c.get('sessionPersistent'),
        c.get('iconSigner'),
      ),
    );
  } catch (error) {
    return handleServiceError(c, error);
  }
});

export default snapshotRoutes;

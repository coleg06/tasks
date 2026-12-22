/// <reference types="node" />

import { join } from 'node:path';
import { inject } from 'vitest';
import { getPlatformProxy } from 'wrangler';
import type { ObjectStore, SqlDatabase } from '../../src/platform/ports';
import { effectiveMigrationsDirectory } from '../support/migrations';
import { createWorkerdState } from './workerd-state';

export interface WorkerdBindings {
  db: SqlDatabase;
  bucket: ObjectStore;
  applyMigrations(): Promise<void>;
  dispose(): Promise<void>;
}

/**
 * Real Cloudflare bindings backed by workerd (Miniflare, via wrangler's platform proxy).
 * Migrations are applied with `wrangler d1 migrations apply --local`, the same code path used
 * for real D1 databases, so this also proves the migration files are valid D1 input.
 */
export async function openWorkerdBindings(migrationsDirectory?: string): Promise<WorkerdBindings> {
  // Explicit directories can represent partial, revised or changing migration histories.
  const template = migrationsDirectory === undefined ? inject('workerdTemplate') : undefined;
  const local = createWorkerdState(migrationsDirectory ?? effectiveMigrationsDirectory(), template);
  const openProxy = () =>
    getPlatformProxy<{ DB: SqlDatabase; BUCKET: ObjectStore }>({
      configPath: local.config,
      persist: { path: join(local.state, 'v3') },
    });
  let proxy = await openProxy().catch((error) => {
    local.dispose();
    throw error;
  });
  return {
    get db() {
      return proxy.env.DB;
    },
    get bucket() {
      return proxy.env.BUCKET;
    },
    applyMigrations: async () => {
      await proxy.dispose();
      local.apply();
      proxy = await openProxy();
    },
    dispose: async () => {
      try {
        await proxy.dispose();
      } finally {
        local.dispose();
      }
    },
  };
}

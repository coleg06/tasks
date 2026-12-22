import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

/** Only a completed, closed Wrangler state may be copied. No proxy ever opens the template. */
export function createWorkerdState(migrationsDirectory: string, template?: string) {
  const directory = mkdtempSync(join(tmpdir(), 'tasks-workerd-'));
  const state = join(directory, 'state');
  const config = join(directory, 'wrangler.jsonc');
  const dispose = () => rmSync(directory, { recursive: true, force: true });
  try {
    writeFileSync(
      config,
      JSON.stringify({
        name: 'conformance',
        compatibility_date: '2026-01-01',
        d1_databases: [
          {
            binding: 'DB',
            database_name: 'conformance',
            database_id: '00000000-0000-0000-0000-000000000000',
            migrations_dir: migrationsDirectory,
          },
        ],
        r2_buckets: [{ binding: 'BUCKET', bucket_name: 'conformance-bucket' }],
      }),
    );
    const apply = () =>
      execFileSync(
        resolve('node_modules/.bin/wrangler'),
        ['d1', 'migrations', 'apply', 'DB', '--local', '--persist-to', state, '--config', config],
        {
          stdio: 'pipe',
          env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1', NO_COLOR: '1' },
        },
      );
    if (template) cpSync(template, state, { recursive: true });
    else apply();
    return { state, config, apply, dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}

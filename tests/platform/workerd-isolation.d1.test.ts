import { readdirSync } from 'node:fs';
import { expect, it } from 'vitest';
import { effectiveMigrationsDirectory } from '../support/migrations';
import { D1_SLOW_MS } from '../support/time-budgets';
import { openWorkerdBindings } from './workerd-harness';

it('keeps migrated D1 state and bucket writes private to each binding', {
  timeout: D1_SLOW_MS,
}, async () => {
  const names = readdirSync(effectiveMigrationsDirectory())
    .filter((name) => name.endsWith('.sql'))
    .sort();
  const first = await openWorkerdBindings();
  try {
    await first.db.prepare("INSERT INTO users (email) VALUES ('first-copy@example.test')").run();
    await first.bucket.put('private', 'only the first copy');

    const second = await openWorkerdBindings();
    try {
      const history = await second.db
        .prepare('SELECT name FROM d1_migrations ORDER BY name')
        .all<{ name: string }>();
      expect(history.results.map((row) => row.name)).toEqual(names);
      const query = "SELECT id FROM users WHERE email='first-copy@example.test'";
      expect(await second.db.prepare(query).first()).toBeNull();
      expect(await second.bucket.get('private')).toBeNull();
      expect(await first.db.prepare(query).first()).not.toBeNull();
      expect(await first.bucket.get('private')).not.toBeNull();
    } finally {
      await second.dispose();
    }
  } finally {
    await first.dispose();
  }
});

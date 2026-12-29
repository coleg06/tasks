import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Never collect SQL from a tenant checkout. Use only checksummed migrations in a public release.
export function publicSchema(root) {
  if (
    existsSync(resolve(root, 'public-upstream')) ||
    existsSync(resolve(root, '.tenant-composition')) ||
    !existsSync(resolve(root, 'PUBLIC-SOURCE.json'))
  ) {
    throw new Error('Build the browser demo from a public source snapshot.');
  }
  const release = JSON.parse(readFileSync(resolve(root, 'PUBLIC-SOURCE.json'), 'utf8'));
  if (release.exportFormat !== 'reviewed-unrelated-history-snapshot')
    throw new Error('Unknown release format');
  const migrations = readFileSync(resolve(root, 'PUBLIC-FILES.sha256'), 'utf8')
    .split('\n')
    .filter((line) => /^[a-f0-9]{64} {2}migrations\/\d+_[\w-]+\.sql$/.test(line))
    .map((line) => {
      const [digest, path] = line.split('  ');
      const sql = readFileSync(resolve(root, path), 'utf8');
      if (createHash('sha256').update(sql).digest('hex') !== digest)
        throw new Error(`Modified migration: ${path}`);
      return sql;
    });
  if (!migrations.length) throw new Error('No public schema found');
  return migrations.join('\n');
}

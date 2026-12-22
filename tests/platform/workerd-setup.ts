import { readFileSync } from 'node:fs';
import type { TestProject } from 'vitest/node';
import { effectiveMigrationsDirectory } from '../support/migrations';
import { createWorkerdState } from './workerd-state';

declare module 'vitest' {
  interface ProvidedContext {
    workerdTemplate?: string;
  }
}

// Only files that open the default migration history can use the template; custom
// histories (native-history.d1) pass their own directory and keep the original path.
const opensDefaultBindings = (file: string) =>
  /\.test\.[cm]?[jt]s$/.test(file) && readFileSync(file, 'utf8').includes('openWorkerdBindings()');

export default function setup(project: TestProject) {
  // Watch mode must pick up migration edits. Only warm up when a selected file
  // needs D1/R2 bindings; unrelated tests and custom history-only runs need no template.
  if (project.config.watch || !project.vitest.state.getPaths().some(opensDefaultBindings)) return;

  // Vitest runs setup once per selected profile, before any of its workers can copy the state.
  const template = createWorkerdState(effectiveMigrationsDirectory());
  project.provide('workerdTemplate', template.state);
  return template.dispose;
}

/**
 * Time budgets for tests that do real cross-process work: workerd-backed D1/R2 (Miniflare via
 * Wrangler's platform proxy), a real self-hosted server, or a full application mount.
 *
 * Vitest's defaults (5 s per test, 10 s per hook) suit in-process unit tests. These suites are
 * sensitive to CPU contention on shared CI pods: shards that timed out ran 1.5 to 2.8 times
 * slower than passing runs of the same shard. Each budget below is several times the slowest
 * passing run in 219 test-job logs (central and deployment pipelines, 2026-12-11 to 21).
 * A budget only bounds how long a hang takes to fail; it never relaxes an assertion.
 *
 * Raise a budget here, not with a number in a test file. A describe block's `timeout` option sets
 * the budget for its tests and nested suites, and a test overrides it with
 * `it(name, { timeout }, fn)`. Hooks do not inherit it and take their budget as an argument.
 */

/**
 * One test, or one per-test hook or teardown, on D1/R2. Slowest passing D1 test outside the
 * slow list: 17.3 s (most take 1 to 7 s).
 */
export const D1_TEST_MS = 60_000;

/** Options for a describe block on D1/R2: `describe(name, D1_SUITE, () => ...)`. */
export const D1_SUITE = { timeout: D1_TEST_MS };

/**
 * Opening bindings (copying the migrated template and starting workerd, or every migration in
 * watch mode and for custom histories), applying migrations in a test, seeding at scale, and the
 * multi-step application scenarios. Slowest passing runs: 108 s (fresh native history, three
 * migration runs), 71 s (paging 10,000 users), 45 s (participant conversation scenario). A
 * start-up hook that applied all migrations also timed out at 120 s once.
 */
export const D1_SLOW_MS = 180_000;

/**
 * One test or hook that mounts the whole web application in a DOM, or starts and stops a real
 * self-hosted server. Slowest runs: 5.9 s for the agent-assignee mount (timed out at the 5 s
 * default), 12 s for the self-hosted server file (its start-up hook timed out at 10 s).
 */
export const APP_TEST_MS = 30_000;

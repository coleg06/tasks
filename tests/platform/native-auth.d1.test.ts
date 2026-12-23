import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { tenantProfile } from '../../shared/tenant-profile';
import { app } from '../../src/app';
import { pkceChallenge } from '../../src/auth/google';
import type { Env } from '../../src/env';
import { sha256Hex } from '../../src/mobile/assertion';
import { D1_SLOW_MS, D1_SUITE, D1_TEST_MS } from '../support/time-budgets';
import { openWorkerdBindings, type WorkerdBindings } from './workerd-harness';

const legacy = tenantProfile.tasks.apiMode === 'legacy';

describe.skipIf(!legacy)('native exchange on real D1', D1_SUITE, () => {
  let bindings: WorkerdBindings;
  let env: Env;
  let userId: number;
  const origin = 'https://tasks.invalid';
  const verifier = 'v'.repeat(48);
  const code = 'c'.repeat(43);
  beforeAll(async () => {
    bindings = await openWorkerdBindings();
    env = {
      DB: bindings.db,
      ENVIRONMENT: 'local',
      RELEASE_SHA: 'native-d1',
      TASKS_MCP_ENABLED: 'true',
      TASKS_NATIVE_ENABLED: 'true',
      TASKS_MCP_AUTH_MODE: 'token',
    } as Env;
    await env.DB.prepare("INSERT INTO users (email) VALUES ('native@example.test')").run();
    const user = await env.DB.prepare(
      "SELECT id FROM users WHERE email = 'native@example.test'",
    ).first<{ id: number }>();
    if (!user) throw new Error('user missing');
    userId = user.id;
    await env.DB.prepare(
      'INSERT INTO native_authorization_codes (code_hash,user_id,challenge,expires_at) VALUES (?,?,?,?)',
    )
      .bind(
        await sha256Hex(code),
        userId,
        await pkceChallenge(verifier),
        Math.floor(Date.now() / 1000) + 60,
      )
      .run();
  }, D1_SLOW_MS);
  afterAll(async () => bindings?.dispose(), D1_TEST_MS);
  it('atomically consumes a code once under concurrent exchanges; disable revokes both token classes', async () => {
    const redeem = () =>
      app.request(
        `${origin}/api/native/v1/token`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            code,
            code_verifier: verifier,
            redirect_uri: 'tasksapp://auth/callback',
          }),
        },
        env,
      );
    const responses = await Promise.all([redeem(), redeem()]);
    expect(responses.map((response) => response.status).sort()).toEqual([200, 400]);
    const success = responses.find((response) => response.status === 200);
    if (!success) throw new Error('exchange failed');
    const token = (await success.json()) as { access_token: string };
    const me = () =>
      app.request(
        `${origin}/api/native/v1/me`,
        { headers: { Authorization: `Bearer ${token.access_token}` } },
        env,
      );
    expect((await me()).status).toBe(200);
    await env.DB.prepare(
      "INSERT INTO personal_mcp_tokens (id,user_id,name,token_hash,scope,created_at,expires_at) VALUES ('fixture',?,'Fixture',?,'read',0,9999999999)",
    )
      .bind(userId, await sha256Hex('fixture'))
      .run();
    await env.DB.prepare("UPDATE users SET status='disabled' WHERE id=?").bind(userId).run();
    await env.DB.prepare("UPDATE users SET status='active' WHERE id=?").bind(userId).run();
    expect((await me()).status).toBe(401);
    expect(
      (
        await env.DB.prepare(
          "SELECT revoked_at FROM personal_mcp_tokens WHERE id='fixture'",
        ).first<{ revoked_at: number }>()
      )?.revoked_at,
    ).toBeGreaterThan(0);
  });
  it('lets the consent form send its real Origin while keeping the API referrer-free', async () => {
    const page = await app.request(`${origin}/auth/native/authorize`, {}, env);
    expect(page.headers.get('Referrer-Policy')).toBe('same-origin');
    const api = await app.request(`${origin}/api/native/v1/discovery`, {}, env);
    expect(api.headers.get('Referrer-Policy')).toBe('no-referrer');
  });
});

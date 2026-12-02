import { tenantProfile } from '../../shared/tenant-profile';
import { constantTimeEqual } from '../auth/google';
import type { Env } from '../env';
import { sha256Hex } from '../mobile/assertion';
import { mcpAuthMode } from './config';
import { type McpCredential, parseCredentialRegistry } from './credentials';

export const MCP_GATEWAY_HEADER = tenantProfile.mcp.gatewayHeader;
export const MCP_CLIENT_HEADER = tenantProfile.mcp.clientHeader;
export const MCP_AGENT_EMAIL = tenantProfile.agent.email;

export type McpClientIdentity = Omit<McpCredential, 'token' | 'role'> & {
  role: 'Agent' | 'User';
  userId?: number;
};

export class McpAuthenticationError extends Error {
  constructor(
    readonly code: 'not_configured' | 'gateway_rejected' | 'client_rejected',
    readonly status: 401 | 403 | 503,
  ) {
    super(code);
    this.name = 'McpAuthenticationError';
  }
}

function bearerToken(request: Request) {
  const authorization = request.headers.get('Authorization') ?? '';
  const match = /^Bearer ([^\s]+)$/.exec(authorization);
  return match?.[1] ?? request.headers.get(MCP_CLIENT_HEADER) ?? '';
}

async function tokenMatches(candidate: string, expected: string) {
  if (!candidate || !expected) return false;
  const [candidateHash, expectedHash] = await Promise.all([
    sha256Hex(candidate),
    sha256Hex(expected),
  ]);
  return constantTimeEqual(candidateHash, expectedHash);
}

export async function authenticateMcpRequest(
  request: Request,
  env: Env,
  now = Math.floor(Date.now() / 1000),
): Promise<McpClientIdentity> {
  const mode = mcpAuthMode(env);
  const credentialsJson = env.TASKS_MCP_CREDENTIALS_JSON ?? '';
  const parsed = parseCredentialRegistry(credentialsJson);
  if (
    mode === 'invalid' ||
    (credentialsJson && !parsed) ||
    (mode === 'gateway-and-token' && !parsed)
  ) {
    throw new McpAuthenticationError('not_configured', 503);
  }
  if (mode === 'gateway-and-token') {
    // Fail closed: a missing or short gateway secret never downgrades to token-only access.
    const gatewaySecret = env.TASKS_MCP_GATEWAY_SECRET ?? '';
    if (gatewaySecret.length < 32) throw new McpAuthenticationError('not_configured', 503);
    if (!(await tokenMatches(request.headers.get(MCP_GATEWAY_HEADER) ?? '', gatewaySecret))) {
      throw new McpAuthenticationError('gateway_rejected', 403);
    }
  }

  const suppliedToken = bearerToken(request);
  // Preserve all valid legacy registry tokens, including operator-chosen token prefixes.
  let matched: McpCredential | undefined;
  if (suppliedToken && parsed) {
    const suppliedHash = await sha256Hex(suppliedToken);
    for (const credential of parsed.credentials) {
      if (constantTimeEqual(suppliedHash, await sha256Hex(credential.token))) matched = credential;
    }
  }
  if (matched) {
    if (matched.expiresAt !== undefined && matched.expiresAt <= now) {
      throw new McpAuthenticationError('client_rejected', 401);
    }
    const { token: _token, ...identity } = matched;
    return identity;
  }
  if (suppliedToken.startsWith('tasks_pat_')) {
    const personal = await env.DB.prepare(
      `SELECT t.id, t.name, t.scope, t.expires_at, u.id AS user_id
       FROM personal_mcp_tokens t JOIN users u ON u.id = t.user_id
       WHERE t.token_hash = ? AND t.revoked_at IS NULL AND t.expires_at > ?
         AND u.status = 'active' AND u.principal_type = 'human'`,
    )
      .bind(await sha256Hex(suppliedToken), now)
      .first<{
        id: string;
        name: string;
        scope: 'read' | 'read_write';
        expires_at: number;
        user_id: number;
      }>();
    if (!personal) throw new McpAuthenticationError('client_rejected', 401);
    return {
      clientId: `personal:${personal.id}`,
      name: personal.name,
      role: 'User',
      runtime: 'personal',
      scope: personal.scope,
      expiresAt: personal.expires_at,
      userId: personal.user_id,
    };
  }
  throw new McpAuthenticationError('client_rejected', 401);
}

export function mcpAuthErrorResponse(error: McpAuthenticationError) {
  return new Response(JSON.stringify({ error: error.code }), {
    status: error.status,
    headers: {
      'Cache-Control': 'no-store',
      'Content-Type': 'application/json; charset=UTF-8',
      ...(error.status === 401
        ? { 'WWW-Authenticate': `Bearer realm="${tenantProfile.mcp.serverName}"` }
        : {}),
    },
  });
}

import { McpServer } from '@modelcontextprotocol/server';
import { createMcpHandler } from 'agents/mcp/server';
import { tenantProfile } from '../../shared/tenant-profile';
import { TASKS_RELEASE_VERSION } from '../../shared/version';
import { effectivePermissionKeys } from '../auth/permissions';
import type { Env } from '../env';
import { publicOrigin } from '../runtime/identity-config';
import { tenantRuntimeAdapters } from '../runtime/tenant-adapters';
import { mcpTaskListOffsets } from '../tasks/views';
import type { McpClientIdentity } from './auth';
import { MCP_CLIENT_HEADER, MCP_GATEWAY_HEADER } from './auth';
import {
  boundedMcpRequest,
  MCP_MAX_REQUEST_BODY_SIZE,
  MCP_MAX_TOOL_INPUT_ELEMENTS,
} from './limits';
import { registerTasksMcpTools, type TasksMcpApiCaller } from './tools';

type McpDependencies = {
  client: McpClientIdentity;
  env: Env;
  request: Request;
  callApi: TasksMcpApiCaller;
};

export async function createTasksMcpHandler(dependencies: McpDependencies) {
  const owner =
    dependencies.client.userId === undefined
      ? null
      : await dependencies.env.DB.prepare(
          `SELECT id, email, first_name, last_name FROM users WHERE id = ? AND status = 'active'`,
        )
          .bind(dependencies.client.userId)
          .first<{ id: number; email: string; first_name: string; last_name: string }>();
  if (dependencies.client.userId !== undefined && !owner) throw new Error('owner_unavailable');
  const profile = owner
    ? {
        ...tenantProfile,
        agent: {
          ...tenantProfile.agent,
          email: owner.email,
          name: `${owner.first_name} ${owner.last_name}`.trim() || owner.email,
        },
      }
    : tenantProfile;
  const permissions = owner ? await effectivePermissionKeys(dependencies.env, owner.id) : [];
  const { origin, hostname } = new URL(publicOrigin(dependencies.env, dependencies.request.url));
  const handler = createMcpHandler(
    () => {
      const server = new McpServer(
        {
          name: tenantProfile.mcp.serverName,
          version: TASKS_RELEASE_VERSION,
          websiteUrl: `${origin}/docs/mcp`,
        },
        {
          instructions: tenantProfile.mcp.instructions,
          maxToolInputElements: MCP_MAX_TOOL_INPUT_ELEMENTS,
        },
      );
      registerTasksMcpTools(server, {
        client: dependencies.client,
        profile,
        agentEmail: tenantProfile.agent.email,
        backend: tenantRuntimeAdapters.createTaskReadBackend(dependencies.env),
        access: {
          identity: {
            principal: {
              reference: owner ? `user:${owner.id}` : `agent:${dependencies.client.clientId}`,
              kind: owner ? 'human' : 'agent',
              name: profile.agent.name,
              email: profile.agent.email,
            },
            permissions,
          },
        },
        callApi: dependencies.callApi,
      });
      return server;
    },
    {
      route: '/mcp',
      corsOptions: false,
      allowedHostnames: [hostname],
      allowedOriginHostnames: [],
      legacy: 'stateless',
      maxRequestBodySize: MCP_MAX_REQUEST_BODY_SIZE,
      authContext: { props: { clientId: dependencies.client.clientId } },
    },
  );

  // Agents 0.28.1 does not forward the body limit into its legacy compatibility
  // handler/classifier. Bound bytes before either SDK path, retaining its
  // callable Worker interface, verified auth context and fetch/notify API.
  const fetch: typeof handler.fetch = async (request, options) => {
    const bounded = await boundedMcpRequest(request);
    if (!bounded) return Response.json({ error: 'request_too_large' }, { status: 413 });
    return handler.fetch(bounded, options);
  };
  const worker = async (...[request, env, ctx]: Parameters<typeof handler>) => {
    const bounded = await boundedMcpRequest(request);
    if (!bounded) return Response.json({ error: 'request_too_large' }, { status: 413 });
    return handler(bounded, env, ctx);
  };
  return Object.assign(worker, { fetch, notify: handler.notify });
}

export function createMcpApiCaller(
  appRequest: (input: RequestInfo | URL, init?: RequestInit) => Response | Promise<Response>,
  request: Request,
): TasksMcpApiCaller {
  const gatewayToken = request.headers.get(MCP_GATEWAY_HEADER) ?? '';
  const authorization = request.headers.get('Authorization');
  const clientToken = request.headers.get(MCP_CLIENT_HEADER);
  const origin = new URL(request.url).origin;
  const call = (path: string, init: RequestInit = {}, offset?: number) => {
    const headers = new Headers(init.headers);
    headers.set(MCP_GATEWAY_HEADER, gatewayToken);
    if (authorization) headers.set('Authorization', authorization);
    if (clientToken) headers.set(MCP_CLIENT_HEADER, clientToken);
    const url = new URL(path, origin);
    if (offset === undefined) return Promise.resolve(appRequest(url, { ...init, headers }));
    const internalRequest = new Request(url, { headers });
    mcpTaskListOffsets.set(internalRequest, offset);
    return Promise.resolve(appRequest(internalRequest));
  };
  return Object.assign(call, {
    listTaskPage: (path: string, offset: number) => call(path, undefined, offset),
  });
}

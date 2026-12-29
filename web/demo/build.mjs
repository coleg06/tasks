import { copyFileSync } from 'node:fs';
import { resolve } from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { build } from 'vite';

import { publicSchema } from './schema.mjs';

const transport = resolve('web/src/api/transport.ts');
let localTransport = false;
await build({
  root: 'web/demo',
  base: '/demo/',
  publicDir: false,
  configFile: false,
  envDir: false,
  define: { __PUBLIC_MIGRATIONS__: JSON.stringify(publicSchema(process.cwd())) },
  // The stateless MCP handler runs in the browser, without the Cloudflare transport wrapper.
  resolve: { alias: { 'agents/mcp/server': '@modelcontextprotocol/server' } },
  plugins: [
    {
      name: 'browser-local-transport',
      enforce: 'pre',
      load(id) {
        if (id === '\0no-network')
          return 'export function lookup(){throw new Error("No network")} export const request=lookup';
        if (id === transport) {
          localTransport = true;
          return "export {browserDemo,sendRequest} from '../../demo/transport.mjs'";
        }
      },
      buildEnd(error) {
        if (!error && !localTransport)
          throw new Error('Demo build did not substitute the local transport');
      },
      // Webhook delivery is unavailable in the static build.
      resolveId(id) {
        if (id === 'node:dns/promises' || id === 'node:https') return '\0no-network';
      },
    },
    react(),
    tailwindcss(),
  ],
  build: { outDir: resolve('dist/demo'), emptyOutDir: true, sourcemap: false, target: 'es2022' },
});
// Redistribute the SQLite wrapper license alongside the static bundle.
copyFileSync(
  'node_modules/@sqlite.org/sqlite-wasm/LICENSE.md',
  'dist/demo/sqlite-wasm-LICENSE.txt',
);
copyFileSync('LICENSE', 'dist/demo/LICENSE.txt');

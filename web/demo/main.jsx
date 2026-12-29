import sqlite3InitModule from '@sqlite.org/sqlite-wasm';
import wasmUrl from '@sqlite.org/sqlite-wasm/sqlite3.wasm?url&inline';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createHashHistory, RouterProvider } from '@tanstack/react-router';
import { createRoot } from 'react-dom/client';
import { router } from '../src/router';
import { installTenantProfile } from '../src/tenant-branding';
import { McpExample } from './McpExample';
import { startWorkspace } from './transport.mjs';
import '../src/styles/tokens.css';
import './trial.css';

const root = document.getElementById('root');
document.getElementById('reset').addEventListener('click', () => {
  if (window.confirm('Discard your changes and restore the sample tasks?')) {
    history.replaceState(null, '', location.pathname);
    location.reload();
  }
});

async function mount() {
  // Inline the WASM so the hosting site can forbid all connections, including same-origin fetch.
  const binary = Uint8Array.from(atob(wasmUrl.split(',')[1]), (c) => c.charCodeAt(0));
  const module = await WebAssembly.compile(binary);
  const sqlite = await sqlite3InitModule({
    instantiateWasm(imports, ready) {
      ready(new WebAssembly.Instance(module, imports), module);
    },
  });
  startWorkspace(new sqlite.oo1.DB(':memory:', 'c'), __PUBLIC_MIGRATIONS__);
  const client = new QueryClient({
    defaultOptions: {
      queries: { networkMode: 'always', retry: false, staleTime: 30000 },
      mutations: { networkMode: 'always' },
    },
  });
  installTenantProfile();
  document.title = 'Tasks · Interactive demo';
  if (!location.hash) history.replaceState(null, '', `${location.pathname}#/?view=all`);
  router.update({ history: createHashHistory() });
  createRoot(document.getElementById('tools')).render(<McpExample />);
  createRoot(root).render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

mount().catch(() => {
  root.className = 'trial-load';
  root.textContent =
    'The demo could not start. Enable WebAssembly or try a recent browser. You can also run Tasks locally from the installation guide.';
  const link = document.createElement('a');
  link.href = '/install';
  link.textContent = 'Open installation guide';
  root.append(link);
});

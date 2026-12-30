import { readFile } from 'node:fs/promises';
import { initWasm, Resvg } from '@resvg/resvg-wasm';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import { renderTenantHtml } from './shared/tenant-html.ts';

// Render the text-only source with the same Wasm binary for both the image
// and the independent verifier. Native rasterizers can differ across platforms.
async function desktopIcons(): Promise<Plugin> {
  await initWasm(readFile(new URL(import.meta.resolve('@resvg/resvg-wasm/index_bg.wasm'))));
  const source = await readFile('web/public/task-icon.svg');
  const icons = new Map<string, Uint8Array>();
  for (const size of [192, 512]) {
    const icon = new Resvg(source, { fitTo: { mode: 'width', value: size } });
    icons.set(`/task-icon-${size}.png`, icon.render().asPng());
  }
  return {
    name: 'desktop-app-icons',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const png = icons.get(req.url ?? '');
        if (!png) return next();
        res.setHeader('Content-Type', 'image/png');
        res.end(png);
      });
    },
    generateBundle() {
      for (const [path, source] of icons)
        this.emitFile({ type: 'asset', fileName: path.slice(1), source });
    },
  };
}

export default defineConfig({
  root: 'web',
  plugins: [
    {
      name: 'tenant-profile-html',
      transformIndexHtml: (html) => renderTenantHtml(html),
    },
    desktopIcons(),
    react(),
    tailwindcss(),
  ],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: true,
  },
});

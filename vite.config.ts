import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

/** Dev-only endpoint for the Inspect element developer tool: component -> file:line. */
function componentSourcesPlugin(): Plugin {
  const scan = (root: string) => {
    const components: Record<string, Array<{ file: string; line: number }>> = {};
    const walk = (dir: string) => {
      let entries: Array<{ name: string; isDirectory: () => boolean }> = [];
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
          continue;
        }
        if (!entry.name.endsWith('.tsx')) continue;
        let text = '';
        try {
          text = readFileSync(full, 'utf8');
        } catch {
          continue;
        }
        const file = relative(root, full).replace(/\\/g, '/');
        const lines = text.split('\n');
        lines.forEach((line, index) => {
          const patterns = [
            /(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+([A-Z][A-Za-z0-9_]*)/,
            /(?:export\s+)?const\s+([A-Z][A-Za-z0-9_]*)\s*=\s*(?:memo\s*\(|forwardRef|async\s*\(|\()/,
            /class\s+([A-Z][A-Za-z0-9_]*)/,
          ];
          for (const pattern of patterns) {
            const match = pattern.exec(line);
            if (!match) continue;
            const name = match[1]!;
            if (!components[name]) components[name] = [];
            components[name]!.push({ file, line: index + 1 });
          }
        });
      }
    };
    walk(join(root, 'src/ui'));
    return components;
  };
  return {
    name: 'oss-ui-component-sources',
    configureServer(server) {
      server.middlewares.use('/__component-sources', (_req, res) => {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ root: server.config.root, components: scan(server.config.root) }));
      });
    },
  };
}

// Keep the port in sync with DEV_PORT in src/electron/util.ts.
export default defineConfig({
	plugins: [componentSourcesPlugin(), react(), tailwindcss()],
	base: './',
	build: {
		outDir: 'dist-react',
		// A desktop app loads its bundle from disk, so one large chunk is fine.
		chunkSizeWarningLimit: 1500,
	},
	server: {
		// The port is a starting point, not a requirement: a stale dev server must
		// not kill the launch. strictPort stays off so vite moves to the next free
		// port, and launch.bat frees this app's own leftover vite first.
		port: 5173,
	},
});

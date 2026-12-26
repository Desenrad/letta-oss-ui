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
  const searchSource = (root: string, query: string) => {
    const needle = query.trim().toLowerCase();
    if (!needle) return [];
    const matches: Array<{ file: string; line: number; text: string }> = [];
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
          if (entry.name === 'node_modules' || entry.name === '.git') continue;
          walk(full);
          continue;
        }
        if (!/\.(tsx?|css|json)$/.test(entry.name)) continue;
        let text = '';
        try {
          text = readFileSync(full, 'utf8');
        } catch {
          continue;
        }
        const file = relative(root, full).replace(/\\/g, '/');
        const lines = text.split('\n');
        if (file.toLowerCase().includes(needle)) {
          matches.push({ file, line: 1, text: '(file name match)' });
        }
        for (let index = 0; index < lines.length && matches.length < 120; index += 1) {
          const line = lines[index]!;
          if (!line.toLowerCase().includes(needle)) continue;
          matches.push({ file, line: index + 1, text: line.trim().slice(0, 220) });
          if (matches.length >= 120) break;
        }
        if (matches.length >= 120) return;
      }
    };
    walk(join(root, 'src'));
    return matches;
  };
  return {
    name: 'oss-ui-component-sources',
    configureServer(server) {
      server.middlewares.use('/__component-sources', (_req, res) => {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ root: server.config.root, components: scan(server.config.root) }));
      });
      server.middlewares.use('/__source-search', (req, res) => {
        const url = new URL(req.url || '/', 'http://localhost');
        const matches = searchSource(server.config.root, url.searchParams.get('q') || '');
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ matches }));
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

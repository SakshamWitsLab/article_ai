import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { createApp } from './app.ts';
import { FormulaRenderer } from './formulas.ts';
import { Store } from './store.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../../..');
try {
  process.loadEnvFile(path.join(repoRoot, '.env'));
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
}
const dataDir = process.env.STET_DATA_DIR ? path.resolve(process.env.STET_DATA_DIR) : path.join(repoRoot, 'data');
const webDist = path.join(repoRoot, 'apps/web/dist');
const port = Number(process.env.PORT ?? 4317);
const hostname = '127.0.0.1';

const isDev = process.env.NODE_ENV === 'development';
const store = new Store(dataDir);
const formulas = new FormulaRenderer(store.generatedDir);
const app = createApp({ store, formulas, webDist: isDev ? undefined : webDist });

const hasWeb = !isDev && fs.existsSync(path.join(webDist, 'index.html'));

const server = serve({ fetch: app.fetch, port, hostname }, (info) => {
  console.log(`\n  Stet local server  http://${hostname}:${info.port}`);
  console.log(`  Data               ${dataDir}`);
  if (hasWeb) {
    console.log(`  Writing app        http://${hostname}:${info.port}`);
  } else {
    console.log('  Writing app        http://localhost:5173 (Vite dev server)');
  }
  console.log('');
});

function shutdown() {
  server.close(() => {
    store.close();
    process.exit(0);
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

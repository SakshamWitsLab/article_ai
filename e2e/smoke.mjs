/* Runs both Stet end-to-end suites against one throwaway production server.
 *
 *   npm run e2e        (builds the web app first, then runs this file)
 *
 * The server uses a temporary data directory and an available local port, so
 * running this does not touch your real drafts and does not require stopping a
 * dev server. Screenshots are written to e2e/screenshots.
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { runWebTests } from './web.mjs';
import { runExtensionTests } from './extension.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');
const screenshotDir = path.join(here, 'screenshots');

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

async function waitForHealth(baseUrl, child, logs, timeoutMs = 15000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (child.exitCode !== null) {
      throw new Error(`Server exited before becoming healthy (${child.exitCode}).\n${logs()}`);
    }
    try {
      const response = await fetch(`${baseUrl}/api/health`);
      if (response.ok) return;
    } catch {
      // Not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
  throw new Error(`Timed out waiting for the temporary Stet server.\n${logs()}`);
}

function readBody(request) {
  return new Promise((resolve) => {
    let raw = '';
    request.on('data', (chunk) => {
      raw += chunk.toString();
    });
    request.on('end', () => resolve(raw));
  });
}

/** Minimal Gemini generateContent mock used only by the e2e image-generation check. */
async function startMockGemini(pngBuffer) {
  const server = http.createServer(async (request, response) => {
    const send = (status, body) => {
      response.writeHead(status, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(body));
    };
    if (request.method !== 'POST') {
      send(404, { error: { code: 404, status: 'NOT_FOUND', message: 'Not found.' } });
      return;
    }
    const match = /^\/v1beta\/models\/([^:]+):generateContent$/.exec(request.url ?? '');
    if (!match) {
      send(404, { error: { code: 404, status: 'NOT_FOUND', message: 'Unknown model endpoint.' } });
      return;
    }
    let body = {};
    try {
      body = JSON.parse((await readBody(request)) || '{}');
    } catch {
      body = {};
    }
    const model = decodeURIComponent(match[1]);
    const prompt = body?.contents?.[0]?.parts?.[0]?.text ?? '';
    if (model === 'gemini-3.1-flash-image') {
      send(429, {
        error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'Quota exceeded for this model in the mock Gemini server.' },
      });
      return;
    }
    if (/unsafe/i.test(String(prompt))) {
      send(400, { error: { code: 400, status: 'INVALID_ARGUMENT', message: 'The prompt was blocked by SAFETY filters.' } });
      return;
    }
    if (model !== 'gemini-2.5-flash-image' && model !== 'gemini-3.1-flash-lite-image') {
      send(404, { error: { code: 404, status: 'NOT_FOUND', message: `models/${model} is not found.` } });
      return;
    }
    send(200, {
      candidates: [
        {
          content: {
            parts: [{ inlineData: { mimeType: 'image/png', data: pngBuffer.toString('base64') } }],
          },
        },
      ],
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
      }),
  };
}

async function stopServer(child) {
  if (!child || child.exitCode !== null) return;
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolve();
    }, 3000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    child.kill('SIGTERM');
  });
}

async function main() {
  const webDist = path.join(repoRoot, 'apps', 'web', 'dist', 'index.html');
  if (!fs.existsSync(webDist)) {
    throw new Error('The web app is not built yet. Run "npm run e2e" (which builds first) or "npm run build".');
  }

  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stet-e2e-data-'));
  let output = '';
  const logs = () => output.trim();
  let child = null;
  let geminiMock = null;

  try {
    const mockPng = await sharp({ create: { width: 96, height: 64, channels: 3, background: '#5a7dff' } }).png().toBuffer();
    geminiMock = await startMockGemini(mockPng);
    console.log(`\nStet e2e  ${baseUrl}\n  temporary data: ${dataDir}`);
    child = spawn(process.execPath, ['--import', 'tsx', 'apps/server/src/index.ts'], {
      cwd: repoRoot,
      env: {
        ...process.env,
        PORT: String(port),
        STET_DATA_DIR: dataDir,
        NODE_ENV: 'test',
        STET_GEMINI_API_BASE: `${geminiMock.url}/v1beta`,
        STET_GEMINI_API_KEY: '',
        GEMINI_API_KEY: '',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout.on('data', (chunk) => {
      output = (output + chunk.toString()).slice(-12000);
    });
    child.stderr.on('data', (chunk) => {
      output = (output + chunk.toString()).slice(-12000);
    });
    await waitForHealth(baseUrl, child, logs);

    console.log('\nWeb app');
    await runWebTests({ baseUrl, screenshotDir });

    console.log('\nChrome extension');
    await runExtensionTests({ baseUrl, screenshotDir });

    console.log('\nAll Stet e2e checks passed. Screenshots: e2e/screenshots/\n');
  } catch (error) {
    console.error('\nStet e2e failed.');
    if (logs()) console.error(`\nServer output:\n${logs()}`);
    throw error;
  } finally {
    await stopServer(child);
    if (geminiMock) await geminiMock.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

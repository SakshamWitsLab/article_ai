import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { createApp } from './app.ts';
import { FormulaRenderer } from './formulas.ts';
import { CLOUDFLARE_IMAGE_MODEL, ImageGeneration } from './image-generation.ts';
import { Store } from './store.ts';

const jsonHeaders = { 'Content-Type': 'application/json' };

let cachedPng: Buffer | null = null;
async function samplePng(): Promise<Buffer> {
  if (!cachedPng) {
    cachedPng = await sharp({ create: { width: 16, height: 16, channels: 3, background: '#e85d75' } }).png().toBuffer();
  }
  return cachedPng;
}

function imageResponse(buffer: Buffer): Response {
  return new Response(
    JSON.stringify({ success: true, result: { image: buffer.toString('base64') } }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

function cloudflareError(status: number, message: string): Response {
  return new Response(JSON.stringify({ success: false, errors: [{ code: 1000, message }] }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

interface CallRecord {
  accountId: string;
  model: string;
  prompt: string;
  apiToken: string | null;
  body: any;
}

type Responder = (call: CallRecord) => Response | Promise<Response>;

async function setup(env: NodeJS.ProcessEnv = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stet-image-test-'));
  const store = new Store(dir);
  const formulas = new FormulaRenderer(store.generatedDir);
  const calls: CallRecord[] = [];
  let responder: Responder = () => {
    throw new Error('No Cloudflare responder configured for this test.');
  };
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const match = /\/accounts\/([^/]+)\/ai\/run\/(.+)$/.exec(new URL(url).pathname);
    const headers = new Headers(init?.headers);
    const auth = headers.get('authorization') ?? '';
    const body = JSON.parse(String(init?.body ?? '{}'));
    const record: CallRecord = {
      accountId: match?.[1] ? decodeURIComponent(match[1]) : '',
      model: match?.[2] ? decodeURIComponent(match[2]) : '',
      prompt: body?.prompt ?? '',
      apiToken: auth.startsWith('Bearer ') ? auth.slice(7) : null,
      body,
    };
    calls.push(record);
    return responder(record);
  }) as typeof fetch;
  const imageGeneration = new ImageGeneration(store, { fetchImpl, env });
  const app = createApp({ store, formulas, imageGeneration });
  return {
    dir,
    store,
    formulas,
    app,
    calls,
    imageGeneration,
    setResponder(next: Responder) {
      responder = next;
    },
  };
}

async function jsonRequest(app: ReturnType<typeof createApp>, pathname: string, init?: RequestInit) {
  const response = await app.request(pathname, init);
  const text = await response.text();
  let json: any = null;
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
  }
  return { response, json };
}

function paragraphDoc(text: string) {
  return { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] };
}

async function cleanup(ctx: Awaited<ReturnType<typeof setup>>) {
  ctx.store.close();
  fs.rmSync(ctx.dir, { recursive: true, force: true });
}

test('Cloudflare credentials default to unconfigured and stay private', async () => {
  const emptyCtx = await setup({});
  try {
    const config = emptyCtx.imageGeneration.getPublicConfig();
    assert.equal(config.provider, 'cloudflare');
    assert.equal(config.accountId.configured, false);
    assert.equal(config.accountId.source, 'none');
    assert.equal(config.apiToken.configured, false);
    assert.equal(config.apiToken.source, 'none');
    assert.equal(config.configured, false);
    assert.equal(config.model, CLOUDFLARE_IMAGE_MODEL);
  } finally {
    await cleanup(emptyCtx);
  }

  const ctx = await setup({ CLOUDFLARE_ACCOUNT_ID: 'env-account', CLOUDFLARE_API_TOKEN: 'env-token-1234' });
  const { app } = ctx;
  try {
    const initial = await jsonRequest(app, '/api/image-generation/config');
    assert.equal(initial.response.status, 200);
    assert.equal(initial.json.config.configured, true);
    assert.equal(initial.json.config.accountId.source, 'env');
    assert.equal(initial.json.config.accountId.value, 'env-account');
    assert.equal(initial.json.config.apiToken.source, 'env');
    assert.equal(initial.json.config.apiToken.masked, '••••1234');
    assert.equal(JSON.stringify(initial.json).includes('env-token-1234'), false);

    const patched = await jsonRequest(app, '/api/image-generation/config', {
      method: 'PATCH',
      headers: jsonHeaders,
      body: JSON.stringify({ accountId: 'ui-account', apiToken: 'ui-token-9876' }),
    });
    assert.equal(patched.response.status, 200);
    assert.equal(patched.json.config.accountId.source, 'ui');
    assert.equal(patched.json.config.accountId.value, 'ui-account');
    assert.equal(patched.json.config.apiToken.source, 'ui');
    assert.equal(patched.json.config.apiToken.masked, '••••9876');
    assert.equal(JSON.stringify(patched.json).includes('ui-token-9876'), false);

    const cleared = await jsonRequest(app, '/api/image-generation/config', {
      method: 'PATCH',
      headers: jsonHeaders,
      body: JSON.stringify({ clearCredentials: true }),
    });
    assert.equal(cleared.response.status, 200);
    assert.equal(cleared.json.config.accountId.source, 'env');
    assert.equal(cleared.json.config.apiToken.source, 'env');
    assert.equal(cleared.json.config.apiToken.masked, '••••1234');

    const tooLong = await jsonRequest(app, '/api/image-generation/config', {
      method: 'PATCH',
      headers: jsonHeaders,
      body: JSON.stringify({ apiToken: 'x'.repeat(401) }),
    });
    assert.equal(tooLong.response.status, 400);
  } finally {
    await cleanup(ctx);
  }
});

test('generation calls Cloudflare Workers AI FLUX.1 schnell and replaces markers', async () => {
  const png = await samplePng();
  const ctx = await setup({ CLOUDFLARE_ACCOUNT_ID: 'test-account', CLOUDFLARE_API_TOKEN: 'test-token' });
  const { app, calls, setResponder } = ctx;
  try {
    setResponder(() => imageResponse(png));
    const created = await jsonRequest(app, '/api/articles', {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({
        title: 'Pictures',
        content: paragraphDoc('See ({[ sunset over the harbour ]}) here.'),
      }),
    });
    const id = created.json.article.id;
    const result = await jsonRequest(app, `/api/articles/${id}/generate-images`, {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ baseVersion: 1 }),
    });
    assert.equal(result.response.status, 200, JSON.stringify(result.json));
    assert.equal(result.json.generated.length, 1);
    assert.equal(result.json.generated[0].model, CLOUDFLARE_IMAGE_MODEL);
    assert.equal(result.json.generated[0].description, 'sunset over the harbour');
    assert.equal(result.json.failed.length, 0);
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.accountId, 'test-account');
    assert.equal(calls[0]?.apiToken, 'test-token');
    assert.equal(calls[0]?.model, CLOUDFLARE_IMAGE_MODEL);
    assert.equal(calls[0]?.prompt, 'sunset over the harbour');
    assert.equal(calls[0]?.body.steps, 4);
    assert.equal(typeof calls[0]?.body.seed, 'number');

    const updated = result.json.article;
    assert.equal(updated.version, 2);
    const blocks = updated.content.content;
    assert.deepEqual(
      blocks.map((block: any) => block.type),
      ['paragraph', 'imageBlock', 'paragraph'],
    );
    assert.equal(blocks[0].content[0].text, 'See');
    assert.equal(blocks[1].attrs.alt, 'sunset over the harbour');
    assert.equal(blocks[1].attrs.caption, '');
    assert.ok(blocks[1].attrs.assetId);
    assert.equal(blocks[2].content[0].text, 'here.');

    const served = await app.request(`/api/assets/${blocks[1].attrs.assetId}`);
    assert.equal(served.status, 200);
    assert.equal(served.headers.get('content-type'), 'image/png');
    assert.deepEqual(Buffer.from(await served.arrayBuffer()), png);
  } finally {
    await cleanup(ctx);
  }
});

test('Cloudflare auth, quota and safety failures are classified', async () => {
  const ctx = await setup({ CLOUDFLARE_ACCOUNT_ID: 'test-account', CLOUDFLARE_API_TOKEN: 'test-token' });
  const { imageGeneration, setResponder } = ctx;
  try {
    setResponder(() => cloudflareError(401, 'Invalid API Token.'));
    const auth = await imageGeneration.generateImage('a forest');
    assert.equal(auth.ok, false);
    if (!auth.ok) assert.equal(auth.kind, 'auth');

    setResponder(() => cloudflareError(429, 'Daily Workers AI neuron quota exceeded.'));
    const quota = await imageGeneration.generateImage('a forest');
    assert.equal(quota.ok, false);
    if (!quota.ok) assert.equal(quota.kind, 'exhausted');

    setResponder(() => cloudflareError(400, 'The prompt was blocked by safety filters.'));
    const blocked = await imageGeneration.generateImage('unsafe prompt');
    assert.equal(blocked.ok, false);
    if (!blocked.ok) assert.equal(blocked.kind, 'prompt');

    setResponder(() => new Response(JSON.stringify({ success: true, result: {} }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    const invalid = await imageGeneration.generateImage('a forest');
    assert.equal(invalid.ok, false);
    if (!invalid.ok) assert.equal(invalid.kind, 'invalid');
  } finally {
    await cleanup(ctx);
  }
});

test('generate-images keeps failed markers and reports partial results', async () => {
  const png = await samplePng();
  const ctx = await setup({ CLOUDFLARE_ACCOUNT_ID: 'test-account', CLOUDFLARE_API_TOKEN: 'test-token' });
  const { app, setResponder } = ctx;
  try {
    setResponder(({ prompt }) =>
      prompt.includes('unsafe')
        ? cloudflareError(400, 'The prompt was blocked by safety filters.')
        : imageResponse(png),
    );
    const created = await jsonRequest(app, '/api/articles', {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({
        title: 'Partial',
        content: {
          type: 'doc',
          content: [
            { type: 'paragraph', content: [{ type: 'text', text: 'Good ({[ safe scene ]}) done' }] },
            { type: 'paragraph', content: [{ type: 'text', text: 'Bad ({[ unsafe scene ]}) stays' }] },
          ],
        },
      }),
    });
    const id = created.json.article.id;
    const result = await jsonRequest(app, `/api/articles/${id}/generate-images`, {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ baseVersion: 1 }),
    });
    assert.equal(result.response.status, 200, JSON.stringify(result.json));
    assert.equal(result.json.generated.length, 1);
    assert.equal(result.json.failed.length, 1);
    assert.equal(result.json.failed[0].description, 'unsafe scene');
    assert.match(result.json.failed[0].error, /blocked/i);
    assert.equal(result.json.article.version, 2);

    const blocks = result.json.article.content.content;
    assert.deepEqual(
      blocks.map((block: any) => block.type),
      ['paragraph', 'imageBlock', 'paragraph', 'paragraph'],
    );
    assert.equal(blocks[3].content[0].text, 'Bad ({[ unsafe scene ]}) stays');

    const retry = await jsonRequest(app, `/api/articles/${id}/generate-images`, {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ baseVersion: 2 }),
    });
    assert.equal(retry.response.status, 200, JSON.stringify(retry.json));
    assert.equal(retry.json.generated.length, 0);
    assert.equal(retry.json.failed.length, 1);
    assert.equal(retry.json.article.version, 2);
  } finally {
    await cleanup(ctx);
  }
});

test('generate-images validates markers, credentials and base version', async () => {
  const ctx = await setup({});
  const { app } = ctx;
  try {
    const created = await jsonRequest(app, '/api/articles', {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ title: 'No markers', content: paragraphDoc('Just text.') }),
    });
    const id = created.json.article.id;

    const noMarkers = await jsonRequest(app, `/api/articles/${id}/generate-images`, {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({}),
    });
    assert.equal(noMarkers.response.status, 400);
    assert.match(noMarkers.json.error, /No image markers/);

    const markerPatch = await jsonRequest(app, `/api/articles/${id}`, {
      method: 'PATCH',
      headers: jsonHeaders,
      body: JSON.stringify({ baseVersion: 1, content: paragraphDoc('Add ({[ one image ]})') }),
    });
    assert.equal(markerPatch.response.status, 200);

    const missingCreds = await jsonRequest(app, `/api/articles/${id}/generate-images`, {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ baseVersion: 2 }),
    });
    assert.equal(missingCreds.response.status, 422);
    assert.equal(missingCreds.json.code, 'credentials-missing');

    await jsonRequest(app, '/api/image-generation/config', {
      method: 'PATCH',
      headers: jsonHeaders,
      body: JSON.stringify({ accountId: 'test-account', apiToken: 'test-token' }),
    });
    const stale = await jsonRequest(app, `/api/articles/${id}/generate-images`, {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ baseVersion: 1 }),
    });
    assert.equal(stale.response.status, 409);
    assert.equal(stale.json.article.version, 2);

    const missingArticle = await jsonRequest(app, '/api/articles/does-not-exist/generate-images', {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({}),
    });
    assert.equal(missingArticle.response.status, 404);
  } finally {
    await cleanup(ctx);
  }
});

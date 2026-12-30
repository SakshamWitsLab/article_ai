import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { createApp } from './app.ts';
import { FormulaRenderer } from './formulas.ts';
import { AVAILABLE_IMAGE_MODELS, ImageGeneration } from './image-generation.ts';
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
    JSON.stringify({
      candidates: [
        {
          content: {
            parts: [{ inlineData: { mimeType: 'image/png', data: buffer.toString('base64') } }],
          },
        },
      ],
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

function geminiError(status: number, statusLabel: string, message: string): Response {
  return new Response(JSON.stringify({ error: { code: status, status: statusLabel, message } }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

interface CallRecord {
  model: string;
  prompt: string;
  apiKey: string | null;
  body: any;
}

type Responder = (call: CallRecord) => Response | Promise<Response>;

async function setup(env: NodeJS.ProcessEnv = {}, builtInApiKey = '') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stet-image-test-'));
  const store = new Store(dir);
  const formulas = new FormulaRenderer(store.generatedDir);
  const calls: CallRecord[] = [];
  let responder: Responder = () => {
    throw new Error('No Gemini responder configured for this test.');
  };
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const model = /\/models\/([^:]+):generateContent/.exec(url)?.[1] ?? '';
    const body = JSON.parse(String(init?.body ?? '{}'));
    const headers = new Headers(init?.headers);
    const record: CallRecord = {
      model,
      prompt: body?.contents?.[0]?.parts?.[0]?.text ?? '',
      apiKey: headers.get('x-goog-api-key'),
      body,
    };
    calls.push(record);
    return responder(record);
  }) as typeof fetch;
  const imageGeneration = new ImageGeneration(store, { fetchImpl, env, builtInApiKey });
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

test('image settings default to quality-first order and keep the API key private', async () => {
  const ctx = await setup({ STET_GEMINI_API_KEY: 'env-key-1234' }, '');
  const { app } = ctx;
  try {
    const initial = await jsonRequest(app, '/api/image-generation/config');
    assert.equal(initial.response.status, 200);
    assert.deepEqual(
      initial.json.config.models.map((model: any) => model.id),
      [...AVAILABLE_IMAGE_MODELS],
    );
    assert.ok(initial.json.config.models.every((model: any) => model.enabled && !model.exhausted));
    assert.equal(initial.json.config.apiKey.configured, true);
    assert.equal(initial.json.config.apiKey.source, 'env');
    assert.equal(initial.json.config.apiKey.masked, '••••1234');
    assert.equal(JSON.stringify(initial.json).includes('env-key-1234'), false);

    const customOrder = [AVAILABLE_IMAGE_MODELS[2], AVAILABLE_IMAGE_MODELS[0], AVAILABLE_IMAGE_MODELS[1]];
    const patched = await jsonRequest(app, '/api/image-generation/config', {
      method: 'PATCH',
      headers: jsonHeaders,
      body: JSON.stringify({
        apiKey: 'ui-key-9876',
        models: customOrder.map((id, index) => ({ id, enabled: index !== 1 })),
      }),
    });
    assert.equal(patched.response.status, 200);
    assert.equal(patched.json.config.apiKey.source, 'ui');
    assert.equal(patched.json.config.apiKey.masked, '••••9876');
    assert.equal(JSON.stringify(patched.json).includes('ui-key-9876'), false);
    assert.deepEqual(
      patched.json.config.models.map((model: any) => [model.id, model.enabled]),
      [
        [customOrder[0], true],
        [customOrder[1], false],
        [customOrder[2], true],
      ],
    );

    const incomplete = await jsonRequest(app, '/api/image-generation/config', {
      method: 'PATCH',
      headers: jsonHeaders,
      body: JSON.stringify({ models: [{ id: AVAILABLE_IMAGE_MODELS[0], enabled: true }] }),
    });
    assert.equal(incomplete.response.status, 400);

    const allDisabled = await jsonRequest(app, '/api/image-generation/config', {
      method: 'PATCH',
      headers: jsonHeaders,
      body: JSON.stringify({ models: customOrder.map((id) => ({ id, enabled: false })) }),
    });
    assert.equal(allDisabled.response.status, 400);
    assert.match(allDisabled.json.error, /at least one/i);

    const cleared = await jsonRequest(app, '/api/image-generation/config', {
      method: 'PATCH',
      headers: jsonHeaders,
      body: JSON.stringify({ clearApiKey: true }),
    });
    assert.equal(cleared.response.status, 200);
    assert.equal(cleared.json.config.apiKey.source, 'env');
    assert.equal(cleared.json.config.apiKey.masked, '••••1234');

    const reset = await jsonRequest(app, '/api/image-generation/config', {
      method: 'PATCH',
      headers: jsonHeaders,
      body: JSON.stringify({ resetModels: true }),
    });
    assert.equal(reset.response.status, 200);
    assert.deepEqual(
      reset.json.config.models.map((model: any) => model.id),
      [...AVAILABLE_IMAGE_MODELS],
    );
    assert.ok(reset.json.config.models.every((model: any) => model.enabled && !model.exhausted));
  } finally {
    await cleanup(ctx);
  }

  const builtInCtx = await setup({}, 'built-in-key-5566');
  try {
    const config = builtInCtx.imageGeneration.getPublicConfig();
    assert.equal(config.apiKey.source, 'default');
    assert.equal(config.apiKey.masked, '••••5566');
  } finally {
    await cleanup(builtInCtx);
  }

  const emptyCtx = await setup({}, '');
  try {
    const config = emptyCtx.imageGeneration.getPublicConfig();
    assert.equal(config.apiKey.configured, false);
    assert.equal(config.apiKey.source, 'none');
  } finally {
    await cleanup(emptyCtx);
  }
});

test('generation falls back from exhausted and unavailable models and remembers model status', async () => {
  const png = await samplePng();
  const ctx = await setup({}, '');
  const { app, calls, setResponder, dir, store } = ctx;
  try {
    await jsonRequest(app, '/api/image-generation/config', {
      method: 'PATCH',
      headers: jsonHeaders,
      body: JSON.stringify({ apiKey: 'test-key' }),
    });
    const created = await jsonRequest(app, '/api/articles', {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({
        title: 'Pictures',
        content: paragraphDoc('See ({[ sunset over the harbour ]}) here.'),
      }),
    });
    const id = created.json.article.id;

    // First model is exhausted; second model succeeds.
    setResponder(({ model }) => {
      if (model === AVAILABLE_IMAGE_MODELS[0]) {
        return geminiError(429, 'RESOURCE_EXHAUSTED', 'Quota exceeded for this model.');
      }
      return imageResponse(png);
    });
    const first = await jsonRequest(app, `/api/articles/${id}/generate-images`, {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ baseVersion: 1 }),
    });
    assert.equal(first.response.status, 200, JSON.stringify(first.json));
    assert.equal(first.json.generated.length, 1);
    assert.equal(first.json.generated[0].model, AVAILABLE_IMAGE_MODELS[1]);
    assert.equal(first.json.generated[0].description, 'sunset over the harbour');
    assert.equal(first.json.failed.length, 0);
    assert.deepEqual(
      calls.map((call) => call.model),
      [AVAILABLE_IMAGE_MODELS[0], AVAILABLE_IMAGE_MODELS[1]],
    );
    assert.equal(calls[0]?.prompt, 'sunset over the harbour');
    assert.equal(calls[0]?.apiKey, 'test-key');
    assert.ok(calls[0]?.body.generationConfig.responseModalities.includes('IMAGE'));

    const firstModel = first.json.config.models[0];
    assert.equal(firstModel.exhausted, true);
    assert.match(firstModel.exhaustedReason, /Quota exceeded/);
    assert.ok(firstModel.exhaustedAt);
    assert.equal(first.json.config.models[1].exhausted, false);

    const updated = first.json.article;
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

    // Next marker: the exhausted first model is skipped, the second is now
    // unavailable, and the third model succeeds.
    const patched = await jsonRequest(app, `/api/articles/${id}`, {
      method: 'PATCH',
      headers: jsonHeaders,
      body: JSON.stringify({ baseVersion: 2, content: paragraphDoc('Next ({[ a quiet library ]}) end') }),
    });
    assert.equal(patched.response.status, 200);
    calls.length = 0;
    setResponder(({ model }) => {
      if (model === AVAILABLE_IMAGE_MODELS[1]) {
        return geminiError(404, 'NOT_FOUND', 'models/gemini-2.5-flash-image is not found for API version v1beta');
      }
      return imageResponse(png);
    });
    const second = await jsonRequest(app, `/api/articles/${id}/generate-images`, {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ baseVersion: 3 }),
    });
    assert.equal(second.response.status, 200, JSON.stringify(second.json));
    assert.equal(second.json.generated[0].model, AVAILABLE_IMAGE_MODELS[2]);
    assert.deepEqual(
      calls.map((call) => call.model),
      [AVAILABLE_IMAGE_MODELS[1], AVAILABLE_IMAGE_MODELS[2]],
    );
    assert.deepEqual(
      second.json.config.models.map((model: any) => model.exhausted),
      [true, true, false],
    );

    // The last model hitting its quota marks it exhausted too, leaves the
    // marker in place, and the next call is refused before any request.
    const markerPatch = await jsonRequest(app, `/api/articles/${id}`, {
      method: 'PATCH',
      headers: jsonHeaders,
      body: JSON.stringify({ baseVersion: 4, content: paragraphDoc('Again ({[ a mountain lake ]})') }),
    });
    assert.equal(markerPatch.response.status, 200);
    calls.length = 0;
    setResponder(() => geminiError(429, 'RESOURCE_EXHAUSTED', 'Quota exceeded for this model.'));
    const third = await jsonRequest(app, `/api/articles/${id}/generate-images`, {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ baseVersion: 5 }),
    });
    assert.equal(third.response.status, 200, JSON.stringify(third.json));
    assert.equal(third.json.generated.length, 0);
    assert.equal(third.json.failed.length, 1);
    assert.deepEqual(
      calls.map((call) => call.model),
      [AVAILABLE_IMAGE_MODELS[2]],
    );
    assert.ok(third.json.config.models.every((model: any) => model.exhausted));
    assert.equal(store.getArticle(id)?.version, 5);

    calls.length = 0;
    const blocked = await jsonRequest(app, `/api/articles/${id}/generate-images`, {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ baseVersion: 5 }),
    });
    assert.equal(blocked.response.status, 422);
    assert.equal(blocked.json.code, 'no-models');
    assert.equal(calls.length, 0);
    assert.equal(store.getArticle(id)?.version, 5);

    // Resetting exhausted statuses allows the first model to be tried again.
    await jsonRequest(app, '/api/image-generation/config', {
      method: 'PATCH',
      headers: jsonHeaders,
      body: JSON.stringify({ resetExhausted: true }),
    });
    setResponder(() => imageResponse(png));
    const fourth = await jsonRequest(app, `/api/articles/${id}/generate-images`, {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ baseVersion: 5 }),
    });
    assert.equal(fourth.response.status, 200, JSON.stringify(fourth.json));
    assert.equal(fourth.json.generated[0].model, AVAILABLE_IMAGE_MODELS[0]);
    assert.equal(fourth.json.config.models.every((model: any) => !model.exhausted), true);
  } finally {
    await cleanup(ctx);
  }
});

test('safety blocks, auth errors and transient failures do not mark a model exhausted', async () => {
  const png = await samplePng();
  const ctx = await setup({}, '');
  const { app, calls, setResponder, imageGeneration } = ctx;
  try {
    await jsonRequest(app, '/api/image-generation/config', {
      method: 'PATCH',
      headers: jsonHeaders,
      body: JSON.stringify({ apiKey: 'test-key' }),
    });

    calls.length = 0;
    setResponder(
      () =>
        new Response(JSON.stringify({ promptFeedback: { blockReason: 'SAFETY' } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    );
    const blocked = await imageGeneration.generateImage('unsafe prompt');
    assert.equal(blocked.ok, false);
    if (!blocked.ok) assert.equal(blocked.kind, 'prompt');
    assert.deepEqual(
      calls.map((call) => call.model),
      [AVAILABLE_IMAGE_MODELS[0]],
    );
    assert.ok(imageGeneration.loadModels().every((model) => !model.exhausted));

    calls.length = 0;
    setResponder(() => geminiError(400, 'INVALID_ARGUMENT', 'API key not valid. Please pass a valid API key.'));
    const auth = await imageGeneration.generateImage('a forest');
    assert.equal(auth.ok, false);
    if (!auth.ok) assert.equal(auth.kind, 'auth');
    assert.equal(calls.length, 1);
    assert.ok(imageGeneration.loadModels().every((model) => !model.exhausted));

    calls.length = 0;
    setResponder(({ model }) => {
      if (model === AVAILABLE_IMAGE_MODELS[0]) {
        return geminiError(503, 'UNAVAILABLE', 'The model is overloaded. Try again later.');
      }
      return imageResponse(png);
    });
    const transient = await imageGeneration.generateImage('a forest');
    assert.equal(transient.ok, true);
    if (transient.ok) assert.equal(transient.model, AVAILABLE_IMAGE_MODELS[1]);
    assert.deepEqual(
      calls.map((call) => call.model),
      [AVAILABLE_IMAGE_MODELS[0], AVAILABLE_IMAGE_MODELS[1]],
    );
    assert.equal(imageGeneration.loadModels()[0]?.exhausted, false);
  } finally {
    await cleanup(ctx);
  }
});

test('generate-images keeps failed markers and reports partial results', async () => {
  const png = await samplePng();
  const ctx = await setup({}, '');
  const { app, setResponder } = ctx;
  try {
    setResponder(({ prompt }) =>
      prompt.includes('unsafe')
        ? geminiError(400, 'INVALID_ARGUMENT', 'The prompt was blocked by safety filters.')
        : imageResponse(png),
    );
    await jsonRequest(app, '/api/image-generation/config', {
      method: 'PATCH',
      headers: jsonHeaders,
      body: JSON.stringify({ apiKey: 'test-key' }),
    });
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

    // The failed marker remains and can be retried on the next run.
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

test('generate-images validates markers, base version and API key', async () => {
  const ctx = await setup({}, '');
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

    const missingKey = await jsonRequest(app, `/api/articles/${id}/generate-images`, {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ baseVersion: 2 }),
    });
    assert.equal(missingKey.response.status, 422);
    assert.equal(missingKey.json.code, 'api-key-missing');
    assert.equal(missingKey.json.config.apiKey.configured, false);

    await jsonRequest(app, '/api/image-generation/config', {
      method: 'PATCH',
      headers: jsonHeaders,
      body: JSON.stringify({ apiKey: 'test-key' }),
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

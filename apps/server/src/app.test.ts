import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { createApp } from './app.ts';
import { FormulaRenderer } from './formulas.ts';
import { Store } from './store.ts';

async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stet-test-'));
  const store = new Store(dir);
  const formulas = new FormulaRenderer(store.generatedDir);
  const app = createApp({ store, formulas });
  return { dir, store, formulas, app };
}

async function jsonRequest(app: ReturnType<typeof createApp>, pathname: string, init?: RequestInit) {
  const response = await app.request(pathname, init);
  const json = (await response.json()) as any;
  return { response, json };
}

const jsonHeaders = { 'Content-Type': 'application/json' };

test('draft CRUD, autosave versioning and archive flow', async () => {
  const { store, app, dir } = await setup();
  try {
    const created = await jsonRequest(app, '/api/articles', { method: 'POST', headers: jsonHeaders, body: JSON.stringify({}) });
    assert.equal(created.response.status, 201);
    const id = created.json.article.id;
    assert.equal(created.json.article.version, 1);

    const patched = await jsonRequest(app, `/api/articles/${id}`, {
      method: 'PATCH',
      headers: jsonHeaders,
      body: JSON.stringify({
        title: 'A title',
        subtitle: 'A subtitle',
        tags: ['writing', 'tools'],
        baseVersion: 1,
        content: {
          type: 'doc',
          content: [
            { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Heading' }] },
            { type: 'paragraph', content: [{ type: 'text', text: 'Hello world' }] },
          ],
        },
      }),
    });
    assert.equal(patched.response.status, 200);
    assert.equal(patched.json.article.version, 2);
    assert.equal(patched.json.article.wordCount, 3);
    assert.equal(patched.json.article.status, 'draft');

    const conflict = await jsonRequest(app, `/api/articles/${id}`, {
      method: 'PATCH',
      headers: jsonHeaders,
      body: JSON.stringify({ title: 'Stale title', baseVersion: 1 }),
    });
    assert.equal(conflict.response.status, 409);
    assert.equal(conflict.json.article.title, 'A title');

    const archived = await jsonRequest(app, `/api/articles/${id}/archive`, { method: 'POST' });
    assert.equal(archived.json.article.status, 'archived');
    const list = await jsonRequest(app, '/api/articles?status=draft');
    assert.equal(list.json.articles.length, 0);
    const archivedList = await jsonRequest(app, '/api/articles?status=archived');
    assert.equal(archivedList.json.articles.length, 1);

    const restored = await jsonRequest(app, `/api/articles/${id}/restore`, { method: 'POST' });
    assert.equal(restored.json.article.status, 'draft');

    const copy = await jsonRequest(app, `/api/articles/${id}/duplicate`, { method: 'POST' });
    assert.equal(copy.response.status, 201);
    assert.match(copy.json.article.title, /\(copy\)$/);
    assert.notEqual(copy.json.article.id, id);

    const removed = await jsonRequest(app, `/api/articles/${id}`, { method: 'DELETE' });
    assert.equal(removed.response.status, 400);
    await jsonRequest(app, `/api/articles/${id}/archive`, { method: 'POST' });
    const deleted = await jsonRequest(app, `/api/articles/${id}`, { method: 'DELETE' });
    assert.equal(deleted.response.status, 200);
    assert.equal(store.getArticle(id), null);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('assets upload and are served back with the recorded mime type', async () => {
  const { store, app, dir } = await setup();
  try {
    const png = await sharp({ create: { width: 40, height: 24, channels: 3, background: '#3d5afe' } }).png().toBuffer();
    const form = new FormData();
    form.append('file', new Blob([png], { type: 'image/png' }), 'swatch.png');
    const uploaded = await app.request('/api/assets', { method: 'POST', body: form });
    assert.equal(uploaded.status, 201);
    const payload = (await uploaded.json()) as any;
    assert.equal(payload.asset.width, 40);
    assert.equal(payload.asset.height, 24);
    assert.equal(payload.asset.mime, 'image/png');

    const served = await app.request(payload.asset.url);
    assert.equal(served.status, 200);
    assert.equal(served.headers.get('content-type'), 'image/png');
    const bytes = Buffer.from(await served.arrayBuffer());
    assert.deepEqual(bytes, png);

    const bad = new FormData();
    bad.append('file', new Blob(['not an image'], { type: 'text/plain' }), 'note.txt');
    const rejected = await app.request('/api/assets', { method: 'POST', body: bad });
    assert.equal(rejected.status, 400);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('pairing, extension payload, formula PNGs and transfer receipt', async () => {
  const { store, app, dir } = await setup();
  try {
    const png = await sharp({ create: { width: 64, height: 32, channels: 3, background: '#17211c' } }).png().toBuffer();
    const form = new FormData();
    form.append('file', new Blob([png], { type: 'image/png' }), 'figure.png');
    const assetJson = (await (await app.request('/api/assets', { method: 'POST', body: form })).json()) as any;
    const assetId = assetJson.asset.id;

    const created = await jsonRequest(app, '/api/articles', {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({
        title: 'Transfer me',
        content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hello' }] }] },
      }),
    });
    const id = created.json.article.id;
    await jsonRequest(app, `/api/articles/${id}`, {
      method: 'PATCH',
      headers: jsonHeaders,
      body: JSON.stringify({
        subtitle: 'With code and math',
        tags: ['math', 'code'],
        content: {
          type: 'doc',
          content: [
            { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'A section' }] },
            {
              type: 'paragraph',
              content: [
                { type: 'text', text: 'Solve ' },
                { type: 'mathInline', attrs: { latex: 'x^2' } },
                { type: 'text', text: ' with care.' },
              ],
            },
            { type: 'codeBlock', attrs: { language: 'javascript' }, content: [{ type: 'text', text: 'const x = 1;\n' }] },
            { type: 'mathBlock', attrs: { latex: 'E = mc^2' } },
            { type: 'imageBlock', attrs: { assetId, alt: 'A dark rectangle', caption: 'Figure one' } },
            { type: 'horizontalRule' },
          ],
        },
      }),
    });

    const unauthorized = await app.request('/api/extension/articles');
    assert.equal(unauthorized.status, 401);

    const preflight = await app.request('/api/extension/articles', {
      method: 'OPTIONS',
      headers: { Origin: 'chrome-extension://abcdef', 'Access-Control-Request-Headers': 'authorization' },
    });
    assert.ok(preflight.status === 204 || preflight.status === 200);
    assert.equal(preflight.headers.get('access-control-allow-origin'), '*');

    const code = await jsonRequest(app, '/api/extension/pairing-code', { method: 'POST' });
    assert.match(code.json.code, /^[A-Z2-9]{6}$/);
    const paired = await jsonRequest(app, '/api/extension/pair', {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ code: code.json.code, label: 'Test extension' }),
    });
    assert.equal(paired.response.status, 200);
    const token = paired.json.token as string;
    assert.ok(token.length > 20);

    const reuse = await jsonRequest(app, '/api/extension/pair', {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ code: code.json.code }),
    });
    assert.equal(reuse.response.status, 400);

    const authHeaders = { Authorization: `Bearer ${token}` };
    const list = await jsonRequest(app, '/api/extension/articles', { headers: authHeaders });
    assert.equal(list.response.status, 200);
    assert.equal(list.json.articles.length, 1);
    assert.equal(list.json.articles[0].title, 'Transfer me');
    assert.equal(list.json.articles[0].ready, true);

    const payloadRes = await app.request(`/api/extension/articles/${id}/payload`, { headers: authHeaders });
    assert.equal(payloadRes.status, 200);
    const payload = (await payloadRes.json()) as any;
    assert.equal(payload.article.title, 'Transfer me');
    assert.equal(payload.assets.length, 1);
    assert.equal(payload.formulas.length, 1);
    assert.equal(payload.formulas[0].latex, 'E = mc^2');
    assert.match(payload.html, /\{\{stet-asset:/);
    assert.match(payload.html, /\{\{stet-formula:/);
    assert.match(payload.html, /x²/);
    assert.match(payload.html, /<pre class="graf graf--pre" data-code-block-mode="1" spellcheck="false" data-code-block-lang="javascript"><code class="markup--code markup--pre-code">const x = 1;/);
    assert.equal(payload.formulas[0].hash.length, 24);
    assert.equal(payload.media.length, 2);
    assert.deepEqual(payload.media.map((item: any) => item.kind), ['formula', 'image']);
    assert.equal(payload.media[1].filename, 'figure.png');
    assert.equal(payload.media[1].alt, 'A dark rectangle');
    assert.equal(payload.media[1].caption, 'Figure one');
    for (const item of payload.media) {
      assert.match(item.token, /^STETMEDIA[A-F0-9]+\d{2}$/);
      assert.ok(payload.placeholderHtml.includes(`<p class="graf graf--p">${item.token}</p>`));
    }
    assert.doesNotMatch(payload.placeholderHtml, /<img /);
    assert.doesNotMatch(payload.placeholderHtml, /\{\{stet-/);

    const formulaRes = await app.request(`/api/extension/formulas/${payload.formulas[0].hash}.png`, { headers: authHeaders });
    assert.equal(formulaRes.status, 200);
    assert.equal(formulaRes.headers.get('content-type'), 'image/png');
    const formulaPng = Buffer.from(await formulaRes.arrayBuffer());
    assert.equal(formulaPng.subarray(1, 4).toString(), 'PNG');

    const formulaNoAuth = await app.request(`/api/extension/formulas/${payload.formulas[0].hash}.png`);
    assert.equal(formulaNoAuth.status, 401);

    const assetRes = await app.request(`/api/extension/assets/${assetId}`, { headers: authHeaders });
    assert.equal(assetRes.status, 200);
    assert.equal(assetRes.headers.get('content-type'), 'image/png');

    const receipt = await jsonRequest(app, '/api/extension/transfer-result', {
      method: 'POST',
      headers: { ...jsonHeaders, ...authHeaders },
      body: JSON.stringify({
        articleId: id,
        mediumDraftUrl: 'https://medium.com/p/abc123/edit',
        transferredVersion: 2,
        warnings: ['One image needs a manual paste.'],
      }),
    });
    assert.equal(receipt.response.status, 200);
    assert.equal(receipt.json.article.mediumDraftUrl, 'https://medium.com/p/abc123/edit');
    assert.equal(receipt.json.article.transferredVersion, 2);
    assert.deepEqual(receipt.json.article.transferWarnings, ['One image needs a manual paste.']);
    assert.ok(receipt.json.article.transferredAt);

    const search = await jsonRequest(app, '/api/articles?status=draft&q=section');
    assert.equal(search.json.articles.length, 1);
    const noMatch = await jsonRequest(app, '/api/articles?status=draft&q=zzzz');
    assert.equal(noMatch.json.articles.length, 0);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('exports produce markdown and self-contained HTML', async () => {
  const { store, app, dir } = await setup();
  try {
    const png = await sharp({ create: { width: 20, height: 20, channels: 3, background: '#ff0000' } }).png().toBuffer();
    const form = new FormData();
    form.append('file', new Blob([png], { type: 'image/png' }), 'red.png');
    const assetId = ((await (await app.request('/api/assets', { method: 'POST', body: form })).json()) as any).asset.id;
    const created = await jsonRequest(app, '/api/articles', {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({
        title: 'Export test',
        subtitle: 'A subtitle',
        content: {
          type: 'doc',
          content: [
            {
              type: 'paragraph',
              content: [{ type: 'text', text: 'Text with ' }, { type: 'text', text: 'bold', marks: [{ type: 'bold' }] }],
            },
            { type: 'blockquote', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Quoted' }] }] },
            { type: 'imageBlock', attrs: { assetId, alt: 'Red square', caption: 'Red' } },
            { type: 'mathBlock', attrs: { latex: 'a^2 + b^2 = c^2' } },
          ],
        },
      }),
    });
    const id = created.json.article.id;

    const md = await app.request(`/api/articles/${id}/export?format=md`);
    assert.equal(md.status, 200);
    const mdText = await md.text();
    assert.match(mdText, /^# Export test/m);
    assert.match(mdText, /\*A subtitle\*/);
    assert.match(mdText, /\*\*bold\*\*/);
    assert.match(mdText, /^> Quoted/m);
    assert.match(mdText, new RegExp(`/api/assets/${assetId}`));
    assert.match(mdText, /a\^2 \+ b\^2 = c\^2/);

    const html = await app.request(`/api/articles/${id}/export?format=html`);
    assert.equal(html.status, 200);
    const htmlText = await html.text();
    assert.match(htmlText, /<title>Export test<\/title>/);
    assert.match(htmlText, /<strong>bold<\/strong>/);
    assert.match(htmlText, /src="data:image\/png;base64,/);
    assert.match(htmlText, /<img src="data:image\/png;base64,[^"]+" alt="a\^2 \+ b\^2 = c\^2"/);

    const json = await app.request(`/api/articles/${id}/export?format=json`);
    const jsonText = (await json.json()) as any;
    assert.equal(jsonText.article.title, 'Export test');
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

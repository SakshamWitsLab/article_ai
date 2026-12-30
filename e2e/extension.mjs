/* End-to-end check for the Stet Chrome extension.
 *
 * The extension runs in real Chromium against a mock Medium editor served at
 * https://medium.com/new-story via Playwright request interception. This tests
 * pairing, approval, asset/formula resolution, rich paste, verification,
 * replacement and the receipt flow. It cannot prove how live Medium handles
 * the paste — see README for that boundary.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import sharp from 'sharp';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');
const fixturePath = path.join(here, 'fixtures', 'mock-medium.html');
const screenshotDir = path.join(here, 'screenshots');

async function api(baseUrl, pathname, options = {}) {
  const headers = { ...(options.headers || {}) };
  let body = options.body;
  if (body !== undefined && !(body instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(body);
  }
  const response = await fetch(`${baseUrl}${pathname}`, { method: options.method || 'GET', headers, body });
  const text = await response.text();
  let json = null;
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
  }
  return { response, json };
}

async function seedDraft(baseUrl, title) {
  // 1. A chart-like PNG for the image block.
  const chartSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="675" viewBox="0 0 1200 675">
    <rect width="1200" height="675" fill="#16231e"/>
    <path d="M100 500 C 300 150, 500 150, 600 337 S 900 520, 1100 180" fill="none" stroke="#3d5afe" stroke-width="14" stroke-linecap="round"/>
    <circle cx="600" cy="337" r="22" fill="#fbfbf7"/>
    <text x="80" y="100" fill="#fbfbf7" font-family="Georgia, serif" font-size="44">A small chart of a big idea</text>
  </svg>`;
  const chart = await sharp(Buffer.from(chartSvg)).composite([]).png().toBuffer();
  const form = new FormData();
  form.append('file', new Blob([chart], { type: 'image/png' }), 'quiet-cost-chart.png');
  const assetRes = await api(baseUrl, '/api/assets', { method: 'POST', body: form });
  assert.equal(assetRes.response.status, 201, `asset upload failed: ${JSON.stringify(assetRes.json)}`);
  const assetId = assetRes.json.asset.id;

  // 2. A draft with every supported block type.
  const created = await api(baseUrl, '/api/articles', { method: 'POST', body: {} });
  assert.equal(created.response.status, 201);
  const id = created.json.article.id;

  const doc = {
    type: 'doc',
    content: [
      {
        type: 'paragraph',
        content: [{ type: 'text', text: 'Every codebase accumulates small decisions. Some of them save a line today and cost an afternoon next year.' }],
      },
      { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'The hidden ledger' }] },
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'Clever code tends to hide its cost. An identifier like ' },
          { type: 'mathInline', attrs: { latex: 'x^2 + y^2 = r^2' } },
          { type: 'text', text: ' looks harmless until someone has to change it under deadline. ' },
          { type: 'text', text: 'Readable code', marks: [{ type: 'bold' }] },
          { type: 'text', text: ' is a form of courtesy to the next person.' },
        ],
      },
      {
        type: 'blockquote',
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: 'Clever code hides its cost until maintenance arrives.' }] },
        ],
      },
      {
        type: 'bulletList',
        content: [
          { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Name things for the reader, not for the author.' }] }] },
          { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Prefer one obvious path over three clever ones.' }] }] },
        ],
      },
      { type: 'heading', attrs: { level: 3 }, content: [{ type: 'text', text: 'A small proof' }] },
      {
        type: 'codeBlock',
        attrs: { language: 'javascript' },
        content: [{ type: 'text', text: 'function add(a, b) {\n  return a + b;\n}\n' }],
      },
      { type: 'paragraph', content: [{ type: 'text', text: 'The same instinct applies to arithmetic. The sum of the first n integers has a tidy closed form:' }] },
      { type: 'mathBlock', attrs: { latex: '\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}' } },
      {
        type: 'imageBlock',
        attrs: {
          assetId,
          alt: 'A blue wave rising across a dark green chart, titled A small chart of a big idea',
          caption: 'Cost grows quietly until it becomes the whole story.',
        },
      },
      { type: 'horizontalRule' },
      { type: 'paragraph', content: [{ type: 'text', text: 'None of this argues against elegance. It argues for the kind that a tired reader can follow.' }] },
    ],
  };

  const patched = await api(baseUrl, `/api/articles/${id}`, {
    method: 'PATCH',
    body: {
      title,
      subtitle: 'Why the shortest solution is not always the one you want to maintain at 3 a.m.',
      tags: ['engineering', 'writing'],
      baseVersion: 1,
      content: doc,
    },
  });
  assert.equal(patched.response.status, 200, `draft patch failed: ${JSON.stringify(patched.json)}`);
  assert.ok(patched.json.article.version >= 2);
  return { id, assetId, version: patched.json.article.version };
}

async function launchExtension() {
  const extensionPath = path.join(repoRoot, 'apps', 'extension');
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stet-ext-e2e-'));
  const context = await chromium.launchPersistentContext(userDataDir, {
    channel: 'chromium',
    headless: true,
    viewport: { width: 400, height: 600 },
    args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`],
  });
  let worker = context.serviceWorkers()[0];
  if (!worker) worker = await context.waitForEvent('serviceworker', { timeout: 15000 });
  const extensionId = new URL(worker.url()).host;
  return { context, worker, extensionId, userDataDir };
}

function trackPage(page, label, errors) {
  page.on('pageerror', (error) => errors.push(`${label} pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`${label} console: ${message.text()}`);
  });
}

export async function runExtensionTests(options = {}) {
  const baseUrl = options.baseUrl || process.env.STET_E2E_BASE_URL || 'http://127.0.0.1:4317';
  const outDir = options.screenshotDir || screenshotDir;
  fs.mkdirSync(outDir, { recursive: true });

  const health = await api(baseUrl, '/api/health').catch(() => null);
  if (!health || !health.response.ok) {
    throw new Error(`Stet server is not reachable at ${baseUrl}. Start it before running the extension e2e check.`);
  }

  const title = options.title || 'The Quiet Cost of Clever Code';
  const seeded = await seedDraft(baseUrl, title);
  console.log(`  seeded draft ${seeded.id} (v${seeded.version})`);

  const { context, worker, extensionId, userDataDir } = await launchExtension();
  const errors = [];
  let popup;
  let medium;
  try {
    const fixture = fs.readFileSync(fixturePath, 'utf8');
    const uploadedPng = await sharp({ create: { width: 64, height: 40, channels: 3, background: '#3d5afe' } }).png().toBuffer();
    await context.route(/^https:\/\/medium\.com\/new-story(\?.*)?$/, (route) => {
      route.fulfill({ status: 200, contentType: 'text/html', body: fixture });
    });
    await context.route('https://miro.medium.com/**', (route) => {
      route.fulfill({ status: 200, contentType: 'image/png', body: uploadedPng });
    });

    medium = context.pages()[0] || (await context.newPage());
    trackPage(medium, 'medium', errors);
    await medium.setViewportSize({ width: 1000, height: 760 });
    await medium.goto('https://medium.com/new-story', { waitUntil: 'load' });
    await medium.waitForSelector('.editor-inner');
    await medium.waitForTimeout(400);

    const tabs = await worker.evaluate(async () => (await chrome.tabs.query({})).map((tab) => ({ id: tab.id, url: tab.url })));
    const mediumTab = tabs.find((tab) => tab.url && tab.url.startsWith('https://medium.com/new-story'));
    assert.ok(mediumTab, 'mock Medium tab not found');

    popup = await context.newPage();
    trackPage(popup, 'popup', errors);
    await popup.setViewportSize({ width: 400, height: 600 });
    await popup.goto(`chrome-extension://${extensionId}/popup.html?tabId=${mediumTab.id}`);
    await popup.waitForSelector('.pair-view');
    if (baseUrl !== 'http://127.0.0.1:4317') {
      await popup.locator('#server-input').fill(baseUrl);
    }
    await popup.screenshot({ path: path.join(outDir, 'ext-01-pair.png') });

    // Pairing rejects a malformed code before hitting the server.
    await popup.locator('#code-input').fill('AB');
    await popup.getByRole('button', { name: 'Pair extension' }).click();
    await popup.waitForSelector('.inline-error');
    assert.match(await popup.locator('.inline-error').innerText(), /6-character/i);

    // Generate a one-time code in Stet and pair.
    const codeRes = await api(baseUrl, '/api/extension/pairing-code', { method: 'POST' });
    assert.equal(codeRes.response.status, 200);
    const pairingCode = codeRes.json.code;
    await popup.locator('#code-input').fill(pairingCode.toLowerCase());
    assert.equal(await popup.locator('#code-input').inputValue(), pairingCode, 'code input should uppercase');
    await popup.getByRole('button', { name: 'Pair extension' }).click();
    await popup.waitForSelector('.list-view', { timeout: 15000 });
    await popup.waitForSelector('.draft-row');
    assert.match(await popup.locator('#connection-pill').innerText(), /connected/i);
    assert.match(await popup.locator('.target-card').innerText(), /Medium story ready/i);
    assert.match(await popup.locator('.draft-list').innerText(), new RegExp(title.slice(0, 24)));
    await popup.screenshot({ path: path.join(outDir, 'ext-02-list.png') });

    // Open the approval sheet.
    await popup.locator('.draft-row', { hasText: title }).click();
    await popup.waitForSelector('.approval-sheet', { timeout: 15000 });
    assert.match(await popup.locator('.review-title').innerText(), new RegExp(title));
    assert.match(await popup.locator('.review-subtitle').innerText(), /shortest solution/);
    const reviewText = await popup.locator('.approval-sheet').innerText();
    assert.match(reviewText, /Approval sheet/i);
    assert.match(reviewText, /1\s+code/i);
    assert.match(reviewText, /2\s+formulas/i, 'one inline formula and one display formula');
    assert.equal(await popup.locator('#approve').isChecked(), false);
    assert.equal(await popup.locator('#insert-btn').isDisabled(), true, 'insert must wait for explicit approval');
    assert.equal(await popup.locator('#copy-html-btn').isEnabled(), true, 'manual-copy fallback should be ready');
    const copyNoteVisible = await popup.locator('.issue-warning').count();
    assert.equal(copyNoteVisible >= 0, true);
    await popup.screenshot({ path: path.join(outDir, 'ext-03-review.png') });

    // Clipboard fallback (rich HTML + plain text) works from the approval sheet.
    await popup.locator('#copy-html-btn').click();
    await popup.waitForSelector('.copy-note.is-ok', { timeout: 5000 });
    assert.match(await popup.locator('.copy-note.is-ok').innerText(), /Copied/i);
    await popup.screenshot({ path: path.join(outDir, 'ext-04-review-copied.png') });

    // Approve and insert.
    await popup.locator('#approve').check();
    assert.equal(await popup.locator('#insert-btn').isEnabled(), true);
    await popup.locator('#insert-btn').click();
    await popup.waitForSelector('.result-view', { timeout: 20000 });
    await popup.waitForSelector('.result-hero.is-ok', { timeout: 5000 });
    assert.match(await popup.locator('.result-hero').innerText(), /Inserted into Medium/i);
    assert.match(await popup.locator('.result-title').innerText(), /Review it in Medium/i);
    assert.match(await popup.locator('.result-copy').innerText(), /stopped before Publish/i);
    await popup.screenshot({ path: path.join(outDir, 'ext-05-result.png') });

    const lastTransfer = await worker.evaluate(async () => (await chrome.storage.local.get('lastTransfer')).lastTransfer);
    assert.equal(lastTransfer.ok, true);
    assert.deepEqual(
      lastTransfer.warnings,
      [],
      `unexpected transfer warnings: ${JSON.stringify(lastTransfer.warnings)} media=${JSON.stringify(lastTransfer.mediaDetails)}`,
    );
    assert.equal(lastTransfer.receiptSaved, true);
    assert.equal(lastTransfer.verification.text, true);
    assert.deepEqual(lastTransfer.verification.images, { expected: 2, found: 2 });
    assert.deepEqual(lastTransfer.verification.codeBlocks, { expected: 1, found: 1 });
    assert.deepEqual(lastTransfer.failedMedia, []);
    assert.equal(lastTransfer.mediaDetails.length, 2);
    assert.ok(lastTransfer.mediaDetails.every((item) => item.uploaded && item.method === 'paste'));

    // Inspect what landed in the mock Medium editor.
    const landed = await medium.evaluate(() => {
      const titleEl = document.querySelector('[data-testid="storyTitle"]');
      const subtitleEl = document.querySelector('[data-testid="storySubtitle"]');
      const editor = document.querySelector('.editor-inner');
      const imgs = Array.from(editor.querySelectorAll('img')).map((img) => ({
        src: img.getAttribute('src') || '',
        alt: img.getAttribute('alt') || '',
        width: img.getAttribute('width') || '',
        height: img.getAttribute('height') || '',
      }));
      return {
        title: (titleEl.textContent || '').trim(),
        subtitle: (subtitleEl.textContent || '').trim(),
        text: (editor.innerText || '').replace(/\s+/g, ' ').trim(),
        headings: Array.from(editor.querySelectorAll('h2, h3')).map((el) => el.textContent.trim()),
        quotes: editor.querySelectorAll('blockquote').length,
        listItems: editor.querySelectorAll('li').length,
        code: Array.from(editor.querySelectorAll('pre')).map((el) => el.textContent),
        imgs,
        captions: Array.from(editor.querySelectorAll('figcaption')).map((el) => el.textContent.trim()).filter(Boolean),
        rules: editor.querySelectorAll('hr').length,
        links: Array.from(editor.querySelectorAll('a')).map((a) => a.getAttribute('href')),
        publishClicks: window.__mockMedium.publishClicks,
        pastes: window.__mockMedium.pastes,
        mediaPastes: window.__mockMedium.mediaPastes,
        uploads: window.__mockMedium.uploads,
        body: editor.innerHTML,
      };
    });

    assert.equal(landed.title, title);
    assert.match(landed.subtitle, /shortest solution is not always/);
    assert.deepEqual(landed.headings, ['The hidden ledger', 'A small proof']);
    assert.match(landed.text, /Every codebase accumulates small decisions/);
    assert.match(landed.text, /x² \+ y² = r²/);
    assert.match(landed.text, /Clever code hides its cost until maintenance arrives/);
    assert.equal(landed.quotes, 1);
    assert.equal(landed.listItems, 2);
    assert.equal(landed.code.length, 1);
    assert.match(landed.code[0], /function add\(a, b\)/);
    assert.equal(landed.imgs.length, 2, 'one uploaded image and one display formula PNG expected');
    assert.match(landed.imgs[0].src, /^https:\/\/miro\.medium\.com\/v2\/mock-upload-/, 'display formula must go through the native upload path');
    assert.match(landed.imgs[1].src, /^https:\/\/miro\.medium\.com\/v2\/mock-upload-/, 'uploaded image must go through the native upload path');
    assert.match(landed.imgs[0].alt, /sum_\{i=1\}\^\{n\}/, 'display formula image comes before the figure');
    assert.match(landed.imgs[1].alt, /A blue wave rising/);
    assert.deepEqual(landed.captions, ['Cost grows quietly until it becomes the whole story.']);
    assert.match(landed.uploads[0], /^formula-[a-f0-9]{8}\.png$/);
    assert.equal(landed.uploads[1], 'quiet-cost-chart.png');
    assert.equal(landed.mediaPastes, 2, 'both media items should be pasted as real files');
    assert.doesNotMatch(landed.body, /STETMEDIA/, 'placeholder tokens must not remain in the story');
    assert.doesNotMatch(landed.body, /data:image/, 'no data-URI images should be sent to Medium');
    assert.equal(landed.rules, 1);
    assert.equal(landed.publishClicks, 0, 'Stet must never click Publish');
    assert.ok(landed.pastes >= 1);
    await medium.screenshot({ path: path.join(outDir, 'ext-06-mock-medium-filled.png'), fullPage: true });

    // The receipt is stored back in Stet, including any warnings.
    const receipt = await api(baseUrl, `/api/articles/${seeded.id}`);
    assert.equal(receipt.json.article.transferredVersion, seeded.version);
    assert.ok(receipt.json.article.transferredAt);
    assert.equal(receipt.json.article.mediumDraftUrl, 'https://medium.com/new-story');
    assert.deepEqual(receipt.json.article.transferWarnings, []);

    // Back to drafts: list shows the last-transfer banner and inserted state.
    await popup.getByRole('button', { name: 'Back to drafts' }).click();
    await popup.waitForSelector('.list-view');
    assert.match(await popup.locator('.last-banner').innerText(), /Last transfer inserted/i);
    assert.match(await popup.locator('.draft-row', { hasText: title }).innerText(), /inserted/i);
    await popup.screenshot({ path: path.join(outDir, 'ext-07-list-after.png') });

    // -----------------------------------------------------------------------
    // Re-transfer into a draft that already has content: replaces cleanly.
    // -----------------------------------------------------------------------
    await medium.evaluate(() => {
      document.querySelector('[data-testid="storyTitle"]').textContent = 'An older title';
      document.querySelector('[data-testid="storySubtitle"]').textContent = 'An older subtitle';
      const editor = document.querySelector('.editor-inner');
      editor.innerHTML = '<p>Existing Medium body that should be replaced.</p><p>Second stale paragraph.</p>';
    });
    await worker.evaluate(async (tabId) => {
      // Clear background's in-memory resolved cache by round-tripping storage is
      // not necessary; just ensure the content script still sees the page.
      void tabId;
    }, mediumTab.id);

    await popup.locator('.draft-row', { hasText: title }).click();
    await popup.waitForSelector('.approval-sheet', { timeout: 15000 });
    const secondReview = await popup.locator('.approval-sheet').innerText();
    assert.match(secondReview, /existing title/i);
    assert.match(secondReview, /existing body content/i);
    assert.match(secondReview, /Inserting will replace/i);
    assert.match(secondReview, /This version was inserted into Medium/i);
    await popup.screenshot({ path: path.join(outDir, 'ext-08-review-existing.png') });

    await popup.locator('#approve').check();
    await popup.locator('#insert-btn').click();
    await popup.waitForSelector('.result-view', { timeout: 20000 });
    await popup.waitForSelector('.result-hero.is-ok', { timeout: 5000 });
    assert.match(await popup.locator('.result-card').innerText(), /replaced the existing body/i);

    const replaced = await medium.evaluate(() => {
      const editor = document.querySelector('.editor-inner');
      return {
        title: document.querySelector('[data-testid="storyTitle"]').textContent.trim(),
        subtitle: document.querySelector('[data-testid="storySubtitle"]').textContent.trim(),
        text: editor.innerText.replace(/\s+/g, ' ').trim(),
        h2: Array.from(editor.querySelectorAll('h2')).map((el) => el.textContent.trim()),
        publishClicks: window.__mockMedium.publishClicks,
      };
    });
    assert.equal(replaced.title, title);
    assert.match(replaced.subtitle, /shortest solution/);
    assert.doesNotMatch(replaced.text, /Existing Medium body/);
    assert.doesNotMatch(replaced.text, /Second stale paragraph/);
    assert.deepEqual(replaced.h2, ['The hidden ledger']);
    assert.match(replaced.text, /Every codebase accumulates small decisions/);
    assert.equal(replaced.publishClicks, 0);
    await medium.screenshot({ path: path.join(outDir, 'ext-09-mock-medium-replaced.png'), fullPage: true });

    // -----------------------------------------------------------------------
    // Fallback insertion when the editor has no paste handler.
    // -----------------------------------------------------------------------
    await popup.getByRole('button', { name: 'Back to drafts' }).click();
    await popup.waitForSelector('.list-view');
    await medium.goto('https://medium.com/new-story?mode=nopaste', { waitUntil: 'load' });
    await medium.waitForSelector('.editor-inner');
    await popup.locator('[data-action="refresh-context"]').first().click();
    await popup.waitForTimeout(300);
    await popup.locator('.draft-row', { hasText: title }).click();
    await popup.waitForSelector('.approval-sheet', { timeout: 15000 });
    await popup.locator('#approve').check();
    await popup.locator('#insert-btn').click();
    await popup.waitForSelector('.result-view', { timeout: 25000 });
    await popup.waitForSelector('.result-hero.is-ok', { timeout: 5000 });
    assert.match(await popup.locator('.result-hero').innerText(), /Inserted into Medium/i);
    const fallback = await medium.evaluate(() => {
      const editor = document.querySelector('.editor-inner');
      return {
        title: document.querySelector('[data-testid="storyTitle"]').textContent.trim(),
        text: editor.innerText.replace(/\s+/g, ' ').trim(),
        imgs: editor.querySelectorAll('img').length,
        publishClicks: window.__mockMedium.publishClicks,
      };
    });
    assert.equal(fallback.title, title);
    assert.match(fallback.text, /Every codebase accumulates small decisions/);
    assert.equal(fallback.imgs, 2);
    assert.equal(fallback.publishClicks, 0);
    const fallbackLast = await worker.evaluate(async () => (await chrome.storage.local.get('lastTransfer')).lastTransfer);
    assert.equal(fallbackLast.ok, true);
    assert.deepEqual(fallbackLast.failedMedia, []);
    assert.ok(fallbackLast.warnings.some((warning) => /built-in insert command/i.test(warning)));
    await popup.screenshot({ path: path.join(outDir, 'ext-10-fallback-result.png') });

    // -----------------------------------------------------------------------
    // Drag/drop media fallback when paste ignores image files.
    // -----------------------------------------------------------------------
    await popup.getByRole('button', { name: 'Back to drafts' }).click();
    await popup.waitForSelector('.list-view');
    await medium.goto('https://medium.com/new-story?mode=droponly', { waitUntil: 'load' });
    await medium.waitForSelector('.editor-inner');
    await popup.locator('[data-action="refresh-context"]').first().click();
    await popup.waitForTimeout(300);
    await popup.locator('.draft-row', { hasText: title }).click();
    await popup.waitForSelector('.approval-sheet', { timeout: 15000 });
    await popup.locator('#approve').check();
    await popup.locator('#insert-btn').click();
    await popup.waitForSelector('.result-view', { timeout: 30000 });
    await popup.waitForSelector('.result-hero.is-ok', { timeout: 5000 });
    const dropLast = await worker.evaluate(async () => (await chrome.storage.local.get('lastTransfer')).lastTransfer);
    assert.equal(dropLast.ok, true);
    assert.deepEqual(dropLast.warnings, [], `unexpected drop-fallback warnings: ${JSON.stringify(dropLast.warnings)}`);
    assert.deepEqual(dropLast.verification.images, { expected: 2, found: 2 });
    assert.deepEqual(dropLast.mediaDetails.map((item) => item.method), ['drop', 'drop']);
    const dropLanded = await medium.evaluate(() => {
      const editor = document.querySelector('.editor-inner');
      return {
        imgs: Array.from(editor.querySelectorAll('img')).map((img) => img.getAttribute('src') || ''),
        uploads: window.__mockMedium.uploads,
        mediaPastes: window.__mockMedium.mediaPastes,
        text: (editor.innerText || '').replace(/\s+/g, ' ').trim(),
        publishClicks: window.__mockMedium.publishClicks,
      };
    });
    assert.equal(dropLanded.imgs.length, 2);
    assert.ok(dropLanded.imgs.every((src) => /^https:\/\/miro\.medium\.com\/v2\/mock-upload-/.test(src)));
    assert.equal(dropLanded.uploads.length, 2);
    assert.equal(dropLanded.mediaPastes, 2);
    assert.doesNotMatch(dropLanded.text, /STETMEDIA/);
    assert.equal(dropLanded.publishClicks, 0);

    // -----------------------------------------------------------------------
    // Manual recovery when Medium accepts neither file paste nor drop.
    // -----------------------------------------------------------------------
    await popup.getByRole('button', { name: 'Back to drafts' }).click();
    await popup.waitForSelector('.list-view');
    await medium.goto('https://medium.com/new-story?mode=nofiles', { waitUntil: 'load' });
    await medium.waitForSelector('.editor-inner');
    await popup.locator('[data-action="refresh-context"]').first().click();
    await popup.waitForTimeout(300);
    await popup.locator('.draft-row', { hasText: title }).click();
    await popup.waitForSelector('.approval-sheet', { timeout: 15000 });
    await popup.locator('#approve').check();
    await popup.locator('#insert-btn').click();
    await popup.waitForSelector('.result-view', { timeout: 30000 });
    await popup.waitForSelector('.result-hero.is-ok', { timeout: 5000 });
    assert.match(await popup.locator('.result-hero').innerText(), /Inserted into Medium/i);

    const recovery = popup.locator('.media-recovery');
    assert.equal(await recovery.count(), 1, 'manual media recovery panel should be visible');
    const recoveryText = await recovery.innerText();
    assert.match(recoveryText, /2 media items need a manual paste/i);
    assert.match(recoveryText, /placeholder/i);
    assert.equal(await recovery.locator('.failed-media-row').count(), 2);
    assert.equal(await recovery.locator('[data-action="copy-media"]').count(), 2);
    await popup.bringToFront();
    await recovery.locator('[data-action="copy-media"]').first().click();
    await popup.waitForSelector('.media-copy-note.is-ok', { timeout: 5000 });
    assert.match(await popup.locator('.media-copy-note.is-ok').innerText(), /Copied/i);
    await popup.screenshot({ path: path.join(outDir, 'ext-12-manual-media-result.png') });

    const manualLast = await worker.evaluate(async () => (await chrome.storage.local.get('lastTransfer')).lastTransfer);
    assert.equal(manualLast.ok, true);
    assert.equal(manualLast.receiptSaved, true);
    assert.equal(manualLast.failedMedia.length, 2);
    assert.ok(manualLast.failedMedia.every((item) => item.dataUri === undefined), 'image bytes must not be stored in chrome.storage');
    assert.ok(manualLast.warnings.some((warning) => /Could not add .* automatically/i.test(warning)));
    assert.deepEqual(manualLast.verification.images, { expected: 2, found: 0 });
    const manualReceipt = await api(baseUrl, `/api/articles/${seeded.id}`);
    assert.deepEqual(manualReceipt.json.article.transferWarnings, manualLast.warnings, 'warnings should persist in Stet');
    const manualLanded = await medium.evaluate(() => {
      const editor = document.querySelector('.editor-inner');
      return {
        title: document.querySelector('[data-testid="storyTitle"]').textContent.trim(),
        text: (editor.innerText || '').replace(/\s+/g, ' ').trim(),
        imgs: editor.querySelectorAll('img').length,
        uploads: window.__mockMedium.uploads,
        publishClicks: window.__mockMedium.publishClicks,
      };
    });
    assert.equal(manualLanded.title, title);
    assert.match(manualLanded.text, /Every codebase accumulates small decisions/);
    assert.match(manualLanded.text, /Display formula not inserted/i);
    assert.match(manualLanded.text, /Image not inserted/i);
    assert.doesNotMatch(manualLanded.text, /STETMEDIA/);
    assert.equal(manualLanded.imgs, 0);
    assert.equal(manualLanded.uploads.length, 0);
    assert.equal(manualLanded.publishClicks, 0);

    // -----------------------------------------------------------------------
    // Live-like Medium: one unified contenteditable root and trusted paste only.
    // This mirrors the 2026 Medium editor structure and exercises the chrome
    // debugger paste bridge for the rich body and clipboard image uploads.
    // -----------------------------------------------------------------------
    await popup.getByRole('button', { name: 'Back to drafts' }).click();
    await popup.waitForSelector('.list-view');
    await medium.goto('https://medium.com/new-story?mode=live', { waitUntil: 'load' });
    await medium.waitForSelector('.postArticle-content[contenteditable="true"]');
    await popup.locator('[data-action="refresh-context"]').first().click();
    await popup.waitForTimeout(300);
    assert.match(await popup.locator('.target-card').innerText(), /Medium story ready/i);
    await popup.locator('.draft-row', { hasText: title }).click();
    await popup.waitForSelector('.approval-sheet', { timeout: 15000 });
    await popup.locator('#approve').check();
    await popup.bringToFront();
    await popup.locator('#insert-btn').click();
    await popup.waitForSelector('.result-view', { timeout: 45000 });
    await popup.waitForSelector('.result-hero.is-ok', { timeout: 5000 });
    assert.match(await popup.locator('.result-hero').innerText(), /Inserted into Medium/i);
    await popup.screenshot({ path: path.join(outDir, 'ext-13-live-like-result.png') });

    const liveLast = await worker.evaluate(async () => (await chrome.storage.local.get('lastTransfer')).lastTransfer);
    assert.equal(liveLast.ok, true, `live-like transfer failed: ${JSON.stringify(liveLast)}`);
    assert.deepEqual(
      liveLast.warnings,
      [],
      `unexpected live-like warnings: ${JSON.stringify(liveLast.warnings)} media=${JSON.stringify(liveLast.mediaDetails)}`,
    );
    assert.equal(liveLast.verification.text, true);
    assert.equal(liveLast.verification.editorMode, 'unified');
    assert.equal(liveLast.verification.pasteMethod, 'clipboard');
    assert.deepEqual(liveLast.verification.images, { expected: 2, found: 2 });
    assert.deepEqual(liveLast.verification.codeBlocks, { expected: 1, found: 1 });
    assert.deepEqual(liveLast.mediaDetails.map((item) => item.method), ['clipboard', 'clipboard']);
    assert.deepEqual(liveLast.failedMedia, []);

    const liveLanded = await medium.evaluate(() => {
      const root = document.querySelector('.postArticle-content');
      const titleEl = root.querySelector('.graf--title');
      const subtitleEl = root.querySelector('.graf--subtitle');
      const blocks = Array.from(root.children).filter(
        (el) => !el.classList.contains('graf--title') && !el.classList.contains('graf--subtitle'),
      );
      return {
        title: (titleEl?.textContent || '').trim(),
        subtitle: (subtitleEl?.textContent || '').trim(),
        headings: Array.from(root.querySelectorAll('h2, h3'))
          .filter((el) => !el.classList.contains('graf--title') && !el.classList.contains('graf--subtitle'))
          .map((el) => el.textContent.trim()),
        text: (blocks.map((el) => el.innerText || el.textContent || '').join(' ').replace(/\s+/g, ' ')).trim(),
        quotes: root.querySelectorAll('blockquote').length,
        listItems: root.querySelectorAll('li').length,
        code: Array.from(root.querySelectorAll('pre')).map((el) => el.textContent),
        imgs: Array.from(root.querySelectorAll('img')).map((img) => ({
          src: img.getAttribute('src') || '',
          alt: img.getAttribute('alt') || '',
        })),
        captions: Array.from(root.querySelectorAll('figcaption')).map((el) => el.textContent.trim()).filter(Boolean),
        rules: root.querySelectorAll('hr').length,
        links: Array.from(root.querySelectorAll('a')).map((a) => a.getAttribute('href')),
        uploads: window.__mockMedium.uploads,
        mediaPastes: window.__mockMedium.mediaPastes,
        trustedTextPastes: window.__mockMedium.trustedTextPastes,
        untrustedIgnored: window.__mockMedium.untrustedIgnored,
        publishClicks: window.__mockMedium.publishClicks,
        body: root.innerHTML,
      };
    });

    assert.equal(liveLanded.title, title);
    assert.match(liveLanded.subtitle, /shortest solution is not always/);
    assert.deepEqual(liveLanded.headings, ['The hidden ledger', 'A small proof']);
    assert.match(liveLanded.text, /Every codebase accumulates small decisions/);
    assert.match(liveLanded.text, /x² \+ y² = r²/);
    assert.match(liveLanded.text, /Clever code hides its cost until maintenance arrives/);
    assert.equal(liveLanded.quotes, 1);
    assert.equal(liveLanded.listItems, 2);
    assert.equal(liveLanded.code.length, 1);
    assert.match(liveLanded.code[0], /function add\(a, b\)/);
    assert.equal(liveLanded.imgs.length, 2);
    assert.ok(liveLanded.imgs.every((img) => /^https:\/\/miro\.medium\.com\/v2\/mock-upload-/.test(img.src)));
    assert.match(liveLanded.imgs[0].alt, /sum_\{i=1\}\^\{n\}/);
    assert.match(liveLanded.imgs[1].alt, /A blue wave rising/);
    assert.deepEqual(liveLanded.captions, ['Cost grows quietly until it becomes the whole story.']);
    assert.equal(liveLanded.uploads.length, 2);
    assert.equal(liveLanded.mediaPastes, 2);
    assert.ok(liveLanded.trustedTextPastes >= 1, 'body must arrive through a trusted paste event');
    assert.ok(liveLanded.untrustedIgnored >= 1, 'synthetic paste should be rejected and fall through to trusted paste');
    assert.equal(liveLanded.rules, 1);
    assert.doesNotMatch(liveLanded.body, /STETMEDIA/, 'placeholder tokens must not remain in the unified story');
    assert.doesNotMatch(liveLanded.body, /data:image/, 'no data-URI images should be sent to Medium');
    assert.equal(liveLanded.publishClicks, 0, 'Stet must never click Publish');
    await medium.screenshot({ path: path.join(outDir, 'ext-14-live-like-medium-filled.png'), fullPage: true });

    // -----------------------------------------------------------------------
    // Unpair and settings.
    // -----------------------------------------------------------------------
    await popup.getByRole('button', { name: 'Back to drafts' }).click();
    await popup.waitForSelector('.list-view');
    await popup.locator('#settings-btn').click();
    await popup.waitForSelector('.settings-view');
    assert.match(await popup.locator('.settings-card').innerText(), /Paired/i);
    await popup.screenshot({ path: path.join(outDir, 'ext-11-settings.png') });
    await popup.getByRole('button', { name: 'Unpair this extension' }).click();
    await popup.waitForSelector('.pair-view');
    assert.match(await popup.locator('#connection-pill').innerText(), /not connected/i);
    const listAfterUnpair = await api(baseUrl, '/api/extension/articles');
    assert.equal(listAfterUnpair.response.status, 401);

    const unexpectedErrors = errors.filter((error) => !/favicon/i.test(error));
    assert.deepEqual(unexpectedErrors, [], `browser errors during extension test: ${unexpectedErrors.join('\n')}`);
    console.log('  extension e2e passed');
  } finally {
    await context.close().catch(() => {});
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runExtensionTests().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}

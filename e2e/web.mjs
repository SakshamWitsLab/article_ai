/* End-to-end check for the Stet writing app.
 *
 * Runs in real Chrome against a fresh production server and exercises the
 * complete writing loop: boot, title/subtitle, rich text, input rules, slash
 * command, code highlighting, math, image upload, tags, inspector, exports,
 * save-conflict recovery, persistence, archive lifecycle and mobile layout.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import sharp from 'sharp';

const here = path.dirname(fileURLToPath(import.meta.url));

const TITLE = 'The Hidden Ledger of Clever Code';
const SUBTITLE = 'A field guide to keeping code readable when deadlines push the other way.';
const COPY_TITLE = `${TITLE} (copy)`;

async function api(baseUrl, pathname, options = {}) {
  const headers = { ...(options.headers || {}) };
  let body = options.body;
  if (body !== undefined) {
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
  return { response, json, text };
}

async function launchBrowser() {
  let lastError;
  for (const channel of ['chrome', 'chromium']) {
    try {
      return await chromium.launch({ channel, headless: true });
    } catch (error) {
      lastError = error;
    }
  }
  throw new Error(`Could not launch Chrome or Chromium. Run "npx playwright install chromium" first. ${lastError?.message ?? ''}`);
}

async function makeChartImage(filePath) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="420" viewBox="0 0 900 420">
    <rect width="900" height="420" fill="#eef0e9"/>
    <g stroke="#16231e" stroke-width="3" fill="none"><path d="M90 80v270h730"/></g>
    <g fill="#c9d3c6">
      <rect x="150" y="235" width="110" height="115"/>
      <rect x="320" y="170" width="110" height="180"/>
      <rect x="490" y="120" width="110" height="230"/>
      <rect x="660" y="70" width="110" height="280"/>
    </g>
    <g fill="#3d5afe">
      <circle cx="205" cy="235" r="9"/>
      <circle cx="375" cy="170" r="9"/>
      <circle cx="545" cy="120" r="9"/>
      <circle cx="715" cy="70" r="9"/>
    </g>
    <text x="90" y="390" font-family="Helvetica, Arial, sans-serif" font-size="22" fill="#16231e">Cost of cleverness over time</text>
  </svg>`;
  await sharp(Buffer.from(svg)).png().toFile(filePath);
}

function trackPage(page, label, errors) {
  page.on('pageerror', (error) => errors.push(`${label} pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`${label} console: ${message.text()}`);
  });
}

async function waitEditorFocus(page) {
  await page.waitForFunction(() => document.activeElement?.classList.contains('ProseMirror'), null, { timeout: 5000 });
}

async function activeClass(page) {
  return page.evaluate(() => document.activeElement?.className ?? '');
}

async function waitSaved(page) {
  await page.waitForFunction(
    () => document.querySelector('.save-status')?.classList.contains('is-saved') === true,
    null,
    { timeout: 10000 },
  );
}

async function downloadExport(page, label) {
  await page.getByRole('button', { name: 'Draft actions' }).click();
  const downloadPromise = page.waitForEvent('download', { timeout: 10000 });
  await page.getByRole('menuitem', { name: label }).click();
  const download = await downloadPromise;
  const filePath = await download.path();
  const content = fs.readFileSync(filePath, 'utf8');
  return { filename: download.suggestedFilename(), content, failure: await download.failure() };
}

async function archiveCurrent(page) {
  await page.getByRole('button', { name: 'Draft actions' }).click();
  await page.getByRole('menuitem', { name: 'Archive draft' }).click();
}

async function waitTitle(page, expected) {
  await page.waitForFunction(
    (value) => {
      const input = document.querySelector('.title-input');
      return input instanceof HTMLTextAreaElement && input.value === value;
    },
    expected,
    { timeout: 8000 },
  );
}

export async function runWebTests(options = {}) {
  const baseUrl = options.baseUrl || process.env.STET_E2E_BASE_URL || 'http://127.0.0.1:4317';
  const outDir = options.screenshotDir || path.join(here, 'screenshots');
  fs.mkdirSync(outDir, { recursive: true });

  const health = await api(baseUrl, '/api/health').catch(() => null);
  if (!health || !health.response.ok) {
    throw new Error(`Stet server is not reachable at ${baseUrl}. Start it before running the web e2e check.`);
  }

  const browser = await launchBrowser();
  const errors = [];
  let context;
  let mobileContext;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stet-web-e2e-'));
  const imagePath = path.join(tmpDir, 'cost-chart.png');
  await makeChartImage(imagePath);

  try {
    context = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
      deviceScaleFactor: 2,
      acceptDownloads: true,
    });
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: baseUrl }).catch(() => {});
    const page = await context.newPage();
    trackPage(page, 'web', errors);

    // ---------------------------------------------------------------------
    // First boot: exactly one empty draft, inspector open on wide screens.
    // ---------------------------------------------------------------------
    const homeResponse = await page.goto(baseUrl, { waitUntil: 'networkidle' });
    assert.equal(homeResponse.status(), 200);
    await page.waitForSelector('.ProseMirror');
    await page.waitForSelector('.title-input');
    assert.equal(await page.locator('.draft-card').count(), 1, 'a fresh desk should contain exactly one draft');
    assert.equal(await page.locator('.draft-card.is-active').count(), 1);
    assert.match(await page.locator('.draft-card.is-active').innerText(), /Untitled draft/);
    assert.equal(await page.locator('.inspector').count(), 1, 'inspector is open on a 1440px screen');
    assert.equal(await page.locator('.save-status').innerText(), 'All changes saved');
    assert.match(await page.locator('.check-badge').innerText(), /1 warning/);
    assert.deepEqual(await page.locator('.issue-warning').allInnerTexts(), [
      'Add a title before sending this draft to Medium.',
    ]);
    assert.equal(await page.locator('.issue-info').count(), 2, 'empty draft has subtitle and body hints');
    const initialIssues = await page.locator('.issue-info').allInnerTexts();
    assert.ok(initialIssues.some((text) => /No subtitle/.test(text)));
    assert.ok(initialIssues.some((text) => /no body content/i.test(text)));
    await page.screenshot({ path: path.join(outDir, 'web-01-empty-desk.png') });

    const listBefore = await api(baseUrl, '/api/articles');
    assert.equal(listBefore.json.articles.length, 1);
    const articleId = listBefore.json.articles[0].id;
    const initialVersion = listBefore.json.articles[0].version;

    // ---------------------------------------------------------------------
    // Title and subtitle: Enter moves through the fields into the editor.
    // ---------------------------------------------------------------------
    await page.locator('.title-input').fill(TITLE);
    await page.waitForSelector('.save-status.is-dirty', { timeout: 2000 });
    await waitSaved(page);
    assert.match(await page.locator('.draft-card.is-active .draft-card-title').innerText(), /Hidden Ledger/);
    assert.equal(await page.title(), `${TITLE} — Stet`);
    assert.match(await page.locator('.check-badge').innerText(), /Ready/);
    assert.equal(await page.locator('.issue-warning').count(), 0);
    assert.equal(await page.locator('.issue-info').count(), 2);

    await page.locator('.title-input').press('Enter');
    assert.match(await activeClass(page), /subtitle-input/);
    await page.locator('.subtitle-input').fill(SUBTITLE);
    await page.waitForSelector('.save-status.is-dirty', { timeout: 2000 });
    await page.locator('.subtitle-input').press('Enter');
    await waitEditorFocus(page);
    await waitSaved(page);
    assert.deepEqual(await page.locator('.issue-info').allInnerTexts(), ['This draft has no body content yet.']);
    const afterHeader = await api(baseUrl, `/api/articles/${articleId}`);
    assert.equal(afterHeader.json.article.title, TITLE);
    assert.equal(afterHeader.json.article.subtitle, SUBTITLE);
    assert.ok(afterHeader.json.article.version > initialVersion);

    // ---------------------------------------------------------------------
    // Rich writing: inline math input rule, heading shortcut, mark shortcuts.
    // ---------------------------------------------------------------------
    await page.keyboard.type(
      'Every codebase accumulates small decisions. Consider $x^2 + y^2 = r^2$ tucked inside a sentence. Clever shortcuts save a line today and cost an afternoon next year.',
    );
    await page.waitForTimeout(200);
    assert.equal(await page.locator('.math-inline-node').count(), 1);
    assert.equal(await page.locator('.math-inline-node').getAttribute('data-latex'), 'x^2 + y^2 = r^2');
    const openingText = await page.locator('.ProseMirror p').first().evaluate((element) => {
      const clone = element.cloneNode(true);
      clone.querySelectorAll('.react-renderer, .katex').forEach((node) => node.remove());
      return clone.textContent ?? '';
    });
    assert.doesNotMatch(openingText, /\$/, 'the input rule must consume both dollar delimiters');
    assert.match(openingText, /Consider\s+tucked inside a sentence\./);

    await page.keyboard.press('Enter');
    await page.keyboard.type('## The hidden ledger');
    await page.keyboard.press('Enter');
    assert.equal(await page.locator('.ProseMirror h2').innerText(), 'The hidden ledger');

    await page.keyboard.type('Clever **code** hides *cost* with `tiny` steps.');
    await page.waitForTimeout(150);
    assert.deepEqual(await page.locator('.ProseMirror strong').allInnerTexts(), ['code']);
    assert.deepEqual(await page.locator('.ProseMirror em').allInnerTexts(), ['cost']);
    assert.deepEqual(await page.locator('.ProseMirror p code').allInnerTexts(), ['tiny']);

    await page.keyboard.press('Enter');
    await page.keyboard.type('Readable code is a form of courtesy.');
    await page.keyboard.press('Home');
    for (let index = 0; index < 8; index += 1) await page.keyboard.press('Shift+ArrowRight');
    await page.waitForSelector('.bubble-menu', { timeout: 3000 });
    assert.equal(await page.evaluate(() => window.getSelection()?.toString()), 'Readable');
    await page.locator('.bubble-menu').getByRole('button', { name: 'Add link' }).click();
    await page.locator('.bubble-input').fill('example.com');
    await page.locator('.bubble-input').press('Enter');
    await page.waitForSelector('.ProseMirror a');
    const link = page.locator('.ProseMirror a').first();
    assert.equal(await link.innerText(), 'Readable');
    assert.equal(await link.getAttribute('href'), 'https://example.com');
    assert.equal(await link.getAttribute('rel'), 'noopener noreferrer nofollow');
    await waitEditorFocus(page);
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await waitEditorFocus(page);

    // ---------------------------------------------------------------------
    // Slash command: opening, filtering, Escape, and Code block insertion.
    // ---------------------------------------------------------------------
    await page.keyboard.type('/');
    await page.waitForSelector('.slash-menu');
    assert.equal(await page.locator('.slash-item').count(), 11, 'slash menu should list all block types');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.slash-menu'));
    await page.keyboard.press('Backspace');
    await page.keyboard.type('/code');
    await page.waitForSelector('.slash-menu');
    assert.equal(await page.locator('.slash-item').count(), 1);
    assert.match(await page.locator('.slash-item').innerText(), /Code block/);
    await page.keyboard.press('Enter');
    await page.waitForSelector('.ProseMirror pre');
    await waitEditorFocus(page);
    assert.equal(await page.locator('.block-select').inputValue(), 'code');
    await page.keyboard.type('function add(a, b) {');
    await page.keyboard.press('Enter');
    await page.keyboard.type('  return a + b;');
    await page.keyboard.press('Enter');
    await page.keyboard.type('}');
    await page.locator('.language-select').selectOption('javascript');
    await page.waitForSelector('.ProseMirror pre .hljs-keyword');
    assert.match(await page.locator('.ProseMirror pre').innerText(), /function add\(a, b\)/);
    assert.ok((await page.locator('.ProseMirror pre .hljs-keyword').count()) >= 2, 'JavaScript highlighting is active');
    await page.keyboard.press('Meta+Enter');
    await page.waitForTimeout(120);
    await waitEditorFocus(page);
    assert.equal(await page.locator('.block-select').inputValue(), 'paragraph');

    // ---------------------------------------------------------------------
    // Display formula through the dialog with a live preview.
    // ---------------------------------------------------------------------
    await page.keyboard.type('That equation is worth showing in full.');
    await page.getByRole('button', { name: 'Insert display formula' }).click();
    await page.waitForSelector('#math-latex');
    assert.equal(await page.locator('.math-placeholder').count(), 1);
    await page.locator('#math-latex').fill('\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}');
    await page.waitForSelector('.math-preview-box .katex');
    assert.match(await page.locator('.math-preview-box').innerText(), /∑/);
    await page.getByRole('button', { name: 'Insert formula', exact: true }).click();
    await page.waitForSelector('.math-block-node');
    await waitEditorFocus(page);
    assert.equal(await page.locator('.math-block-node').getAttribute('data-latex'), '\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}');
    assert.ok((await page.locator('.math-block-node .katex-display').count()) === 1);

    // ---------------------------------------------------------------------
    // Subheading, blockquote (escape with Mod-Shift-B), bulleted list.
    // ---------------------------------------------------------------------
    await page.keyboard.type('### A small proof');
    await page.keyboard.press('Enter');
    assert.equal(await page.locator('.ProseMirror h3').innerText(), 'A small proof');
    await page.locator('.block-select').selectOption('quote');
    await page.waitForTimeout(120);
    await waitEditorFocus(page);
    await page.keyboard.type('Clever code hides its cost until maintenance arrives.');
    assert.equal(await page.locator('.ProseMirror blockquote').innerText(), 'Clever code hides its cost until maintenance arrives.');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Meta+Shift+B');
    await page.waitForTimeout(120);
    await waitEditorFocus(page);
    assert.equal(await page.locator('.block-select').inputValue(), 'paragraph');
    assert.equal(await page.locator('.ProseMirror blockquote').count(), 1, 'leaving the quote must not unwrap it');

    await page.keyboard.type('Two habits keep the ledger honest:');
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name: 'Bulleted list' }).click();
    await page.waitForTimeout(100);
    await waitEditorFocus(page);
    await page.keyboard.type('Name the trade-off explicitly.');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Delete code that no longer pays rent.');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(100);
    assert.deepEqual(await page.locator('.ProseMirror ul li').allInnerTexts(), [
      'Name the trade-off explicitly.',
      'Delete code that no longer pays rent.',
    ]);
    assert.equal(await page.locator('.block-select').inputValue(), 'paragraph');

    // ---------------------------------------------------------------------
    // Image upload through the toolbar, caption, alt text, preflight warning.
    // ---------------------------------------------------------------------
    const chooserPromise = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Insert image' }).click();
    const chooser = await chooserPromise;
    await chooser.setFiles(imagePath);
    await page.waitForSelector('.image-block img', { timeout: 10000 });
    await page.waitForFunction(() => {
      const image = document.querySelector('.image-block img');
      return image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0;
    });
    await page.waitForTimeout(300);
    assert.equal(await page.locator('.image-block').count(), 1);
    assert.equal(await page.locator('.image-block img').getAttribute('alt'), '');
    assert.match(await page.locator('.check-badge').innerText(), /1 warning/);
    assert.match(await page.locator('.issue-warning').innerText(), /Image has no alt text/);
    await page.locator('.image-block').scrollIntoViewIfNeeded();
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(outDir, 'web-04-image-warning.png') });

    await page.locator('.image-caption-input').fill('A small chart of accumulating cost.');
    await page.locator('.image-alt-input').fill('Bar chart showing the cost of clever code rising over time.');
    await page.waitForTimeout(200);
    assert.match(await page.locator('.check-badge').innerText(), /Ready/);
    assert.equal(await page.locator('.issue-warning').count(), 0);
    assert.equal(
      await page.locator('.image-block img').getAttribute('alt'),
      'Bar chart showing the cost of clever code rising over time.',
    );

    // Unsupported file types are rejected with a toast and no new block.
    await page.locator('input[type="file"]').setInputFiles({
      name: 'notes.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('not an image'),
    });
    await page.waitForSelector('.toast-error');
    assert.match(await page.locator('.toast-error').innerText(), /Only PNG, JPEG, WebP or GIF images/);
    await page.locator('.toast-error button').click();
    await page.waitForFunction(() => !document.querySelector('.toast-error'));
    assert.equal(await page.locator('.image-block').count(), 1);

    // ---------------------------------------------------------------------
    // Inline formula: approximate conversion warning, then fix it in place.
    // ---------------------------------------------------------------------
    await page.locator('.ProseMirror').focus();
    await page.keyboard.press('Meta+ArrowDown');
    await page.keyboard.press('Enter');
    await waitEditorFocus(page);
    await page.keyboard.type('A cautionary matrix: ');
    await page.getByRole('button', { name: 'Insert inline formula' }).click();
    await page.waitForSelector('#math-latex');
    await page.locator('#math-latex').fill('\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}');
    await page.waitForSelector('.math-preview-box .katex');
    await page.getByRole('button', { name: 'Insert inline', exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll('.math-inline-node').length === 2);
    await waitEditorFocus(page);
    await page.keyboard.type(' is rarely worth the maintenance.');
    await page.waitForTimeout(200);
    assert.equal(await page.locator('.math-inline-node').count(), 2);
    assert.match(await page.locator('.check-badge').innerText(), /1 warning/);
    assert.match(await page.locator('.issue-warning').innerText(), /can't be fully converted to Unicode/);
    await page.screenshot({ path: path.join(outDir, 'web-06-preflight-warning.png') });

    const matrixMath = page.locator('.math-inline-node').nth(1);
    await matrixMath.locator('.math-render').click();
    await page.waitForSelector('.math-input');
    assert.equal(await page.locator('.math-input').inputValue(), '\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}');
    await page.locator('.math-input').fill('\\alpha + \\beta');
    await page.locator('.math-input').press('Enter');
    await page.waitForFunction(() => !document.querySelector('.math-input'));
    await page.waitForFunction(() => document.querySelectorAll('.math-inline-node')[1]?.getAttribute('data-latex') === '\\alpha + \\beta');
    assert.match(await page.locator('.check-badge').innerText(), /Ready/);
    assert.equal(await page.locator('.issue-warning').count(), 0);

    // ---------------------------------------------------------------------
    // Divider through the slash command and a closing paragraph.
    // ---------------------------------------------------------------------
    await page.locator('.ProseMirror').focus();
    await page.keyboard.press('Meta+ArrowDown');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(80);
    await waitEditorFocus(page);
    await page.keyboard.type('/divider');
    await page.waitForSelector('.slash-menu');
    assert.match(await page.locator('.slash-item').innerText(), /Divider/);
    await page.keyboard.press('Enter');
    await page.waitForSelector('.ProseMirror hr');
    await page.waitForTimeout(120);
    await waitEditorFocus(page);
    await page.keyboard.type('None of this argues against elegance. It argues for the kind that a tired reader can follow.');
    await page.waitForTimeout(150);

    // ---------------------------------------------------------------------
    // Tags, validation, then save and inspect the persisted document.
    // ---------------------------------------------------------------------
    const tagInput = page.locator('.tag-input');
    await tagInput.fill('this-tag-is-far-too-long-to-be-allowed');
    await tagInput.press('Enter');
    await page.waitForSelector('.tag-hint');
    assert.match(await page.locator('.tag-hint').innerText(), /25 characters or fewer/);
    assert.equal(await page.locator('.tag-chip').count(), 0);
    await tagInput.fill('engineering');
    await tagInput.press('Enter');
    await tagInput.fill('writing');
    await tagInput.press('Enter');
    assert.deepEqual(await page.locator('.tag-chip').allInnerTexts(), ['engineering', 'writing']);
    assert.equal(await page.locator('.tag-count').innerText(), '2/5');
    await page.waitForSelector('.save-status.is-dirty, .save-status.is-saving', { timeout: 2000 }).catch(() => {});
    await waitSaved(page);

    const full = await api(baseUrl, `/api/articles/${articleId}`);
    const article = full.json.article;
    assert.equal(article.title, TITLE);
    assert.equal(article.subtitle, SUBTITLE);
    assert.deepEqual(article.tags, ['engineering', 'writing']);
    assert.ok(article.version >= initialVersion + 4, 'autosave persisted the document');
    const blocks = article.content.content;
    assert.deepEqual(
      blocks.map((block) => block.type),
      [
        'paragraph',
        'heading',
        'paragraph',
        'paragraph',
        'codeBlock',
        'paragraph',
        'mathBlock',
        'heading',
        'blockquote',
        'paragraph',
        'bulletList',
        'imageBlock',
        'paragraph',
        'horizontalRule',
        'paragraph',
      ],
    );
    const opening = blocks[0].content;
    assert.deepEqual(
      opening.map((node) => node.type),
      ['text', 'mathInline', 'text'],
    );
    assert.equal(opening[1].attrs.latex, 'x^2 + y^2 = r^2');
    assert.ok(opening.every((node) => node.type === 'mathInline' || !String(node.text ?? '').includes('$')), 'no literal dollar delimiters remain');
    assert.equal(blocks[1].attrs.level, 2);
    assert.equal(blocks[1].content[0].text, 'The hidden ledger');
    const marksParagraph = blocks[2].content;
    assert.ok(marksParagraph.some((node) => node.text === 'code' && node.marks?.some((mark) => mark.type === 'bold')));
    assert.ok(marksParagraph.some((node) => node.text === 'cost' && node.marks?.some((mark) => mark.type === 'italic')));
    assert.ok(marksParagraph.some((node) => node.text === 'tiny' && node.marks?.some((mark) => mark.type === 'code')));
    const linked = blocks[3].content.find((node) => node.text === 'Readable');
    assert.ok(linked?.marks?.some((mark) => mark.type === 'link' && mark.attrs.href === 'https://example.com'));
    assert.equal(blocks[4].attrs.language, 'javascript');
    assert.match(blocks[4].content[0].text, /function add\(a, b\)/);
    assert.equal(blocks[6].attrs.latex, '\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}');
    assert.equal(blocks[7].attrs.level, 3);
    assert.equal(blocks[7].content[0].text, 'A small proof');
    assert.equal(blocks[8].type, 'blockquote');
    assert.equal(blocks[8].content[0].content[0].text, 'Clever code hides its cost until maintenance arrives.');
    assert.equal(blocks[9].content[0].text, 'Two habits keep the ledger honest:');
    assert.equal(blocks[10].content.length, 2);
    const imageNode = blocks[11];
    assert.ok(imageNode.attrs.assetId);
    assert.equal(imageNode.attrs.alt, 'Bar chart showing the cost of clever code rising over time.');
    assert.equal(imageNode.attrs.caption, 'A small chart of accumulating cost.');
    const inlineMathNodes = blocks
      .flatMap((block) => block.content ?? [])
      .filter((node) => node.type === 'mathInline');
    assert.deepEqual(inlineMathNodes.map((node) => node.attrs.latex), ['x^2 + y^2 = r^2', '\\alpha + \\beta']);
    assert.match(blocks[14].content[0].text, /^None of this argues against elegance/);
    assert.doesNotMatch(JSON.stringify(article.content), /\\begin\{pmatrix\}/);

    assert.match(await page.locator('.check-badge').innerText(), /Ready/);
    assert.equal(await page.locator('.issue-warning').count(), 0);
    assert.equal(await page.locator('.issue-info').count(), 0);
    assert.deepEqual(await page.locator('.outline-item').allInnerTexts(), ['The hidden ledger', 'A small proof']);
    const statText = await page.locator('.mini-stats').innerText();
    assert.match(statText, /1 images/);
    assert.match(statText, /1 code/);
    assert.match(statText, /3 formulas/);
    assert.match(await page.locator('.save-status').innerText(), /All changes saved/);
    assert.match(await page.locator('.draft-card.is-active').innerText(), /Hidden Ledger of Clever/);
    assert.match(await page.locator('.draft-card.is-active .draft-card-excerpt').innerText(), /Every codebase accumulates/);

    // Outline navigation scrolls the requested heading into view.
    await page.locator('.editor-scroll').evaluate((element) => {
      element.scrollTop = 0;
    });
    await page.locator('.outline-item', { hasText: 'A small proof' }).click();
    await page.waitForTimeout(900);
    const proofBox = await page.locator('.ProseMirror h3').boundingBox();
    assert.ok(proofBox && proofBox.y > 50 && proofBox.y < 950, `outline jump should reveal the subheading (y=${proofBox?.y})`);
    await page.locator('.outline-item', { hasText: 'The hidden ledger' }).click();
    await page.waitForTimeout(900);
    const ledgerBox = await page.locator('.ProseMirror h2').boundingBox();
    assert.ok(ledgerBox && ledgerBox.y > 50 && ledgerBox.y < 950, `outline jump should reveal the heading (y=${ledgerBox?.y})`);

    // Screenshots of the finished desk.
    await page.locator('.editor-scroll').evaluate((element) => {
      element.scrollTop = 0;
    });
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(outDir, 'web-02-article-top.png') });
    await page.locator('.math-block-node').evaluate((element) => element.scrollIntoView({ block: 'center' }));
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(outDir, 'web-03-math-and-code.png') });
    await page.locator('.image-block').evaluate((element) => element.scrollIntoView({ block: 'center' }));
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(outDir, 'web-05-image-filled.png') });

    // ---------------------------------------------------------------------
    // Pairing code panel.
    // ---------------------------------------------------------------------
    await page.getByRole('button', { name: 'Connect the extension' }).click();
    await page.waitForSelector('.pairing-code-value');
    const pairingCode = await page.locator('.pairing-code-value').innerText();
    assert.match(pairingCode, /^[A-Z0-9]{6}$/);
    const pairingMeta = await page.locator('.pairing-meta').innerText();
    assert.match(pairingMeta, /left · single use/);
    await page.getByRole('button', { name: 'Copy pairing code' }).click();
    await page.waitForTimeout(150);
    if (await page.locator('.pairing-code .icon-button').getAttribute('title')) {
      const clipboard = await page.evaluate(() => navigator.clipboard.readText()).catch(() => '');
      if (clipboard) assert.equal(clipboard, pairingCode);
    }
    await page.getByRole('button', { name: 'Generate a new code' }).click();
    await page.waitForFunction((previous) => {
      const value = document.querySelector('.pairing-code-value')?.textContent?.trim();
      return Boolean(value) && value !== previous;
    }, pairingCode);
    const secondCode = await page.locator('.pairing-code-value').innerText();
    assert.match(secondCode, /^[A-Z0-9]{6}$/);
    assert.notEqual(secondCode, pairingCode);
    const pairingCheck = await api(baseUrl, '/api/extension/pair', {
      method: 'POST',
      body: { code: secondCode, serverUrl: baseUrl },
    });
    assert.equal(pairingCheck.response.status, 200, 'generated code should pair the extension');
    assert.ok(pairingCheck.json.token);

    // ---------------------------------------------------------------------
    // Exports: Markdown, self-contained HTML and JSON backup.
    // ---------------------------------------------------------------------
    const md = await downloadExport(page, 'Export Markdown');
    assert.equal(md.failure, null);
    assert.equal(md.filename, 'the-hidden-ledger-of-clever-code.md');
    assert.match(md.content, new RegExp(`^# ${TITLE}\\n`));
    assert.match(md.content, new RegExp(`\\*${SUBTITLE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\*`));
    assert.match(md.content, /`engineering` `writing`/);
    assert.match(md.content, /^## The hidden ledger$/m);
    assert.match(md.content, /^### A small proof$/m);
    assert.match(md.content, /\*\*code\*\* hides \*cost\* with `tiny` steps\./);
    assert.match(md.content, /\[Readable\]\(https:\/\/example\.com\)/);
    assert.match(md.content, /Consider \$x\^2 \+ y\^2 = r\^2\$ tucked inside a sentence\./);
    assert.match(md.content, /```javascript\nfunction add\(a, b\) \{\n  return a \+ b;\n\}/);
    assert.match(md.content, /\$\$\n\\sum_\{i=1\}\^\{n\} i = \\frac\{n\(n\+1\)\}\{2\}\n\$\$/);
    assert.match(md.content, /^> Clever code hides its cost until maintenance arrives\.$/m);
    assert.match(md.content, /^- Name the trade-off explicitly\.$/m);
    assert.match(md.content, /^- Delete code that no longer pays rent\.$/m);
    assert.match(md.content, /!\[Bar chart showing the cost of clever code rising over time\.\]\(http:\/\/127\.0\.0\.1:\d+\/api\/assets\/[a-z0-9-]+\)\n\n\*A small chart of accumulating cost\.\*/);
    assert.match(md.content, /^---$/m);
    assert.match(md.content, /A cautionary matrix: \$\\alpha \+ \\beta\$ is rarely worth the maintenance\./);
    assert.match(md.content, /None of this argues against elegance\. It argues for the kind that a tired reader can follow\./);

    const html = await downloadExport(page, 'Export HTML');
    assert.equal(html.failure, null);
    assert.equal(html.filename, 'the-hidden-ledger-of-clever-code.html');
    assert.match(html.content, /<!doctype html>/i);
    assert.match(html.content, new RegExp(`<title>${TITLE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}</title>`));
    assert.match(html.content, /<h2>The hidden ledger<\/h2>/);
    assert.match(html.content, /<h3>A small proof<\/h3>/);
    assert.match(html.content, /<blockquote>/);
    assert.match(html.content, /<pre><code class="language-javascript">/);
    assert.match(html.content, /class="math-inline"[^>]*>α \+ β<\/span>/);
    const dataUris = html.content.match(/data:image\/png;base64,/g) ?? [];
    assert.ok(dataUris.length >= 2, 'HTML export should embed the uploaded image and the formula PNG');
    assert.match(html.content, /alt="[^"]*sum_\{i=1\}\^\{n\}/);
    assert.doesNotMatch(html.content, /\{\{stet-/);

    const backup = await downloadExport(page, 'Export JSON');
    assert.equal(backup.failure, null);
    assert.equal(backup.filename, 'the-hidden-ledger-of-clever-code.json');
    const parsedBackup = JSON.parse(backup.content);
    assert.ok(parsedBackup.exportedAt);
    assert.equal(parsedBackup.article.title, TITLE);
    assert.deepEqual(parsedBackup.article.tags, ['engineering', 'writing']);
    assert.equal(parsedBackup.article.content.type, 'doc');
    assert.equal(parsedBackup.article.content.content.length, 15);

    // ---------------------------------------------------------------------
    // Save conflict: an external write lands before debounce, then keep local.
    // ---------------------------------------------------------------------
    const currentBeforeRace = await api(baseUrl, `/api/articles/${articleId}`);
    const racedVersion = currentBeforeRace.json.article.version;
    assert.equal(currentBeforeRace.json.article.title, TITLE);
    let releaseLocalSave;
    const localSaveGate = new Promise((resolve) => {
      releaseLocalSave = resolve;
    });
    let markLocalSaveSeen;
    const localSaveSeen = new Promise((resolve) => {
      markLocalSaveSeen = resolve;
    });
    const articleRoute = `**/api/articles/${articleId}`;
    await page.route(articleRoute, async (route) => {
      if (route.request().method() === 'PATCH') {
        markLocalSaveSeen();
        await localSaveGate;
        await route.continue().catch(() => {});
      } else {
        await route.continue().catch(() => {});
      }
    });
    await page.locator('.ProseMirror').focus();
    await page.keyboard.press('Meta+ArrowDown');
    await page.waitForTimeout(80);
    await page.keyboard.type(' The ledger is the whole point.');
    // Autosave starts after the debounce. Hold its request until another writer
    // has saved a newer version, so the version check is deterministic.
    const saveTimeout = new Promise((_, reject) => {
      setTimeout(() => reject(new Error('Autosave did not start within 5 seconds.')), 5000);
    });
    await Promise.race([localSaveSeen, saveTimeout]);
    const externalDoc = JSON.parse(JSON.stringify(currentBeforeRace.json.article.content));
    externalDoc.content[14] = {
      type: 'paragraph',
      content: [{ type: 'text', text: 'This came from another tab and should not win.' }],
    };
    const externalPatch = await api(baseUrl, `/api/articles/${articleId}`, {
      method: 'PATCH',
      body: {
        title: 'External overwrite',
        subtitle: currentBeforeRace.json.article.subtitle,
        tags: currentBeforeRace.json.article.tags,
        content: externalDoc,
        baseVersion: racedVersion,
      },
    });
    assert.equal(externalPatch.response.status, 200);
    releaseLocalSave();
    await page.waitForSelector('.conflict-banner', { timeout: 5000 });
    await page.unroute(articleRoute);
    assert.match(await page.locator('.conflict-banner').innerText(), /saved somewhere else/);
    assert.match(await page.locator('.save-status').innerText(), /Needs attention/);
    await page.screenshot({ path: path.join(outDir, 'web-07-conflict.png') });

    await page.getByRole('button', { name: 'Keep my edits' }).click();
    await page.waitForFunction(() => !document.querySelector('.conflict-banner'), null, { timeout: 5000 });
    await waitSaved(page);
    const resolved = await api(baseUrl, `/api/articles/${articleId}`);
    assert.equal(resolved.json.article.title, TITLE);
    assert.equal(resolved.json.article.version, racedVersion + 2);
    const resolvedText = resolved.json.article.content.content[14].content[0].text;
    assert.match(resolvedText, /follow\. The ledger is the whole point\.$/);
    assert.doesNotMatch(JSON.stringify(resolved.json.article.content), /should not win/);

    // Reload: everything comes back from the local database.
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('.ProseMirror');
    await page.waitForFunction((title) => {
      const input = document.querySelector('.title-input');
      return input instanceof HTMLTextAreaElement && input.value === title;
    }, TITLE);
    assert.equal(await page.locator('.subtitle-input').inputValue(), SUBTITLE);
    assert.equal(await page.locator('.math-block-node').count(), 1);
    assert.equal(await page.locator('.math-inline-node').count(), 2);
    assert.equal(await page.locator('.image-block').count(), 1);
    assert.equal(await page.locator('.ProseMirror pre').count(), 1);
    assert.equal(await page.locator('.ProseMirror blockquote').count(), 1);
    assert.equal(await page.locator('.ProseMirror hr').count(), 1);
    assert.deepEqual(await page.locator('.tag-chip').allInnerTexts(), ['engineering', 'writing']);
    assert.equal(await page.locator('.save-status').innerText(), 'All changes saved');

    // ---------------------------------------------------------------------
    // Duplicate, search, archive, restore and permanent delete.
    // ---------------------------------------------------------------------
    await page.getByRole('button', { name: 'Draft actions' }).click();
    await page.getByRole('menuitem', { name: 'Duplicate draft' }).click();
    await waitTitle(page, COPY_TITLE);
    await waitSaved(page);
    assert.equal(await page.locator('.draft-card').count(), 2);
    assert.equal(await page.locator('.ProseMirror pre').count(), 1, 'duplicate keeps the document');
    assert.equal(await page.locator('.image-block').count(), 1);
    const listWithCopy = await api(baseUrl, '/api/articles');
    const copySummary = listWithCopy.json.articles.find((item) => item.title === COPY_TITLE);
    assert.ok(copySummary && copySummary.id !== articleId);
    const copyId = copySummary.id;

    const search = page.getByLabel('Search drafts');
    await search.fill('zzzz-no-match');
    await page.waitForFunction(() => document.querySelectorAll('.draft-card').length === 0);
    assert.match(await page.locator('.sidebar-empty').innerText(), /No draft matches/);
    await page.getByRole('button', { name: 'Clear search' }).click();
    await page.waitForFunction(() => document.querySelectorAll('.draft-card').length === 2);

    await archiveCurrent(page);
    await waitTitle(page, TITLE);
    await waitSaved(page);
    assert.equal(await page.locator('.draft-card').count(), 1);
    assert.equal(await page.getByRole('tab', { name: /Archived/ }).locator('.tab-count').innerText(), '1');
    await page.getByRole('tab', { name: /Archived/ }).click();
    await page.waitForSelector('.archived-card');
    assert.match(await page.locator('.archived-card').innerText(), /Hidden Ledger of Clever Code \(copy\)/);
    await page.screenshot({ path: path.join(outDir, 'web-08-archive.png') });
    await page.locator('.archived-card').getByRole('button', { name: 'Restore' }).click();
    await waitTitle(page, COPY_TITLE);
    await waitSaved(page);
    await page.waitForFunction(() => document.querySelectorAll('.draft-card').length === 2);
    assert.equal(await page.getByRole('tab', { name: /Archived/ }).locator('.tab-count').innerText(), '0');
    assert.equal(await page.locator('.archived-card').count(), 0);

    await archiveCurrent(page);
    await waitTitle(page, TITLE);
    await waitSaved(page);
    assert.equal(await page.locator('.draft-card').count(), 1);
    await page.getByRole('tab', { name: /Archived/ }).click();
    await page.waitForSelector('.archived-card');
    await page.getByRole('button', { name: `Delete ${COPY_TITLE} permanently` }).click();
    await page.waitForSelector('.modal');
    assert.match(await page.locator('.modal').innerText(), /Delete this draft permanently\?/);
    await page.getByRole('button', { name: 'Delete permanently' }).click();
    await page.waitForFunction(() => document.querySelectorAll('.archived-card').length === 0);
    assert.equal(await page.getByRole('tab', { name: /Archived/ }).locator('.tab-count').innerText(), '0');
    const afterDelete = await api(baseUrl, '/api/articles');
    assert.equal(afterDelete.json.articles.some((item) => item.id === copyId), false);
    await page.getByRole('tab', { name: /Drafts/ }).click();
    await page.waitForFunction(() => document.querySelectorAll('.draft-card').length === 1);
    assert.match(await page.locator('.draft-card.is-active').innerText(), /Hidden Ledger of Clever Code/);

    // New draft: blank page, autosave, archive and delete it again.
    await page.getByRole('button', { name: 'New draft' }).click();
    await waitTitle(page, '');
    await page.waitForFunction(() => document.activeElement?.classList.contains('title-input'), null, { timeout: 3000 });
    assert.equal(await page.locator('.draft-card').count(), 2);
    await page.locator('.title-input').fill('Scratch note');
    await page.locator('.ProseMirror').click();
    await page.keyboard.type('A throwaway draft.');
    await page.waitForSelector('.save-status.is-dirty, .save-status.is-saving', { timeout: 2000 }).catch(() => {});
    await waitSaved(page);
    assert.equal(await page.locator('.draft-card').count(), 2);
    await archiveCurrent(page);
    await waitTitle(page, TITLE);
    await waitSaved(page);
    await page.waitForSelector('.ProseMirror pre');
    await page.getByRole('tab', { name: /Archived/ }).click();
    await page.waitForSelector('.archived-card');
    assert.match(await page.locator('.archived-card').innerText(), /Scratch note/);
    await page.getByRole('button', { name: 'Delete Scratch note permanently' }).click();
    await page.getByRole('button', { name: 'Delete permanently' }).click();
    await page.waitForFunction(() => document.querySelectorAll('.archived-card').length === 0);
    await page.getByRole('tab', { name: /Drafts/ }).click();
    await page.waitForFunction(() => document.querySelectorAll('.draft-card').length === 1);
    const finalList = await api(baseUrl, '/api/articles');
    assert.deepEqual(
      finalList.json.articles.map((item) => item.title),
      [TITLE],
    );

    // ---------------------------------------------------------------------
    // Image generation: markers, API key and model settings, exhaustion
    // fallback to the next model, and a partial failure that keeps its marker.
    // The mock Gemini server fails gemini-3.1-flash-image with a quota error
    // and blocks prompts containing "unsafe".
    // ---------------------------------------------------------------------
    const inspector = page.locator('.inspector');
    await inspector.locator('.image-key-input').waitFor();
    const defaultImageModels = [
      'gemini-3.1-flash-image',
      'gemini-2.5-flash-image',
      'gemini-3.1-flash-lite-image',
    ];
    const initialImageConfig = (await api(baseUrl, '/api/image-generation/config')).json.config;
    assert.equal(initialImageConfig.apiKey.configured, false);
    assert.deepEqual(initialImageConfig.models.map((model) => model.id), defaultImageModels);
    assert.deepEqual(
      await inspector.locator('.image-model-id').allInnerTexts(),
      defaultImageModels,
      'image models should start in quality-first order',
    );
    assert.match(await inspector.locator('.image-key-status').first().innerText(), /not configured/);

    await inspector.locator('.image-key-input').fill('e2e-key-1234');
    await inspector.getByRole('button', { name: 'Save key' }).click();
    await page.waitForFunction(() =>
      document.querySelector('.image-key-status.is-ready')?.textContent?.includes('••••1234'),
    );
    assert.equal(await inspector.locator('.image-key-input').inputValue(), '');
    assert.doesNotMatch(await inspector.innerText(), /e2e-key-1234/);
    const savedKeyConfig = await api(baseUrl, '/api/image-generation/config');
    assert.equal(savedKeyConfig.json.config.apiKey.source, 'ui');
    assert.equal(JSON.stringify(savedKeyConfig.json).includes('e2e-key-1234'), false, 'the server must not return the full key');

    const imageCountBefore = await page.locator('.image-block').count();
    await page.locator('.ProseMirror').focus();
    await page.keyboard.press('Meta+ArrowDown');
    await page.keyboard.press('Enter');
    await page.keyboard.type('A marked scene: ({[ a red lighthouse at dusk ]}) end.');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Blocked scene: ({[ an unsafe scene ]}) stays.');
    await page.waitForSelector('.tool-generate-button');
    assert.match(await page.locator('.image-marker-strip').innerText(), /2 image markers found/);
    assert.equal(await page.locator('.tool-generate-count').innerText(), '2');
    await waitSaved(page);

    await page.getByRole('button', { name: 'Generate images' }).click();
    await page.waitForFunction(
      (count) => document.querySelectorAll('.image-block').length === count + 1,
      imageCountBefore,
      { timeout: 20000 },
    );
    await page.waitForSelector('.toast-error');
    const imageToast = await page.locator('.toast-error').innerText();
    assert.match(imageToast, /Generated 1 of 2 images/);
    assert.match(imageToast, /unsafe scene/);
    assert.match(await page.locator('.image-marker-strip').innerText(), /1 image marker found/);
    assert.equal(await page.locator('.tool-generate-count').innerText(), '1');
    await page.locator('.toast-error button').click();
    await page.waitForFunction(() => !document.querySelector('.toast'));

    const generatedArticle = (await api(baseUrl, `/api/articles/${finalList.json.articles[0].id}`)).json.article;
    const generatedBlocks = generatedArticle.content.content;
    const generatedImageBlocks = generatedBlocks.filter((block) => block.type === 'imageBlock');
    assert.equal(generatedImageBlocks.length, imageCountBefore + 1);
    const lighthouse = generatedImageBlocks[generatedImageBlocks.length - 1];
    assert.equal(lighthouse.attrs.alt, 'a red lighthouse at dusk');
    assert.equal(lighthouse.attrs.caption, '');
    assert.ok(lighthouse.attrs.assetId);
    const assetResponse = await fetch(`${baseUrl}/api/assets/${lighthouse.attrs.assetId}`);
    assert.equal(assetResponse.status, 200);
    assert.equal(assetResponse.headers.get('content-type'), 'image/png');
    const generatedText = JSON.stringify(generatedArticle.content);
    assert.match(generatedText, /"text":"end\."/);
    assert.match(generatedText, /Blocked scene: \(\{\[ an unsafe scene \]\}\) stays\./);

    await page.waitForSelector('.image-model-row.is-exhausted');
    const exhaustedRow = inspector.locator('.image-model-row.is-exhausted');
    assert.equal(await exhaustedRow.count(), 1, 'only the quota-exhausted model should be marked');
    assert.match(await exhaustedRow.innerText(), /gemini-3\.1-flash-image/);
    assert.match(await exhaustedRow.innerText(), /Exhausted/);
    assert.match(await exhaustedRow.innerText(), /Quota exceeded/);
    const afterGenerationConfig = (await api(baseUrl, '/api/image-generation/config')).json.config;
    assert.equal(afterGenerationConfig.models[0].exhausted, true);
    assert.match(afterGenerationConfig.models[0].exhaustedReason, /Quota exceeded/);
    assert.equal(afterGenerationConfig.models[1].exhausted, false);
    await page.screenshot({ path: path.join(outDir, 'web-12-image-generation.png') });

    await inspector.getByRole('button', { name: 'Reset exhausted' }).click();
    await page.waitForFunction(() => !document.querySelector('.image-model-row.is-exhausted'));
    const resetImageConfig = (await api(baseUrl, '/api/image-generation/config')).json.config;
    assert.ok(resetImageConfig.models.every((model) => !model.exhausted));

    // Reorder, disable a model, save, then restore defaults from the panel.
    await inspector.getByRole('button', { name: 'Move gemini-3.1-flash-lite-image up' }).click();
    await inspector.getByRole('button', { name: 'Move gemini-3.1-flash-lite-image up' }).click();
    assert.deepEqual(await inspector.locator('.image-model-id').allInnerTexts(), [
      'gemini-3.1-flash-lite-image',
      'gemini-3.1-flash-image',
      'gemini-2.5-flash-image',
    ]);
    await inspector.getByLabel('Enable gemini-3.1-flash-lite-image').uncheck();
    await inspector.getByRole('button', { name: 'Save model settings' }).click();
    await page.waitForFunction(() => document.querySelector('.image-panel-notice')?.textContent?.includes('Model order saved'));
    const customImageConfig = (await api(baseUrl, '/api/image-generation/config')).json.config;
    assert.deepEqual(
      customImageConfig.models.map((model) => [model.id, model.enabled]),
      [
        ['gemini-3.1-flash-lite-image', false],
        ['gemini-3.1-flash-image', true],
        ['gemini-2.5-flash-image', true],
      ],
    );

    await inspector.getByRole('button', { name: 'Restore defaults' }).click();
    await page.waitForFunction(() =>
      document.querySelector('.image-panel-notice')?.textContent?.includes('Default model order restored'),
    );
    const restoredImageConfig = (await api(baseUrl, '/api/image-generation/config')).json.config;
    assert.deepEqual(restoredImageConfig.models.map((model) => model.id), defaultImageModels);
    assert.ok(restoredImageConfig.models.every((model) => model.enabled && !model.exhausted));
    assert.deepEqual(await inspector.locator('.image-model-id').allInnerTexts(), defaultImageModels);

    // ---------------------------------------------------------------------
    // Mobile layout: no horizontal overflow, drawers for drafts and details.
    // ---------------------------------------------------------------------
    mobileContext = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
    });
    const mobile = await mobileContext.newPage();
    trackPage(mobile, 'mobile', errors);
    await mobile.goto(baseUrl, { waitUntil: 'networkidle' });
    await mobile.waitForSelector('.ProseMirror');
    await mobile.waitForFunction((title) => document.querySelector('.title-input')?.value === title, TITLE);
    assert.equal(await mobile.locator('.inspector').count(), 0, 'details panel starts closed on mobile');
    assert.equal(await mobile.locator('.sidebar-slot.is-open').count(), 0);
    const overflow = await mobile.evaluate(() => ({
      document: document.documentElement.scrollWidth,
      body: document.body.scrollWidth,
      viewport: window.innerWidth,
    }));
    assert.ok(
      overflow.document <= overflow.viewport + 1 && overflow.body <= overflow.viewport + 1,
      `mobile layout should not scroll horizontally: ${JSON.stringify(overflow)}`,
    );
    await mobile.screenshot({ path: path.join(outDir, 'web-09-mobile-editor.png') });

    await mobile.getByRole('button', { name: 'Open drafts' }).click();
    await mobile.waitForSelector('.sidebar-slot.is-open');
    assert.match(await mobile.locator('.sidebar-slot.is-open').innerText(), /Hidden Ledger of Clever Code/);
    await mobile.waitForTimeout(350);
    await mobile.screenshot({ path: path.join(outDir, 'web-10-mobile-drafts.png') });
    await mobile.locator('.sidebar-backdrop').click({ position: { x: 350, y: 500 } });
    await mobile.waitForFunction(() => !document.querySelector('.sidebar-slot.is-open'));
    await mobile.waitForTimeout(350);

    await mobile.getByRole('button', { name: 'Show draft details' }).click();
    await mobile.waitForSelector('.inspector');
    assert.match(await mobile.locator('.inspector').innerText(), /Draft details/);
    await mobile.waitForTimeout(350);
    await mobile.screenshot({ path: path.join(outDir, 'web-11-mobile-details.png') });
    await mobile.getByRole('button', { name: 'Close details panel' }).click();
    await mobile.waitForFunction(() => !document.querySelector('.inspector'));

    // One 409 response is expected from the deliberate conflict; Chrome logs it.
    const unexpectedErrors = errors.filter(
      (error) => !/Failed to load resource: the server responded with a status of 409 \(Conflict\)/.test(error),
    );
    assert.deepEqual(unexpectedErrors, [], `browser errors during web test:\n${unexpectedErrors.join('\n')}`);
    console.log('  web e2e passed');
  } finally {
    await mobileContext?.close().catch(() => {});
    await context?.close().catch(() => {});
    await browser.close().catch(() => {});
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runWebTests().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}

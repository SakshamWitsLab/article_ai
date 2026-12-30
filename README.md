# Stet

Stet is a local-first writing desk for drafting Medium articles, plus a Chrome extension that carries an approved draft into an open Medium story draft without losing its structure.

Everything you write lives on this computer in SQLite. The web app handles writing, images, formulas, optional Gemini image generation, preflight checks and exports. The extension uses your logged-in Medium browser tab to fill the story editor, then stops. **You review in Medium and publish yourself.**

## Quick start

Requires Node.js 22.13+ (tested on Node 26) and npm.

```bash
npm install
npm run build
npm start
```

Open <http://127.0.0.1:4317>. On first launch Stet creates one blank draft. Your drafts and uploads are stored in `data/` at the repository root.

For development with hot reload:

```bash
npm run dev
# Writing app: http://localhost:5173  (Vite proxies /api to the local server)
# API server:  http://127.0.0.1:4317
```

## Writing in Stet

- **Structured editing** — title, subtitle, headings (H2/H3), paragraphs, bold, italic, strikethrough, inline code, links, blockquotes, bulleted/numbered lists, syntax-highlighted code blocks with a language picker, dividers, images with captions and alt text, inline math and display math.
- **Type or use the toolbar** — the format bar sits above the page; selecting text opens a floating toolbar for marks and links. Press `Enter` in the title to move to the subtitle and again to move into the body.
- **Markdown-style shortcuts** — `## ` / `### ` headings, `**bold**`, `*italic*`, `` `code` ``, lists, `> ` quotes, fenced code blocks, and `$x^2 + y^2 = r^2$` for inline math.
- **Slash menu** — type `/` at the start of an empty line to insert a heading, list, quote, code block, divider, image, inline formula or display formula. Filter by typing; `Enter` inserts, `Esc` closes.
- **Code blocks** — choose the language in the toolbar; `⌘Enter` (Ctrl+Enter) leaves the block.
- **Formulas** — inline formulas are edited in place (click the rendered math). Display formulas open a dialog with live KaTeX preview. A rough Unicode conversion of an inline formula produces a preflight warning and can be fixed in place.
- **Images** — use the image button, paste an image, or drop one onto the page. PNG, JPEG, WebP and GIF up to 15 MB are accepted. Add a caption and alt text in the figure; alt text is required for a clean Medium check.
- **AI image markers** — write `({[ description ]})` inside a paragraph, then click **Generate images** in the toolbar. The description is sent to Gemini and the marker is replaced in place by an image with that description as alt text (caption starts empty). The paragraph splits into before-text → image → after-text, preserving surrounding formatting. Multiple markers generate in reading order; a failed marker stays in the text so you can retry it. Markers are recognized only in top-level paragraphs, not in headings, code blocks, lists or quotes.
- **Image settings** — the **Image generation** panel in Draft details stores the Gemini API key locally (masked, never returned by the server) and lists the three supported models, `gemini-3.1-flash-image`, `gemini-2.5-flash-image` and `gemini-3.1-flash-lite-image`, in quality-first order. Reorder or disable models, save the order, and restore defaults. If a model reports quota exhaustion (429/`RESOURCE_EXHAUSTED`) or is unavailable, Stet automatically falls back to the next enabled model, marks that model **Exhausted**, and remembers the status in SQLite until you click **Reset exhausted**. Safety blocks, invalid keys and transient 5xx errors do not mark a model exhausted. When some markers succeed and others fail, the successful images are saved and the failures are reported in a toast.
- **API key precedence** — the UI-saved key wins, then `STET_GEMINI_API_KEY`, then `GEMINI_API_KEY`, then the `DEFAULT_GEMINI_API_KEY` fallback constant in `apps/server/src/image-generation.ts` (empty by default in this checkout). If all enabled models are exhausted or disabled, generation stops with a clear message instead of trying disabled models.
- **Autosave** — changes save to SQLite 700 ms after you pause, and at least every 2 seconds while you keep typing. The status pill in the top bar shows saved / unsaved / saving / needs attention. If another tab saved a newer version first, Stet shows a conflict banner: **Keep my edits** saves your version over it; **Load latest** reloads the server copy.
- **Sidebar** — New draft, search drafts, switch between Drafts and Archived, restore archived drafts, and permanently delete them after confirmation. The three-dot menu duplicates a draft, exports it, or archives it.
- **Draft details panel** — word count and reading time, tags (up to 5, 25 characters each), clickable outline, Medium preflight check, image generation settings, and the extension pairing panel.
- **Exports** — Markdown (absolute local asset URLs, LaTeX formulas), self-contained HTML (images and formula PNGs embedded as data URIs), and a JSON backup of the draft record.
- **Responsive layout** — at narrower widths the draft list and details panel become slide-over drawers.

## Sending to Medium

### 1. Load the extension (once)

The extension is plain Manifest V3 JavaScript and needs no build step.

1. Open `chrome://extensions`.
2. Turn on **Developer mode**.
3. Click **Load unpacked** and choose the `apps/extension` folder.

After updating the extension files, click **Reload** on the Stet card in `chrome://extensions`, then refresh any open Medium story tab. Version 0.1.1 adds the `debugger` permission that lets Stet send a real clipboard paste to Medium. Chrome shows a small “Stet started debugging this browser” notice while the paste helper is attached; it detaches as soon as the transfer finishes. Close DevTools on the Medium tab before inserting, because Chrome allows only one debugger attachment per tab.

### 2. Pair it with your local Stet

1. In Stet, open the draft you want to send and find **Send to Medium** in the details panel.
2. Click **Connect the extension** to generate a six-character code. It expires after 10 minutes and works once.
3. In Chrome, open a new story draft in Medium (the story editor, not the home feed).
4. Click the Stet extension icon, enter the code, and click **Pair extension**. The default server is `http://127.0.0.1:4317`; the pair screen also accepts another local address if you changed the port.

The extension exchanges the one-time code for a bearer token. Only a hash of the token is stored on the server; the extension keeps its token in `chrome.storage.local`. Unpair from the extension settings screen at any time.

### 3. Insert a draft

1. With the Medium story editor open, click the extension icon and pick a draft.
2. Review the **Approval sheet**: title, subtitle, tags, counts, transfer warnings, and whether the Medium story already has a title or body. If Medium already has content, Stet warns that inserting will replace it.
3. Tick the approval box and click **Insert into Medium**.
4. Stet detects current Medium's unified story editor (`.postArticle-content[contenteditable="true"]`, which contains the title block and body) and selects the whole editor. It first tries a synthetic rich paste; if Medium ignores it, Stet puts the resolved HTML on the clipboard and sends Chrome's real paste shortcut (⌘V / Ctrl+V) through the `debugger` bridge. Title, subtitle, paragraphs, headings, links, lists, blockquotes and Medium-classed code blocks are all delivered in that single trusted paste. Top-level images and display formulas are represented by temporary plain-text placeholders in that paste, then uploaded one at a time by putting the PNG on the clipboard and sending a trusted paste at the placeholder selection. After each upload lands on Medium's image host, Stet removes the placeholder and applies alt text and the image caption when Medium's figure exposes a caption field.
5. Stet verifies the text, code blocks and image counts, stores a receipt (including any warnings) on the draft, and shows the result. If an image or formula cannot be uploaded, its placeholder is replaced with a clear “paste here” note, the result lists it under **media needing a manual paste**, and a **Copy image** button copies the PNG to your clipboard so you can paste it over the placeholder in Medium. Warnings stay visible later in Stet's Draft details panel under **Medium check**.
6. Review the story in Medium yourself. **Stet never clicks Publish, never adds tags in Medium, and never touches payment or distribution controls.** Add tags and publish manually.

For older separate-field editor layouts, Stet still fills title/subtitle fields and pastes the body separately. On simple pages with no paste handler it can fall back to the browser's built-in insert command and notes that in the receipt; it never uses that fallback on the unified live Medium editor, because DOM-only edits there are discarded by Medium's internal model. If automatic insertion does not work on Medium, use **Copy for Medium** on the approval sheet and paste into the Medium editor manually; the rich clipboard content is prepared in advance. That manual HTML copy reliably carries text and code, but live Medium may still strip embedded images and data-URI formulas, so add those individually (right-click an image or rendered formula in Stet and choose **Copy image**, then paste it into Medium).

## What transfers

| Stet block / mark | In the Medium editor |
| --- | --- |
| Title, subtitle | In current Medium, pasted into the unified editor as a Medium title block (`h3.graf--title`) and subtitle block (`h4.graf--subtitle`). Older separate-field layouts still get their own fields filled; fallbacks are noted in the receipt. |
| Paragraphs, H2/H3, bold, italic, strikethrough, inline code, links | Rich HTML with Medium's `graf` / `markup` classes. |
| Blockquotes, bulleted/numbered lists, dividers | Rich HTML with Medium block classes. |
| Code blocks | `<pre class="graf graf--pre" data-code-block-mode="1" data-code-block-lang="…"><code class="markup--code markup--pre-code">`. Syntax colors are handled by Medium; Stet does not depend on them. |
| Display formulas | Rendered on the server with MathJax + sharp to PNGs on a white background, cached on disk by a hash of the formula, and uploaded into Medium as real image files at their placeholder positions. LaTeX is attached as alt text when the editor accepts it; if upload fails, the result offers **Copy image**. |
| Inline formulas | Best-effort LaTeX → Unicode. Anything that cannot be fully converted triggers a warning in Stet and the approval sheet; rewrite it in simpler notation or make it a display formula. |
| Images | Original local files are uploaded into Medium through its image upload path at their placeholder positions, then the caption is written into the figure's caption field when present. Stet warns if the caption could not be confirmed automatically. If upload fails, the result offers **Copy image** and leaves a visible placeholder. |
| Tags | Shown in the approval sheet for reference only; add them in Medium manually. |
| Tables | Not supported. |

## Medium limitations and test boundary

- **Live Medium insertion still needs a real logged-in smoke test.** Medium requires a logged-in session and its editor markup, paste handling and upload events can change at any time. The automated tests run against a mock Medium story editor served at `https://medium.com/new-story` through Playwright request interception. The mock's default modes cover pairing, approval, synthetic paste/file uploads, drag/drop fallback, no-paste fallback, manual media recovery, verification, replacement and the receipt flow. A `mode=live` fixture mimics current Medium's unified `.postArticle-content` editor and rejects untrusted synthetic paste, forcing the real clipboard/debugger path for both body HTML and image uploads. That exercises the mechanism end-to-end in Chromium, but it still cannot prove live Medium's exact server-side editor behavior.
- Synthetic paste/drop file events may be ignored by Medium (the trusted clipboard path is preferred on the unified editor), and Medium upload can time out (Stet waits 30 seconds per item). When that happens Stet does not claim the media landed: it shows warnings, leaves a visible placeholder in the story, and offers **Copy image** buttons so you can paste each image or formula manually. Saved warnings also appear in Stet's Draft details panel. When in doubt, use a throwaway Medium draft first.
- The `debugger` permission is used only to send the paste shortcut (⌘V / Ctrl+V) to the active Medium tab during an approved transfer; Stet detaches immediately afterwards and never reads page data through the debugger. If DevTools is open on that tab, close it and retry. A manual **Copy for Medium** + ⌘V fallback works without the debugger.
- The extension detects Medium's unified editor or older separate title/subtitle/body fields and verifies text, code blocks and image counts after insertion. Image captions are written into the figure's `figcaption` when available; alt text is attached to the uploaded image element but may not be persisted by Medium's internal model, so check alt text in Medium if accessibility matters.
- Display formulas are static white-background PNGs, so they will show as white boxes in Medium's dark mode.
- Inline math only handles notation with a safe Unicode mapping (superscripts, subscripts, Greek letters, simple operators). Complex fractions, matrices and similar expressions warn instead of producing garbled text.
- Medium accepts at most 5 tags of up to 25 characters; Stet enforces and validates this. Titles are capped at 200 characters and subtitles at 300.
- The extension targets Chrome/Chromium desktop (Manifest V3).
- The local server binds only to `127.0.0.1`. Extension routes require a bearer token and allow cross-origin requests because they are called from the `chrome-extension://` origin; they never use cookies.

## Data and backups

By default all local data lives in `data/`:

- `data/stet.sqlite` (+ SQLite WAL files) — drafts, archive state, transfer receipts, hashed extension tokens, and local image-generation settings (API key override, model order/enabled flags, exhaustion status).
- `data/uploads/` — original uploaded images and generated images (stored as normal local assets).
- `data/generated/math/` — cached formula PNGs and size metadata.

For a complete local backup, stop Stet and copy the whole `data/` folder. Markdown and self-contained HTML exports are portable copies of an article; the JSON export contains the draft record but references local asset IDs rather than embedding image binaries.

## Architecture

```
packages/shared   TipTap JSON → transfer model, preflight, Unicode inline math,
                  plain text/outline, image-marker parsing/rewrite, HTML/Markdown
                  renderers and export helpers
apps/server       Hono API on 127.0.0.1, node:sqlite store, sharp asset handling,
                  MathJax formula PNG renderer, Gemini image-generation client
                  with ordered exhaustion fallback, exports, extension auth/routes;
                  serves the built web app outside development
apps/web          React + Vite + TipTap editor, inspector, image settings, dialogs, styles
apps/extension    Manifest V3 extension: popup UI, background service worker,
                  Medium content script, bundled fonts and icons (no build)
e2e               Playwright web suite, extension suite, mock Medium fixture and
                  mock Gemini image server for web e2e
```

Runtime details:

- Content is stored as TipTap JSON; versions increment on every save and writes use an optimistic `baseVersion` check (HTTP 409 on conflict).
- The server uses Node's built-in `node:sqlite` (`DatabaseSync`), Hono, Zod, sharp and mathjax-full. No native SQLite build step is needed.
- The extension fetches assets and formula PNGs on demand from the authenticated extension API. For insertion, the body is pasted with plain placeholder tokens for top-level media. On the unified Medium editor, body HTML and each media PNG are placed on the system clipboard and delivered with a real paste shortcut via Chrome's `debugger` bridge; the content script also tries a synthetic `ClipboardEvent` first, and legacy layouts fall back to synthetic file paste/drag-drop. A no-paste-handler page gets the resolved self-contained HTML via `execCommand('insertHTML')`. The extension never writes `innerHTML` directly on Medium.
- Failed media keeps its PNG only in extension memory long enough for the result view's **Copy image** button; stored transfer receipts omit image bytes to stay within `chrome.storage.local` limits. Warnings are posted to Stet with the receipt and shown in the Draft details panel.
- The extension's manual **Copy for Medium** path is prefetched during review so the copy button responds to a click.
- Image markers are parsed in `@stet/shared` and rewritten on the server after generation. `apps/server/src/image-generation.ts` calls `generateContent` with `responseModalities: ["TEXT", "IMAGE"]`, stores the returned image through the normal asset store, and keeps exhaustion state in SQLite so later runs skip models marked exhausted. Model status is refreshed in the details panel after every generation attempt.

### Main API routes

| Route | Purpose |
| --- | --- |
| `GET /api/health` | Server/version check. |
| `GET/POST /api/articles` | List drafts or archived drafts / create a draft. |
| `GET/PATCH/DELETE /api/articles/:id` | Read, save with `baseVersion`, or permanently delete a draft. |
| `POST /api/articles/:id/duplicate` | Duplicate a draft. |
| `POST /api/articles/:id/archive` / `restore` | Move between drafts and archive. |
| `GET /api/articles/:id/export?format=md\|html\|json` | Download an export. |
| `POST/GET /api/assets[/:id]` | Upload or serve an image (including generated images). |
| `GET/PATCH /api/image-generation/config` | Read or update the masked API key, model order/enabled flags, and exhaustion resets. |
| `POST /api/articles/:id/generate-images` | Rewrite `({[ description ]})` markers in top-level paragraphs into generated images, with ordered fallback. |
| `POST /api/extension/pairing-code` | Create a one-time pairing code. |
| `POST /api/extension/pair` | Exchange a code for a bearer token. |
| `GET /api/extension/articles` | Authenticated list of drafts for the popup. |
| `GET /api/extension/articles/:id/payload` | Resolve a draft into the transfer payload. |
| `GET /api/extension/assets/:id` | Authenticated image bytes. |
| `GET /api/extension/formulas/:file` | Authenticated generated formula PNG. |
| `POST /api/extension/transfer-result` | Store the extension receipt on a draft. |

## Development and tests

```bash
npm run typecheck   # shared + server + web
npm test            # shared tests + server API tests
npm run e2e         # build web, start throwaway server, run web + extension e2e
```

`npm run e2e` builds the web app, starts a temporary production server on a free local port with a temporary data directory, and runs both Playwright suites against it. It does not touch `data/` or your running dev server. Screenshots are written to `e2e/screenshots/` (gitignored).

Prerequisites for e2e:

- Playwright Chromium is required by the extension suite: run `npx playwright install chromium` once.
- The web suite uses installed Google Chrome if available and otherwise falls back to Chromium.
- The extension suite loads the unpacked extension from `apps/extension` in Chromium and serves the mock Medium fixture at `https://medium.com/new-story`; it never opens live Medium. The fixture has modes for file paste, drop-only uploads, no media upload (manual recovery), no paste handler, and `live` (unified editor, trusted-paste-only, clipboard image uploads).
- The web suite starts a local mock Gemini `generateContent` server and points the temporary Stet server at it with `STET_GEMINI_API_BASE`, so image-generation e2e never calls the real Gemini API. The mock exhausts the first model with a 429 and blocks prompts containing `unsafe`, exercising fallback, exhaustion badges, partial failure, marker retention, and settings UI.

Environment variables:

| Variable | Default | Used by |
| --- | --- | --- |
| `PORT` | `4317` | API/production server. |
| `STET_DATA_DIR` | `<repo>/data` | SQLite file, uploads, generated formulas. |
| `STET_GEMINI_API_KEY` | unset | Server-side fallback Gemini API key when no key is saved in the UI. `GEMINI_API_KEY` is also accepted. |
| `STET_GEMINI_API_BASE` | Google `v1beta` endpoint | Override the Gemini API base URL (used by the e2e mock and useful for a local proxy). |
| `NODE_ENV` | unset | `development` disables static web serving on the API port (Vite serves the app instead). |

## Project status

Implemented: local-first writing desk, structured editor with images/formulas/code, marker-driven Gemini image generation with quality-first fallback and exhaustion-aware model settings, autosave with conflict handling, archive/search/duplicate, Markdown/HTML/JSON exports, extension pairing, approval sheet, insertion with native-style media upload, drop and no-paste fallbacks, manual media recovery via Copy image, persisted warnings, receipt, and automated unit, API, web and extension tests.

Deliberately out of scope for now: tables, inline-media embeds (YouTube etc.), collaborative editing, cloud sync, automatic publishing. Live Medium insertion uses the real clipboard paste path in version 0.1.1; do a quick smoke test on a throwaway Medium draft after updating and reloading the extension.

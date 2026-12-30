import { randomBytes, randomInt } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Hono, type Context } from 'hono';
import { cors } from 'hono/cors';
import sharp from 'sharp';
import { z } from 'zod';
import {
  blocksToMarkdown,
  buildTransfer,
  collectImageMarkers,
  escapeHtml,
  extractPlainText,
  preflightArticle,
  renderBlocksHtml,
  replaceImageMarkers,
  type ArticleStatus,
  type ImageReplacement,
  type TipTapDoc,
} from '@stet/shared';
import { FormulaRenderer, formulaHash } from './formulas.ts';
import { ImageConfigError, ImageGeneration } from './image-generation.ts';
import { ConflictError, Store } from './store.ts';

const IMAGE_TYPES: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
};
const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;

const createArticleSchema = z.object({
  title: z.string().optional(),
  subtitle: z.string().optional(),
  content: z.unknown().optional(),
  tags: z.array(z.string()).optional(),
});

const patchArticleSchema = z.object({
  title: z.string().optional(),
  subtitle: z.string().optional(),
  content: z.unknown().optional(),
  tags: z.array(z.string()).optional(),
  status: z.enum(['draft', 'archived']).optional(),
  baseVersion: z.number().int().positive().optional(),
});

const transferResultSchema = z.object({
  articleId: z.string().min(1),
  mediumDraftUrl: z.string().url().nullable().optional(),
  transferredVersion: z.number().int().positive().optional(),
  warnings: z.array(z.string()).optional(),
});

const imageConfigPatchSchema = z.object({
  apiKey: z.string().max(400).optional(),
  clearApiKey: z.boolean().optional(),
  models: z.array(z.object({ id: z.string().min(1), enabled: z.boolean() })).max(20).optional(),
  resetExhausted: z.boolean().optional(),
  resetModels: z.boolean().optional(),
});

const generateImagesSchema = z.object({
  baseVersion: z.number().int().positive().optional(),
});

interface TransferMediaItem {
  token: string;
  kind: 'image' | 'formula';
  assetId?: string;
  hash?: string;
  filename: string;
  mime: string;
  width?: number;
  height?: number;
  alt: string;
  caption: string;
  latex?: string;
}

function errorResponse(c: Context, message: string, status: 400 | 401 | 404 | 409 | 500 | 422, extra: Record<string, unknown> = {}) {
  return c.json({ error: message, ...extra }, status);
}

function binaryResponse(buffer: Buffer, headers: Record<string, string>): Response {
  return new Response(new Uint8Array(buffer), { status: 200, headers });
}

function slugify(value: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return slug || 'untitled';
}

function dataUri(mime: string, buffer: Buffer): string {
  return `data:${mime};base64,${buffer.toString('base64')}`;
}

function fileSafeName(title: string, ext: string): string {
  return `${slugify(title)}.${ext}`;
}

export interface AppOptions {
  store: Store;
  formulas: FormulaRenderer;
  webDist?: string;
  imageGeneration?: ImageGeneration;
}

interface FormulaToken {
  hash: string;
  token: string;
  latex: string;
  width: number;
  height: number;
}

export function createApp(options: AppOptions): Hono {
  const { store, formulas, webDist } = options;
  const imageGeneration = options.imageGeneration ?? new ImageGeneration(store);
  const app = new Hono();

  // The extension talks to the server from a chrome-extension:// origin.
  // Those routes authenticate with a bearer token, never cookies.
  app.use(
    '/api/extension/*',
    cors({
      origin: '*',
      allowHeaders: ['Authorization', 'Content-Type'],
      allowMethods: ['GET', 'POST', 'OPTIONS'],
      maxAge: 600,
    }),
  );

  app.onError((error, c) => {
    console.error(error);
    return errorResponse(c, 'Something went wrong on the local server.', 500);
  });

  app.get('/api/health', (c) => c.json({ ok: true, name: 'stet', version: '0.1.0' }));

  // ---------------------------------------------------------------------------
  // Articles
  // ---------------------------------------------------------------------------

  app.get('/api/articles', (c) => {
    const statusParam = c.req.query('status');
    const status: ArticleStatus = statusParam === 'archived' ? 'archived' : 'draft';
    const q = c.req.query('q') ?? '';
    return c.json({ articles: store.listArticles({ status, q }) });
  });

  app.post('/api/articles', async (c) => {
    const parsed = createArticleSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return errorResponse(c, 'Invalid draft payload.', 400);
    const article = store.createArticle({
      title: parsed.data.title,
      subtitle: parsed.data.subtitle,
      content: parsed.data.content as TipTapDoc | undefined,
      tags: parsed.data.tags,
    });
    return c.json({ article }, 201);
  });

  app.get('/api/articles/:id', (c) => {
    const article = store.getArticle(c.req.param('id'));
    if (!article) return errorResponse(c, 'Draft not found.', 404);
    return c.json({ article });
  });

  app.patch('/api/articles/:id', async (c) => {
    const parsed = patchArticleSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return errorResponse(c, 'Invalid draft payload.', 400);
    try {
      const article = store.updateArticle(c.req.param('id'), {
        ...parsed.data,
        content: parsed.data.content as TipTapDoc | undefined,
      });
      return c.json({ article });
    } catch (error) {
      if (error instanceof ConflictError) {
        return errorResponse(c, error.message, 409, { article: error.current });
      }
      if (error instanceof Error && error.message === 'NOT_FOUND') {
        return errorResponse(c, 'Draft not found.', 404);
      }
      throw error;
    }
  });

  app.post('/api/articles/:id/duplicate', (c) => {
    const article = store.duplicateArticle(c.req.param('id'));
    if (!article) return errorResponse(c, 'Draft not found.', 404);
    return c.json({ article }, 201);
  });

  app.post('/api/articles/:id/archive', (c) => {
    const article = store.archiveArticle(c.req.param('id'));
    if (!article) return errorResponse(c, 'Draft not found.', 404);
    return c.json({ article });
  });

  app.post('/api/articles/:id/restore', (c) => {
    const article = store.restoreArticle(c.req.param('id'));
    if (!article) return errorResponse(c, 'Draft not found.', 404);
    return c.json({ article });
  });

  app.delete('/api/articles/:id', (c) => {
    const existing = store.getArticle(c.req.param('id'));
    if (!existing) return errorResponse(c, 'Draft not found.', 404);
    if (existing.status !== 'archived') {
      return errorResponse(c, 'Move the draft to the archive before deleting it permanently.', 400);
    }
    store.deleteArticle(existing.id);
    return c.json({ ok: true });
  });

  // ---------------------------------------------------------------------------
  // Images
  // ---------------------------------------------------------------------------

  app.post('/api/assets', async (c) => {
    const body = await c.req.parseBody().catch(() => null);
    const file = body?.['file'];
    if (!(file instanceof File)) return errorResponse(c, 'Choose an image file to upload.', 400);
    const ext = IMAGE_TYPES[file.type];
    if (!ext) return errorResponse(c, 'Images must be PNG, JPEG, WebP or GIF.', 400);
    if (file.size > MAX_UPLOAD_BYTES) return errorResponse(c, 'Images must be smaller than 15 MB.', 400);
    const buffer = Buffer.from(await file.arrayBuffer());
    if (buffer.byteLength === 0) return errorResponse(c, 'The image file is empty.', 400);
    let width: number | null = null;
    let height: number | null = null;
    try {
      const meta = await sharp(buffer).metadata();
      width = meta.width ?? null;
      height = meta.height ?? null;
    } catch {
      return errorResponse(c, 'That file could not be read as an image.', 400);
    }
    const asset = store.createAsset({ filename: file.name || `image.${ext}`, mime: file.type, buffer, width, height, ext });
    return c.json({ asset: { ...asset, url: `/api/assets/${asset.id}` } }, 201);
  });

  app.get('/api/assets/:id', (c) => {
    const asset = store.getAsset(c.req.param('id'));
    if (!asset || !fs.existsSync(asset.absolutePath)) return errorResponse(c, 'Image not found.', 404);
    const buffer = fs.readFileSync(asset.absolutePath);
    return binaryResponse(buffer, {
      'Content-Type': asset.mime,
      'Content-Length': String(buffer.byteLength),
      'Cache-Control': 'public, max-age=31536000, immutable',
    });
  });

  // ---------------------------------------------------------------------------
  // Image generation (Gemini image models)
  // ---------------------------------------------------------------------------

  app.get('/api/image-generation/config', (c) => c.json({ config: imageGeneration.getPublicConfig() }));

  app.patch('/api/image-generation/config', async (c) => {
    const parsed = imageConfigPatchSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return errorResponse(c, 'Invalid image generation settings.', 400);
    try {
      const config = imageGeneration.updateConfig(parsed.data);
      return c.json({ config });
    } catch (error) {
      if (error instanceof ImageConfigError) return errorResponse(c, error.message, 400);
      throw error;
    }
  });

  app.post('/api/articles/:id/generate-images', async (c) => {
    const article = store.getArticle(c.req.param('id'));
    if (!article) return errorResponse(c, 'Draft not found.', 404);
    const parsed = generateImagesSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return errorResponse(c, 'Invalid image generation request.', 400);
    const baseVersion = parsed.data.baseVersion;
    if (baseVersion !== undefined && baseVersion !== article.version) {
      return errorResponse(c, 'The draft changed before image generation started. Save and try again.', 409, { article });
    }

    const markers = collectImageMarkers(article.content);
    if (markers.length === 0) {
      return errorResponse(c, 'No image markers found. Write ({[ description ]}) in a paragraph first.', 400);
    }
    if (!imageGeneration.resolveApiKey().key) {
      return errorResponse(c, 'No Gemini API key is configured. Add one in Image generation settings.', 422, {
        code: 'api-key-missing',
        config: imageGeneration.getPublicConfig(),
      });
    }
    if (imageGeneration.getEligibleModels().length === 0) {
      return errorResponse(c, 'All image models are disabled or marked exhausted. Enable one or reset exhausted models in settings.', 422, {
        code: 'no-models',
        config: imageGeneration.getPublicConfig(),
      });
    }

    const replacements: ImageReplacement[] = [];
    const generated: Array<{ description: string; assetId: string; model: string }> = [];
    const failed: Array<Record<string, unknown>> = [];
    let globalError: string | null = null;

    for (const marker of markers) {
      if (globalError) {
        failed.push({ description: marker.description, error: globalError, kind: 'config', attempts: [] });
        continue;
      }
      const result = await imageGeneration.generateImage(marker.description);
      if (result.ok) {
        replacements.push({
          paragraphIndex: marker.paragraphIndex,
          markerIndex: marker.markerIndex,
          assetId: result.asset.id,
          alt: marker.description,
          caption: '',
        });
        generated.push({ description: marker.description, assetId: result.asset.id, model: result.model });
      } else {
        failed.push({ description: marker.description, error: result.error, kind: result.kind, attempts: result.attempts });
        if (result.kind === 'auth' || result.kind === 'config' || result.kind === 'exhausted') {
          globalError = result.error;
        }
      }
    }

    let updated = article;
    if (replacements.length > 0) {
      const nextContent = replaceImageMarkers(article.content, replacements);
      try {
        updated = store.updateArticle(article.id, { content: nextContent, baseVersion: article.version });
      } catch (error) {
        if (error instanceof ConflictError) {
          return errorResponse(c, 'The draft changed while images were being generated. Reload it and try again.', 409, {
            article: error.current,
            config: imageGeneration.getPublicConfig(),
            generated,
            failed,
          });
        }
        throw error;
      }
    }

    return c.json({
      article: updated,
      generated,
      failed,
      markersFound: markers.length,
      config: imageGeneration.getPublicConfig(),
    });
  });

  // ---------------------------------------------------------------------------
  // Exports
  // ---------------------------------------------------------------------------

  app.get('/api/articles/:id/export', async (c) => {
    const article = store.getArticle(c.req.param('id'));
    if (!article) return errorResponse(c, 'Draft not found.', 404);
    const format = c.req.query('format') ?? 'md';
    const transfer = buildTransfer(article.content);

    if (format === 'json') {
      const payload = JSON.stringify({ exportedAt: new Date().toISOString(), article }, null, 2);
      return c.body(payload, 200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="${fileSafeName(article.title || 'untitled', 'json')}"`,
      });
    }

    if (format === 'md') {
      const origin = new URL(c.req.url).origin;
      const markdown = blocksToMarkdown(transfer.blocks, { imageSrc: (id) => `${origin}/api/assets/${id}` });
      const lines = [`# ${article.title || 'Untitled draft'}`];
      if (article.subtitle) lines.push('', `*${article.subtitle}*`);
      if (article.tags.length) lines.push('', article.tags.map((tag) => `\`${tag}\``).join(' '));
      lines.push('', markdown, '');
      return c.body(lines.join('\n'), 200, {
        'Content-Type': 'text/markdown; charset=utf-8',
        'Content-Disposition': `attachment; filename="${fileSafeName(article.title || 'untitled', 'md')}"`,
      });
    }

    if (format === 'html') {
      const assetCache = new Map<string, string>();
      const imageSrc = (assetId: string): string => {
        if (assetCache.has(assetId)) return assetCache.get(assetId)!;
        const asset = store.getAsset(assetId);
        let value = '';
        if (asset && fs.existsSync(asset.absolutePath)) {
          value = dataUri(asset.mime, fs.readFileSync(asset.absolutePath));
        }
        assetCache.set(assetId, value);
        return value;
      };
      const formulaCache = new Map<string, { src: string; width: number; height: number } | null>();
      for (const block of transfer.blocks) {
        if (block.type !== 'mathBlock') continue;
        const result = await formulas.get(block.latex);
        formulaCache.set(block.latex, result.ok ? { src: dataUri('image/png', result.png), width: result.width, height: result.height } : null);
      }
      const bodyHtml = renderBlocksHtml(transfer.blocks, {
        imageSrc,
        mathImage: (latex) => formulaCache.get(latex) ?? null,
      });
      const html = exportHtmlDocument(article.title, article.subtitle, bodyHtml);
      return c.body(html, 200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Disposition': `attachment; filename="${fileSafeName(article.title || 'untitled', 'html')}"`,
      });
    }

    return errorResponse(c, 'Unsupported export format. Use md, html or json.', 400);
  });

  // ---------------------------------------------------------------------------
  // Extension pairing + authenticated extension API
  // ---------------------------------------------------------------------------

  const pairingCodes = new Map<string, { expiresAt: number }>();
  const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

  app.post('/api/extension/pairing-code', (c) => {
    const now = Date.now();
    for (const [code, meta] of pairingCodes) {
      if (meta.expiresAt <= now) pairingCodes.delete(code);
    }
    let code = '';
    do {
      code = Array.from({ length: 6 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');
    } while (pairingCodes.has(code));
    const expiresAt = now + 10 * 60 * 1000;
    pairingCodes.set(code, { expiresAt });
    return c.json({ code, expiresAt: new Date(expiresAt).toISOString() });
  });

  app.post('/api/extension/pair', async (c) => {
    const parsed = z.object({ code: z.string().min(1), label: z.string().optional() }).safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return errorResponse(c, 'Enter the pairing code from Stet.', 400);
    const code = parsed.data.code.trim().toUpperCase();
    const entry = pairingCodes.get(code);
    if (!entry || entry.expiresAt <= Date.now()) {
      pairingCodes.delete(code);
      return errorResponse(c, 'That pairing code is invalid or has expired. Generate a new one in Stet.', 400);
    }
    pairingCodes.delete(code);
    const token = randomBytes(24).toString('hex');
    store.addToken(token, parsed.data.label ?? 'Browser extension');
    return c.json({ token, server: 'Stet' });
  });

  const auth = (authorization: string | undefined): boolean => {
    const token = (authorization ?? '').replace(/^Bearer\s+/i, '').trim();
    return token.length > 0 && store.hasToken(token);
  };

  app.get('/api/extension/articles', (c) => {
    if (!auth(c.req.header('authorization'))) return errorResponse(c, 'Pair the extension with Stet first.', 401);
    const articles = store.listArticles({ status: 'draft' }).map((summary) => {
      const full = store.getArticle(summary.id);
      if (!full) return { ...summary, ready: false, warningCount: 0 };
      const check = preflightArticle({ title: full.title, subtitle: full.subtitle, tags: full.tags, content: full.content });
      return {
        ...summary,
        ready: check.ready,
        warningCount: check.issues.filter((issue) => issue.severity === 'warning').length,
      };
    });
    return c.json({ articles });
  });

  app.get('/api/extension/articles/:id/payload', async (c) => {
    if (!auth(c.req.header('authorization'))) return errorResponse(c, 'Pair the extension with Stet first.', 401);
    const article = store.getArticle(c.req.param('id'));
    if (!article) return errorResponse(c, 'Draft not found.', 404);

    const transfer = buildTransfer(article.content);
    const preflight = preflightArticle({ title: article.title, subtitle: article.subtitle, tags: article.tags, content: article.content });
    const issues = [...preflight.issues];

    const assets: Array<{ id: string; token: string; filename: string; mime: string; size: number }> = [];
    const assetById = new Map<string, { id: string; filename: string; mime: string }>();
    const seenAssets = new Set<string>();
    const missingAssets = new Set<string>();

    const formulasOut: FormulaToken[] = [];
    const formulaByLatex = new Map<string, FormulaToken>();
    const failedLatex = new Map<string, string>();

    for (const block of transfer.blocks) {
      if (block.type === 'image') {
        if (seenAssets.has(block.assetId)) continue;
        seenAssets.add(block.assetId);
        const asset = store.getAsset(block.assetId);
        if (!asset || !fs.existsSync(asset.absolutePath)) {
          missingAssets.add(block.assetId);
          issues.push({ severity: 'warning', code: 'image-file-missing', message: 'An image file is missing from local storage. Re-upload the image before transferring.' });
          continue;
        }
        assetById.set(asset.id, { id: asset.id, filename: asset.filename, mime: asset.mime });
        assets.push({ id: asset.id, token: `{{stet-asset:${asset.id}}}`, filename: asset.filename, mime: asset.mime, size: asset.size });
      } else if (block.type === 'mathBlock') {
        if (formulaByLatex.has(block.latex) || failedLatex.has(block.latex)) continue;
        const result = await formulas.get(block.latex);
        if (!result.ok) {
          failedLatex.set(block.latex, result.error);
          issues.push({ severity: 'warning', code: 'formula-invalid', message: `A display formula could not be rendered: ${result.error}` });
          continue;
        }
        const token = `{{stet-formula:${result.hash}}}`;
        const entry: FormulaToken = { hash: result.hash, token, latex: block.latex, width: result.width, height: result.height };
        formulaByLatex.set(block.latex, entry);
        formulasOut.push(entry);
      }
    }

    const media: TransferMediaItem[] = [];
    const mediaByBlockIndex = new Map<number, TransferMediaItem>();
    const nonce = randomBytes(3).toString('hex').toUpperCase();
    let mediaSequence = 0;
    const nextPlaceholderToken = () => `STETMEDIA${nonce}${String(++mediaSequence).padStart(2, '0')}`;

    transfer.blocks.forEach((block, index) => {
      if (block.type === 'image') {
        const asset = assetById.get(block.assetId);
        if (!asset || missingAssets.has(block.assetId)) return;
        const item: TransferMediaItem = {
          token: nextPlaceholderToken(),
          kind: 'image',
          assetId: asset.id,
          filename: asset.filename,
          mime: asset.mime,
          alt: block.alt,
          caption: block.caption,
        };
        media.push(item);
        mediaByBlockIndex.set(index, item);
      } else if (block.type === 'mathBlock') {
        const entry = formulaByLatex.get(block.latex);
        if (!entry) return;
        const item: TransferMediaItem = {
          token: nextPlaceholderToken(),
          kind: 'formula',
          hash: entry.hash,
          filename: `formula-${entry.hash.slice(0, 8)}.png`,
          mime: 'image/png',
          width: entry.width,
          height: entry.height,
          alt: block.latex,
          caption: '',
          latex: block.latex,
        };
        media.push(item);
        mediaByBlockIndex.set(index, item);
      }
    });

    const renderOptions = {
      imageSrc: (assetId: string) => (missingAssets.has(assetId) ? '' : `{{stet-asset:${assetId}}}`),
      mathImage: (latex: string) => {
        const entry = formulaByLatex.get(latex);
        return entry ? { src: entry.token, width: entry.width, height: entry.height } : null;
      },
      mediumClasses: true,
    };

    // `html` is the self-contained rich HTML used by manual copy and the
    // no-paste-handler fallback. `placeholderHtml` keeps top-level images and
    // display formulas as plain text tokens so the extension can upload each
    // real file through Medium's own editor instead of relying on data URIs.
    const html = renderBlocksHtml(transfer.blocks, renderOptions);
    const placeholderHtml = renderBlocksHtml(transfer.blocks, {
      ...renderOptions,
      mediaPlaceholder: (_kind, blockIndex) => mediaByBlockIndex.get(blockIndex)?.token ?? null,
    });

    return c.json({
      article: {
        id: article.id,
        title: article.title,
        subtitle: article.subtitle,
        tags: article.tags,
        version: article.version,
        updatedAt: article.updatedAt,
        mediumDraftUrl: article.mediumDraftUrl,
        transferredAt: article.transferredAt,
        transferredVersion: article.transferredVersion,
        transferWarnings: article.transferWarnings,
      },
      blocks: transfer.blocks,
      issues,
      stats: transfer.stats,
      html,
      placeholderHtml,
      plainText: extractPlainText(article.content),
      assets,
      formulas: formulasOut,
      media,
      generatedAt: new Date().toISOString(),
    });
  });

  app.get('/api/extension/assets/:id', (c) => {
    if (!auth(c.req.header('authorization'))) return errorResponse(c, 'Pair the extension with Stet first.', 401);
    const asset = store.getAsset(c.req.param('id'));
    if (!asset || !fs.existsSync(asset.absolutePath)) return errorResponse(c, 'Image not found.', 404);
    const buffer = fs.readFileSync(asset.absolutePath);
    return binaryResponse(buffer, {
      'Content-Type': asset.mime,
      'Content-Length': String(buffer.byteLength),
      'Cache-Control': 'no-store',
    });
  });

  app.get('/api/extension/formulas/:file', (c) => {
    if (!auth(c.req.header('authorization'))) return errorResponse(c, 'Pair the extension with Stet first.', 401);
    const file = c.req.param('file') ?? '';
    const hash = file.endsWith('.png') ? file.slice(0, -4) : file;
    if (!/^[a-f0-9]{24}$/.test(hash)) return errorResponse(c, 'Formula image not found. Prepare the draft again.', 404);
    const cached = formulas.getCached(hash);
    if (!cached) return errorResponse(c, 'Formula image not found. Prepare the draft again.', 404);
    return binaryResponse(cached.png, {
      'Content-Type': 'image/png',
      'Content-Length': String(cached.png.byteLength),
      'Cache-Control': 'no-store',
    });
  });

  app.post('/api/extension/transfer-result', async (c) => {
    if (!auth(c.req.header('authorization'))) return errorResponse(c, 'Pair the extension with Stet first.', 401);
    const parsed = transferResultSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return errorResponse(c, 'Invalid transfer result.', 400);
    const article = store.recordTransfer(parsed.data.articleId, {
      mediumDraftUrl: parsed.data.mediumDraftUrl ?? null,
      transferredVersion: parsed.data.transferredVersion,
      warnings: parsed.data.warnings,
    });
    if (!article) return errorResponse(c, 'Draft not found.', 404);
    return c.json({ article });
  });

  // Expose the formula hash helper for tests/tools that need deterministic URLs.
  app.get('/api/formulas/hash', (c) => {
    const latex = c.req.query('latex') ?? '';
    return c.json({ hash: formulaHash(latex) });
  });

  // ---------------------------------------------------------------------------
  // Built web app (production)
  // ---------------------------------------------------------------------------

  if (webDist && fs.existsSync(path.join(webDist, 'index.html'))) {
    const MIME: Record<string, string> = {
      '.html': 'text/html; charset=utf-8',
      '.js': 'text/javascript; charset=utf-8',
      '.css': 'text/css; charset=utf-8',
      '.json': 'application/json; charset=utf-8',
      '.svg': 'image/svg+xml',
      '.png': 'image/png',
      '.jpg': 'image/jpeg',
      '.woff2': 'font/woff2',
      '.woff': 'font/woff',
      '.ico': 'image/x-icon',
    };
    app.get('*', (c) => {
      const pathname = decodeURIComponent(new URL(c.req.url).pathname);
      if (pathname.startsWith('/api/')) return errorResponse(c, 'Not found.', 404);
      const normalized = path.normalize(pathname).replace(/^(\.\.[/\\])+/, '');
      let filePath = path.join(webDist, normalized);
      if (!filePath.startsWith(webDist)) return errorResponse(c, 'Not found.', 404);
      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        filePath = path.join(webDist, 'index.html');
      }
      const ext = path.extname(filePath);
      const content = fs.readFileSync(filePath);
      return c.body(content, 200, {
        'Content-Type': MIME[ext] ?? 'application/octet-stream',
        'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=31536000, immutable',
      });
    });
  }

  return app;
}

function exportHtmlDocument(title: string, subtitle: string, bodyHtml: string): string {
  const safeTitle = escapeHtml(title || 'Untitled draft');
  const sub = subtitle.trim() ? `<p class="subtitle">${escapeHtml(subtitle)}</p>` : '';
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${safeTitle}</title>
<style>
  :root { color-scheme: light; }
  body { margin: 0; background: #f4f5f0; color: #17211c; font-family: Georgia, 'Times New Roman', serif; }
  article { box-sizing: border-box; max-width: 740px; margin: 48px auto; padding: 56px 48px; background: #fff; }
  h1 { font-size: 2.6rem; line-height: 1.12; letter-spacing: -0.02em; margin: 0 0 12px; }
  .subtitle { font-size: 1.25rem; color: #55615a; margin: 0 0 40px; font-style: italic; }
  p, li { font-size: 1.15rem; line-height: 1.7; }
  h2 { font-size: 1.75rem; line-height: 1.25; margin-top: 2.4em; }
  h3 { font-size: 1.35rem; line-height: 1.3; margin-top: 2em; }
  a { color: #1f47d6; }
  blockquote { margin: 1.6em 0; padding-left: 1.2em; border-left: 3px solid #17211c; font-style: italic; }
  pre { background: #17211c; color: #f4f5f0; padding: 20px 22px; overflow-x: auto; border-radius: 6px; font-size: 0.9rem; line-height: 1.6; }
  code { font-family: 'SFMono-Regular', Consolas, monospace; font-size: 0.9em; }
  :not(pre) > code { background: #eef0ea; padding: 0.12em 0.35em; border-radius: 4px; }
  figure { margin: 2em 0; text-align: center; }
  figure img { max-width: 100%; height: auto; }
  figcaption { margin-top: 10px; color: #647069; font-family: system-ui, sans-serif; font-size: 0.9rem; }
  .math-block img { background: #fff; }
  .math-inline { font-family: Georgia, serif; white-space: nowrap; }
  hr { border: 0; border-top: 1px solid #d8dcd3; margin: 2.4em auto; width: 40%; }
  @media print { body { background: #fff; } article { margin: 0 auto; padding: 24px; } }
</style>
</head>
<body>
<article>
<h1>${safeTitle}</h1>
${sub}
${bodyHtml}
</article>
</body>
</html>`;
}

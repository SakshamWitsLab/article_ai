import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  countWords,
  extractPlainText,
  makeExcerpt,
  normalizeDoc,
  readingTime,
  type ArticleRecord,
  type ArticleStatus,
  type ArticleSummary,
  type TipTapDoc,
} from '@stet/shared';

interface ArticleRow {
  id: string;
  title: string;
  subtitle: string;
  content: string;
  plain_text: string;
  word_count: number;
  tags: string;
  status: string;
  version: number;
  created_at: string;
  updated_at: string;
  medium_draft_url: string | null;
  transferred_at: string | null;
  transferred_version: number | null;
  transfer_warnings: string | null;
}

interface AssetRow {
  id: string;
  filename: string;
  mime: string;
  size: number;
  width: number | null;
  height: number | null;
  path: string;
  created_at: string;
}

export interface AssetRecord {
  id: string;
  filename: string;
  mime: string;
  size: number;
  width: number | null;
  height: number | null;
  createdAt: string;
}

export class ConflictError extends Error {
  constructor(public current: ArticleRecord) {
    super('The draft was changed in another tab.');
    this.name = 'ConflictError';
  }
}

export interface ArticlePatch {
  title?: string;
  subtitle?: string;
  content?: TipTapDoc;
  tags?: string[];
  status?: ArticleStatus;
  baseVersion?: number;
}

function parseTags(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((tag): tag is string => typeof tag === 'string') : [];
  } catch {
    return [];
  }
}

function parseContent(raw: string): TipTapDoc {
  try {
    return normalizeDoc(JSON.parse(raw));
  } catch {
    return normalizeDoc(null);
  }
}

function parseWarnings(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((warning): warning is string => typeof warning === 'string') : [];
  } catch {
    return [];
  }
}

function toSummary(row: ArticleRow): ArticleSummary {
  const plainText = row.plain_text ?? '';
  return {
    id: row.id,
    title: row.title,
    subtitle: row.subtitle,
    excerpt: makeExcerpt(plainText),
    wordCount: row.word_count,
    readingTime: readingTime(row.word_count),
    tags: parseTags(row.tags),
    status: row.status === 'archived' ? 'archived' : 'draft',
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    mediumDraftUrl: row.medium_draft_url,
    transferredAt: row.transferred_at,
    transferredVersion: row.transferred_version,
    transferWarnings: parseWarnings(row.transfer_warnings),
  };
}

function toArticle(row: ArticleRow): ArticleRecord {
  return {
    ...toSummary(row),
    content: parseContent(row.content),
    plainText: row.plain_text ?? '',
  };
}

function cleanTags(tags: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags) {
    const tag = raw.trim().replace(/\s+/g, ' ').slice(0, 30);
    if (!tag) continue;
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
    if (out.length >= 8) break;
  }
  return out;
}

export class Store {
  readonly dataDir: string;
  readonly uploadsDir: string;
  readonly generatedDir: string;
  private readonly db: DatabaseSync;

  constructor(dataDir: string) {
    this.dataDir = dataDir;
    this.uploadsDir = path.join(dataDir, 'uploads');
    this.generatedDir = path.join(dataDir, 'generated');
    fs.mkdirSync(this.uploadsDir, { recursive: true });
    fs.mkdirSync(path.join(this.generatedDir, 'math'), { recursive: true });
    this.db = new DatabaseSync(path.join(dataDir, 'stet.sqlite'));
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS articles (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL DEFAULT '',
        subtitle TEXT NOT NULL DEFAULT '',
        content TEXT NOT NULL,
        plain_text TEXT NOT NULL DEFAULT '',
        word_count INTEGER NOT NULL DEFAULT 0,
        tags TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL DEFAULT 'draft',
        version INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        medium_draft_url TEXT,
        transferred_at TEXT,
        transferred_version INTEGER,
        transfer_warnings TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_articles_status_updated ON articles(status, updated_at DESC);
      CREATE TABLE IF NOT EXISTS assets (
        id TEXT PRIMARY KEY,
        filename TEXT NOT NULL,
        mime TEXT NOT NULL,
        size INTEGER NOT NULL,
        width INTEGER,
        height INTEGER,
        path TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS extension_tokens (
        id TEXT PRIMARY KEY,
        token_hash TEXT NOT NULL UNIQUE,
        label TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);
    const articleColumns = this.db.prepare('PRAGMA table_info(articles)').all() as unknown as Array<{ name: string }>;
    if (!articleColumns.some((column) => column.name === 'transfer_warnings')) {
      this.db.exec('ALTER TABLE articles ADD COLUMN transfer_warnings TEXT');
    }
  }

  close(): void {
    this.db.close();
  }

  private getRow(id: string): ArticleRow | undefined {
    return this.db.prepare('SELECT * FROM articles WHERE id = ?').get(id) as unknown as ArticleRow | undefined;
  }

  listArticles(options: { status?: ArticleStatus; q?: string } = {}): ArticleSummary[] {
    const status = options.status ?? 'draft';
    const q = (options.q ?? '').trim();
    let rows: ArticleRow[];
    if (q) {
      const like = `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
      rows = this.db
        .prepare(
          `SELECT * FROM articles
           WHERE status = ? AND (title LIKE ? ESCAPE '\\' OR subtitle LIKE ? ESCAPE '\\' OR plain_text LIKE ? ESCAPE '\\')
           ORDER BY updated_at DESC`,
        )
        .all(status, like, like, like) as unknown as ArticleRow[];
    } else {
      rows = this.db.prepare('SELECT * FROM articles WHERE status = ? ORDER BY updated_at DESC').all(status) as unknown as ArticleRow[];
    }
    return rows.map(toSummary);
  }

  countArticles(): number {
    const row = this.db.prepare('SELECT COUNT(*) AS count FROM articles').get() as unknown as { count: number };
    return row.count;
  }

  getArticle(id: string): ArticleRecord | null {
    const row = this.getRow(id);
    return row ? toArticle(row) : null;
  }

  createArticle(input: { title?: string; subtitle?: string; content?: TipTapDoc; tags?: string[]; status?: ArticleStatus } = {}): ArticleRecord {
    const id = randomUUID();
    const now = new Date().toISOString();
    const content = normalizeDoc(input.content);
    const plainText = extractPlainText(content);
    const row: ArticleRow = {
      id,
      title: (input.title ?? '').slice(0, 200),
      subtitle: (input.subtitle ?? '').slice(0, 300),
      content: JSON.stringify(content),
      plain_text: plainText,
      word_count: countWords(plainText),
      tags: JSON.stringify(cleanTags(input.tags ?? [])),
      status: input.status === 'archived' ? 'archived' : 'draft',
      version: 1,
      created_at: now,
      updated_at: now,
      medium_draft_url: null,
      transferred_at: null,
      transferred_version: null,
      transfer_warnings: null,
    };
    this.db
      .prepare(
        `INSERT INTO articles (id, title, subtitle, content, plain_text, word_count, tags, status, version, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(row.id, row.title, row.subtitle, row.content, row.plain_text, row.word_count, row.tags, row.status, row.version, row.created_at, row.updated_at);
    return toArticle(row);
  }

  updateArticle(id: string, patch: ArticlePatch): ArticleRecord {
    const existing = this.getArticle(id);
    if (!existing) throw new Error('NOT_FOUND');
    if (patch.baseVersion !== undefined && patch.baseVersion !== existing.version) {
      throw new ConflictError(existing);
    }
    const row = this.getRow(id)!;
    const content = patch.content ? normalizeDoc(patch.content) : existing.content;
    const contentChanged = patch.content !== undefined;
    const plainText = contentChanged ? extractPlainText(content) : row.plain_text;
    const wordCount = contentChanged ? countWords(plainText) : row.word_count;
    const title = patch.title !== undefined ? patch.title.slice(0, 200) : row.title;
    const subtitle = patch.subtitle !== undefined ? patch.subtitle.slice(0, 300) : row.subtitle;
    const tags = patch.tags !== undefined ? JSON.stringify(cleanTags(patch.tags)) : row.tags;
    const status = patch.status !== undefined ? (patch.status === 'archived' ? 'archived' : 'draft') : row.status;
    const version = row.version + 1;
    const updatedAt = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE articles SET title = ?, subtitle = ?, content = ?, plain_text = ?, word_count = ?, tags = ?, status = ?, version = ?, updated_at = ? WHERE id = ?`,
      )
      .run(title, subtitle, JSON.stringify(content), plainText, wordCount, tags, status, version, updatedAt, id);
    return toArticle(this.getRow(id)!);
  }

  duplicateArticle(id: string): ArticleRecord | null {
    const source = this.getArticle(id);
    if (!source) return null;
    const title = source.title.trim() ? `${source.title.trim()} (copy)` : 'Untitled draft';
    return this.createArticle({
      title,
      subtitle: source.subtitle,
      content: structuredClone(source.content),
      tags: [...source.tags],
    });
  }

  deleteArticle(id: string): boolean {
    const result = this.db.prepare('DELETE FROM articles WHERE id = ?').run(id);
    return Number(result.changes) > 0;
  }

  archiveArticle(id: string): ArticleRecord | null {
    const existing = this.getArticle(id);
    if (!existing) return null;
    return this.updateArticle(id, { status: 'archived' });
  }

  restoreArticle(id: string): ArticleRecord | null {
    const existing = this.getArticle(id);
    if (!existing) return null;
    return this.updateArticle(id, { status: 'draft' });
  }

  recordTransfer(id: string, input: { mediumDraftUrl?: string | null; transferredVersion?: number; warnings?: string[] }): ArticleRecord | null {
    const existing = this.getArticle(id);
    if (!existing) return null;
    const now = new Date().toISOString();
    const url = input.mediumDraftUrl ?? existing.mediumDraftUrl;
    const version = input.transferredVersion ?? existing.version;
    const warnings = JSON.stringify(
      (input.warnings ?? existing.transferWarnings).filter((warning): warning is string => typeof warning === 'string').slice(0, 40),
    );
    this.db
      .prepare('UPDATE articles SET medium_draft_url = ?, transferred_at = ?, transferred_version = ?, transfer_warnings = ? WHERE id = ?')
      .run(url, now, version, warnings, id);
    return this.getArticle(id);
  }

  createAsset(input: { id?: string; filename: string; mime: string; buffer: Buffer; width: number | null; height: number | null; ext: string }): AssetRecord {
    const id = input.id ?? randomUUID();
    const safeName = input.filename.replace(/[^\w.\- ()]/g, '_').slice(0, 120) || `image.${input.ext}`;
    const relativePath = path.join('uploads', `${id}.${input.ext}`);
    const absolutePath = path.join(this.dataDir, relativePath);
    fs.writeFileSync(absolutePath, input.buffer);
    const now = new Date().toISOString();
    this.db
      .prepare('INSERT INTO assets (id, filename, mime, size, width, height, path, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, safeName, input.mime, input.buffer.byteLength, input.width, input.height, relativePath, now);
    return { id, filename: safeName, mime: input.mime, size: input.buffer.byteLength, width: input.width, height: input.height, createdAt: now };
  }

  getAsset(id: string): (AssetRecord & { absolutePath: string }) | null {
    const row = this.db.prepare('SELECT * FROM assets WHERE id = ?').get(id) as unknown as AssetRow | undefined;
    if (!row) return null;
    return {
      id: row.id,
      filename: row.filename,
      mime: row.mime,
      size: row.size,
      width: row.width,
      height: row.height,
      createdAt: row.created_at,
      absolutePath: path.join(this.dataDir, row.path),
    };
  }

  addToken(token: string, label: string): void {
    const hash = createHash('sha256').update(token).digest('hex');
    this.db
      .prepare('INSERT INTO extension_tokens (id, token_hash, label, created_at) VALUES (?, ?, ?, ?)')
      .run(randomUUID(), hash, label.slice(0, 80) || 'Browser extension', new Date().toISOString());
  }

  hasToken(token: string): boolean {
    const hash = createHash('sha256').update(token).digest('hex');
    const row = this.db.prepare('SELECT id FROM extension_tokens WHERE token_hash = ?').get(hash);
    return Boolean(row);
  }

  revokeTokens(): void {
    this.db.exec('DELETE FROM extension_tokens');
  }

  getSetting(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as unknown as { value: string } | undefined;
    return row ? row.value : null;
  }

  setSetting(key: string, value: string): void {
    this.db
      .prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, value);
  }

  deleteSetting(key: string): void {
    this.db.prepare('DELETE FROM settings WHERE key = ?').run(key);
  }
}

import { latexToUnicode } from './latex.ts';

export interface TipTapMark {
  type: string;
  attrs?: Record<string, unknown>;
}

export interface TipTapNode {
  type?: string;
  attrs?: Record<string, unknown>;
  content?: TipTapNode[];
  text?: string;
  marks?: TipTapMark[];
}

export interface TipTapDoc extends TipTapNode {
  type: 'doc';
  content?: TipTapNode[];
}

export type ArticleStatus = 'draft' | 'archived';

export interface ArticleSummary {
  id: string;
  title: string;
  subtitle: string;
  excerpt: string;
  wordCount: number;
  readingTime: number;
  tags: string[];
  status: ArticleStatus;
  version: number;
  createdAt: string;
  updatedAt: string;
  mediumDraftUrl: string | null;
  transferredAt: string | null;
  transferredVersion: number | null;
  /** Non-fatal warnings reported by the extension for the last transfer. */
  transferWarnings: string[];
}

export interface ArticleRecord extends ArticleSummary {
  content: TipTapDoc;
  plainText: string;
}

export interface OutlineItem {
  level: 2 | 3;
  text: string;
  index: number;
}

export type InlineMark = 'bold' | 'italic' | 'strike' | 'code';

export type TransferInline =
  | { type: 'text'; text: string; marks?: InlineMark[]; href?: string }
  | { type: 'mathInline'; latex: string; unicode: string; converted: boolean };

export interface TransferListItem {
  inlines: TransferInline[];
  children?: TransferListItem[];
}

export type TransferBlock =
  | { type: 'paragraph'; inlines: TransferInline[] }
  | { type: 'heading'; level: 2 | 3; inlines: TransferInline[] }
  | { type: 'quote'; blocks: TransferBlock[] }
  | { type: 'list'; ordered: boolean; items: TransferListItem[] }
  | { type: 'code'; language: string | null; code: string }
  | { type: 'image'; assetId: string; alt: string; caption: string }
  | { type: 'mathBlock'; latex: string }
  | { type: 'divider' };

export interface PreflightIssue {
  severity: 'warning' | 'info';
  code: string;
  message: string;
}

export interface TransferDocument {
  blocks: TransferBlock[];
  issues: PreflightIssue[];
  stats: {
    blocks: number;
    words: number;
    images: number;
    codeBlocks: number;
    formulas: number;
    inlineMathConverted: number;
    inlineMathApprox: number;
  };
}

export const EMPTY_DOC: TipTapDoc = { type: 'doc', content: [{ type: 'paragraph' }] };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function isTipTapDoc(value: unknown): value is TipTapDoc {
  return isRecord(value) && value.type === 'doc' && (value.content === undefined || Array.isArray(value.content));
}

export function normalizeDoc(value: unknown): TipTapDoc {
  if (!isTipTapDoc(value)) return structuredClone(EMPTY_DOC);
  return value;
}

export function nodeText(node: TipTapNode): string {
  if (node.type === 'text') return node.text ?? '';
  if (node.type === 'hardBreak') return '\n';
  if (node.type === 'mathInline' || node.type === 'mathBlock') {
    const latex = node.attrs?.latex;
    return typeof latex === 'string' ? latex : '';
  }
  if (node.type === 'imageBlock') {
    const caption = node.attrs?.caption;
    return typeof caption === 'string' ? caption : '';
  }
  return (node.content ?? []).map(nodeText).join('');
}

export function extractPlainText(doc: TipTapDoc): string {
  const parts: string[] = [];
  const visit = (node: TipTapNode) => {
    switch (node.type) {
      case 'text':
        parts.push(node.text ?? '');
        break;
      case 'hardBreak':
        parts.push('\n');
        break;
      case 'mathInline':
        parts.push(latexToUnicode(String(node.attrs?.latex ?? '')).text);
        break;
      case 'paragraph':
      case 'heading':
      case 'codeBlock':
      case 'blockquote':
      case 'listItem':
      case 'bulletList':
      case 'orderedList':
      case 'mathBlock':
        (node.content ?? []).forEach(visit);
        parts.push('\n');
        break;
      case 'imageBlock': {
        const caption = String(node.attrs?.caption ?? '').trim();
        if (caption) {
          parts.push(caption);
          parts.push('\n');
        }
        break;
      }
      case 'horizontalRule':
        parts.push('\n');
        break;
      default:
        (node.content ?? []).forEach(visit);
    }
  };
  visit(doc);
  return parts.join('').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

export function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

export function readingTime(words: number): number {
  return words === 0 ? 0 : Math.max(1, Math.ceil(words / 200));
}

export function makeExcerpt(plainText: string, max = 170): string {
  const flat = plainText.replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max);
  const lastSpace = cut.lastIndexOf(' ');
  return `${(lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut).replace(/[,.;:\s]+$/, '')}…`;
}

export function outlineFromDoc(doc: TipTapDoc): OutlineItem[] {
  const outline: OutlineItem[] = [];
  for (const node of doc.content ?? []) {
    if (node.type !== 'heading') continue;
    const level = Number(node.attrs?.level ?? 2) <= 2 ? 2 : 3;
    const text = extractPlainText({ type: 'doc', content: node.content ?? [] }).replace(/\s+/g, ' ').trim();
    if (text) outline.push({ level, text, index: outline.length });
  }
  return outline;
}

function inlineFromText(node: TipTapNode, issues: PreflightIssue[]): TransferInline | null {
  const text = node.text ?? '';
  if (!text) return null;
  const marks: InlineMark[] = [];
  let href: string | undefined;
  for (const mark of node.marks ?? []) {
    if (mark.type === 'bold' || mark.type === 'italic' || mark.type === 'strike' || mark.type === 'code') {
      if (!marks.includes(mark.type)) marks.push(mark.type);
    } else if (mark.type === 'link') {
      const value = mark.attrs?.href;
      if (typeof value === 'string' && value.trim()) href = value.trim();
    }
  }
  const inline: TransferInline = { type: 'text', text };
  if (marks.length) inline.marks = marks;
  if (href) inline.href = href;
  return inline;
}

function mergeInlines(inlines: TransferInline[]): TransferInline[] {
  const out: TransferInline[] = [];
  for (const inline of inlines) {
    const prev = out[out.length - 1];
    if (
      prev &&
      prev.type === 'text' &&
      inline.type === 'text' &&
      prev.href === inline.href &&
      (prev.marks ?? []).join(',') === (inline.marks ?? []).join(',')
    ) {
      prev.text += inline.text;
    } else {
      out.push(inline);
    }
  }
  return out;
}

interface BuildContext {
  issues: PreflightIssue[];
  stats: TransferDocument['stats'];
}

function inlinesFromNodes(nodes: TipTapNode[] | undefined, ctx: BuildContext): TransferInline[] {
  const out: TransferInline[] = [];
  for (const node of nodes ?? []) {
    if (node.type === 'text') {
      const inline = inlineFromText(node, ctx.issues);
      if (inline) out.push(inline);
    } else if (node.type === 'hardBreak') {
      out.push({ type: 'text', text: '\n' });
    } else if (node.type === 'mathInline') {
      const latex = String(node.attrs?.latex ?? '').trim();
      if (!latex) continue;
      const { text, converted } = latexToUnicode(latex);
      out.push({ type: 'mathInline', latex, unicode: text, converted });
      ctx.stats.formulas += 1;
      if (converted) {
        ctx.stats.inlineMathConverted += 1;
      } else {
        ctx.stats.inlineMathApprox += 1;
        ctx.issues.push({
          severity: 'warning',
          code: 'inline-math-approx',
          message: `Inline formula “${shorten(latex)}” can't be fully converted to Unicode for Medium. Rewrite it in simpler notation or make it a block formula (it will be published as images).`,
        });
      }
    } else {
      const fallback = inlineFromText({ type: 'text', text: nodeText(node) }, ctx.issues);
      if (fallback) out.push(fallback);
    }
  }
  return mergeInlines(out);
}

function shorten(value: string, max = 40): string {
  const flat = value.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function listItemsFromNode(list: TipTapNode, ctx: BuildContext): TransferListItem[] {
  const items: TransferListItem[] = [];
  for (const rawItem of list.content ?? []) {
    if (rawItem.type !== 'listItem') continue;
    const inlines: TransferInline[] = [];
    const children: TransferListItem[] = [];
    for (const child of rawItem.content ?? []) {
      if (child.type === 'paragraph') {
        if (inlines.length) inlines.push({ type: 'text', text: '\n' });
        inlines.push(...inlinesFromNodes(child.content, ctx));
      } else if (child.type === 'bulletList' || child.type === 'orderedList') {
        children.push(...listItemsFromNode(child, ctx));
      } else if (child.type === 'codeBlock') {
        ctx.issues.push({
          severity: 'warning',
          code: 'list-code-flattened',
          message: 'A code block inside a list is transferred as plain text. Move it outside the list for a proper code block on Medium.',
        });
        const code = nodeText(child).trim();
        if (code) {
          if (inlines.length) inlines.push({ type: 'text', text: '\n' });
          inlines.push({ type: 'text', text: code, marks: ['code'] });
        }
      } else {
        const text = nodeText(child).trim();
        if (text) {
          if (inlines.length) inlines.push({ type: 'text', text: '\n' });
          inlines.push({ type: 'text', text });
        }
      }
    }
    const item: TransferListItem = { inlines: mergeInlines(inlines) };
    if (children.length) item.children = children;
    items.push(item);
  }
  return items;
}

function blocksFromNodes(nodes: TipTapNode[] | undefined, ctx: BuildContext, depth = 0): TransferBlock[] {
  const out: TransferBlock[] = [];
  for (const node of nodes ?? []) {
    switch (node.type) {
      case 'paragraph': {
        const inlines = inlinesFromNodes(node.content, ctx);
        if (inlines.some((inline) => inline.type !== 'text' || inline.text.trim() !== '')) {
          out.push({ type: 'paragraph', inlines });
        }
        break;
      }
      case 'heading': {
        const inlines = inlinesFromNodes(node.content, ctx);
        if (inlines.length === 0) break;
        const rawLevel = Number(node.attrs?.level ?? 2);
        const level: 2 | 3 = rawLevel <= 2 ? 2 : 3;
        if (rawLevel > 3) {
          ctx.issues.push({
            severity: 'info',
            code: 'heading-downgraded',
            message: `Heading “${shorten(nodeText(node))}” becomes a small heading on Medium.`,
          });
        }
        out.push({ type: 'heading', level, inlines });
        break;
      }
      case 'blockquote': {
        if (depth > 1) break;
        const inner = blocksFromNodes(node.content, ctx, depth + 1).filter(
          (block) => block.type === 'paragraph' || block.type === 'list' || block.type === 'heading',
        );
        if (inner.length) out.push({ type: 'quote', blocks: inner });
        break;
      }
      case 'bulletList':
      case 'orderedList': {
        const items = listItemsFromNode(node, ctx);
        if (items.length) out.push({ type: 'list', ordered: node.type === 'orderedList', items });
        break;
      }
      case 'codeBlock': {
        const code = nodeText(node).replace(/\n$/, '');
        if (!code.trim()) {
          ctx.issues.push({ severity: 'info', code: 'empty-code', message: 'An empty code block was skipped.' });
          break;
        }
        const rawLanguage = node.attrs?.language;
        const language = typeof rawLanguage === 'string' && rawLanguage.trim() && rawLanguage !== 'plaintext' ? rawLanguage.trim() : null;
        out.push({ type: 'code', language, code });
        break;
      }
      case 'imageBlock': {
        const assetId = String(node.attrs?.assetId ?? '').trim();
        const alt = String(node.attrs?.alt ?? '').trim();
        const caption = String(node.attrs?.caption ?? '').trim();
        if (!assetId) {
          ctx.issues.push({ severity: 'warning', code: 'image-missing', message: 'An image without an uploaded file was skipped.' });
          break;
        }
        if (!alt) {
          ctx.issues.push({
            severity: 'warning',
            code: 'image-alt',
            message: `Image${caption ? ` “${shorten(caption)}”` : ''} has no alt text. Add a short description before publishing.`,
          });
        }
        out.push({ type: 'image', assetId, alt, caption });
        break;
      }
      case 'mathBlock': {
        const latex = String(node.attrs?.latex ?? '').trim();
        if (!latex) break;
        out.push({ type: 'mathBlock', latex });
        break;
      }
      case 'horizontalRule':
        out.push({ type: 'divider' });
        break;
      default: {
        const text = nodeText(node).trim();
        if (text) {
          ctx.issues.push({
            severity: 'info',
            code: 'block-flattened',
            message: `An unsupported block (${node.type ?? 'unknown'}) was included as plain text.`,
          });
          out.push({ type: 'paragraph', inlines: [{ type: 'text', text }] });
        }
      }
    }
  }
  return out;
}

export function buildTransfer(doc: TipTapDoc): TransferDocument {
  const issues: PreflightIssue[] = [];
  const stats: TransferDocument['stats'] = {
    blocks: 0,
    words: 0,
    images: 0,
    codeBlocks: 0,
    formulas: 0,
    inlineMathConverted: 0,
    inlineMathApprox: 0,
  };
  const ctx: BuildContext = { issues, stats };
  const blocks = blocksFromNodes(doc.content, ctx);
  stats.blocks = blocks.length;
  stats.words = countWords(extractPlainText(doc));
  const countBlocks = (list: TransferBlock[]) => {
    for (const block of list) {
      if (block.type === 'image') stats.images += 1;
      else if (block.type === 'code') stats.codeBlocks += 1;
      else if (block.type === 'mathBlock') stats.formulas += 1;
      else if (block.type === 'quote') countBlocks(block.blocks);
    }
  };
  countBlocks(blocks);
  return { blocks, issues, stats };
}

export interface PreflightResult {
  issues: PreflightIssue[];
  stats: TransferDocument['stats'];
  ready: boolean;
}

export function preflightArticle(input: { title: string; subtitle: string; tags: string[]; content: TipTapDoc }): PreflightResult {
  const transfer = buildTransfer(input.content);
  const issues = [...transfer.issues];
  if (!input.title.trim()) {
    issues.unshift({ severity: 'warning', code: 'title-missing', message: 'Add a title before sending this draft to Medium.' });
  }
  if (!input.subtitle.trim()) {
    issues.push({ severity: 'info', code: 'subtitle-missing', message: 'No subtitle. Medium will use a blank subtitle.' });
  }
  if (input.tags.length > 5) {
    issues.push({ severity: 'warning', code: 'too-many-tags', message: 'Medium accepts up to 5 tags. Only the first 5 will be used.' });
  }
  for (const tag of input.tags) {
    if (tag.length > 25) {
      issues.push({ severity: 'warning', code: 'tag-too-long', message: `Tag “${tag}” is longer than 25 characters and may be ignored by Medium.` });
    }
  }
  if (transfer.blocks.length === 0) {
    issues.push({ severity: 'info', code: 'empty-draft', message: 'This draft has no body content yet.' });
  }
  return {
    issues,
    stats: transfer.stats,
    ready: !issues.some((issue) => issue.severity === 'warning'),
  };
}

import { nodeText, type TipTapDoc, type TipTapNode } from './transfer.ts';

/**
 * Image markers look like `({[ a quiet harbour at dawn ]})`. The description
 * between the markers is used as the image prompt and as the image alt text.
 */
export const IMAGE_MARKER_PATTERN = /\(\{\[\s*([\s\S]+?)\s*\]\}\)/g;

export interface TextImageMarker {
  description: string;
  /** Character offset in the flattened paragraph text. */
  start: number;
  /** Character offset just after the closing marker. */
  end: number;
  raw: string;
}

export interface DocImageMarker extends TextImageMarker {
  /** Index of the top-level paragraph in `doc.content`. */
  paragraphIndex: number;
  /** Index of this marker within its paragraph. */
  markerIndex: number;
}

export interface ImageReplacement {
  paragraphIndex: number;
  markerIndex: number;
  assetId: string;
  alt: string;
  caption?: string;
}

/** Find markers in plain paragraph text, in reading order. */
export function findImageMarkersInText(text: string): TextImageMarker[] {
  const markers: TextImageMarker[] = [];
  const pattern = new RegExp(IMAGE_MARKER_PATTERN.source, 'g');
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    const description = (match[1] ?? '').replace(/\s+/g, ' ').trim();
    if (!description) continue;
    markers.push({
      description,
      start: match.index,
      end: match.index + match[0].length,
      raw: match[0],
    });
  }
  return markers;
}

/**
 * Collect markers from top-level paragraphs. Other blocks (code, headings,
 * lists, quotes) are left untouched so code samples can show the syntax.
 */
export function collectImageMarkers(doc: TipTapDoc): DocImageMarker[] {
  const markers: DocImageMarker[] = [];
  (doc.content ?? []).forEach((node, paragraphIndex) => {
    if (node.type !== 'paragraph') return;
    const text = nodeText(node);
    if (!text.includes('({[')) return;
    findImageMarkersInText(text).forEach((marker, markerIndex) => {
      markers.push({ ...marker, paragraphIndex, markerIndex });
    });
  });
  return markers;
}

export function countImageMarkers(doc: TipTapDoc): number {
  return collectImageMarkers(doc).length;
}

function inlineText(node: TipTapNode): string {
  if (node.type === 'text') return node.text ?? '';
  if (node.type === 'hardBreak') return '\n';
  if (node.type === 'mathInline') return String(node.attrs?.latex ?? '');
  return nodeText(node);
}

function sliceInlineNodes(nodes: TipTapNode[], start: number, end: number): TipTapNode[] {
  const out: TipTapNode[] = [];
  let position = 0;
  for (const node of nodes) {
    const text = inlineText(node);
    const nodeStart = position;
    const nodeEnd = position + text.length;
    position = nodeEnd;
    if (end <= nodeStart || start >= nodeEnd) continue;
    if (node.type === 'text') {
      const from = Math.max(0, start - nodeStart);
      const to = Math.min(text.length, end - nodeStart);
      if (to <= from) continue;
      const piece = text.slice(from, to);
      if (!piece) continue;
      out.push({ ...node, text: piece });
    } else {
      // Hard breaks and inline math are atomic. If a marker boundary ever cuts
      // through one, keep the node on both sides rather than dropping it.
      out.push(structuredClone(node));
    }
  }
  return out;
}

function trimInlineNodes(nodes: TipTapNode[], side: 'start' | 'end'): TipTapNode[] {
  const out = nodes.map((node) => ({ ...node }));
  if (side === 'start') {
    while (out.length > 0) {
      const first = out[0]!;
      if (first.type !== 'text') break;
      const trimmed = (first.text ?? '').replace(/^\s+/, '');
      if (trimmed) {
        if (trimmed !== first.text) out[0] = { ...first, text: trimmed };
        break;
      }
      out.shift();
    }
  } else {
    while (out.length > 0) {
      const last = out[out.length - 1]!;
      if (last.type !== 'text') break;
      const trimmed = (last.text ?? '').replace(/\s+$/, '');
      if (trimmed) {
        if (trimmed !== last.text) out[out.length - 1] = { ...last, text: trimmed };
        break;
      }
      out.pop();
    }
  }
  return out;
}

function hasVisibleInline(nodes: TipTapNode[]): boolean {
  return nodes.some((node) => (node.type === 'text' ? (node.text ?? '').trim().length > 0 : true));
}

function inlinesToParagraph(nodes: TipTapNode[]): TipTapNode | null {
  const trimmed = trimInlineNodes(trimInlineNodes(nodes, 'start'), 'end');
  if (!hasVisibleInline(trimmed)) return null;
  const compact = trimmed.filter((node) => node.type !== 'text' || (node.text ?? '').length > 0);
  return { type: 'paragraph', content: compact };
}

/**
 * Rewrite top-level paragraphs: each marker with a replacement becomes
 * `before paragraph → imageBlock → after paragraph`. Markers without a
 * replacement (for example a failed generation) stay in the text so they can
 * be retried, and the rest of the paragraph's formatting is preserved.
 */
export function replaceImageMarkers(doc: TipTapDoc, replacements: ImageReplacement[]): TipTapDoc {
  const byParagraph = new Map<number, Map<number, ImageReplacement>>();
  for (const replacement of replacements) {
    if (!replacement.assetId) continue;
    let entries = byParagraph.get(replacement.paragraphIndex);
    if (!entries) {
      entries = new Map();
      byParagraph.set(replacement.paragraphIndex, entries);
    }
    entries.set(replacement.markerIndex, replacement);
  }
  if (byParagraph.size === 0) return doc;

  const nextContent: TipTapNode[] = [];
  (doc.content ?? []).forEach((node, paragraphIndex) => {
    const entries = byParagraph.get(paragraphIndex);
    if (!entries || node.type !== 'paragraph') {
      nextContent.push(node);
      return;
    }
    const content = node.content ?? [];
    const text = nodeText(node);
    const markers = findImageMarkersInText(text);
    const success = markers
      .map((marker, markerIndex) => ({ marker, replacement: entries.get(markerIndex) }))
      .filter((entry): entry is { marker: TextImageMarker; replacement: ImageReplacement } => Boolean(entry.replacement));
    if (success.length === 0) {
      nextContent.push(node);
      return;
    }

    let cursor = 0;
    for (const { marker, replacement } of success) {
      const before = inlinesToParagraph(sliceInlineNodes(content, cursor, marker.start));
      if (before) nextContent.push(before);
      nextContent.push({
        type: 'imageBlock',
        attrs: {
          assetId: replacement.assetId,
          alt: replacement.alt,
          caption: replacement.caption ?? '',
        },
      });
      cursor = marker.end;
    }
    const after = inlinesToParagraph(sliceInlineNodes(content, cursor, text.length));
    if (after) nextContent.push(after);
  });

  return { ...doc, type: 'doc', content: nextContent };
}

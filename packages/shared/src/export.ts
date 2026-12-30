import type { TransferBlock, TransferInline, TransferListItem } from './transfer.ts';

export type MediaPlaceholderKind = 'image' | 'formula';

export interface HtmlRenderOptions {
  /** Resolve an uploaded image to a URL or data URI. */
  imageSrc: (assetId: string) => string;
  /** Resolve a display formula to an image. Return null to fall back to text. */
  mathImage?: (latex: string) => { src: string; width?: number; height?: number } | null;
  /**
   * Optional placeholder mode for top-level media blocks. Returning a token
   * replaces the image/formula with a plain paragraph so the extension can
   * upload the real file inside Medium instead of relying on data-URI images.
   */
  mediaPlaceholder?: (kind: MediaPlaceholderKind, blockIndex: number) => string | null;
  /**
   * Emit Medium's `graf` / `markup` classes and code-block metadata so a rich
   * paste into Medium's editor maps blocks to its own node types.
   */
  mediumClasses?: boolean;
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeHref(href: string): string {
  const trimmed = href.trim();
  if (/^(https?:|mailto:|tel:)/i.test(trimmed)) return trimmed;
  if (/^[^\s:]+\.[^\s:]+/.test(trimmed)) return `https://${trimmed}`;
  return '#';
}

const mediumAttr = (enabled: boolean | undefined, value: string): string => (enabled ? ` class="${value}"` : '');

export function renderInlinesHtml(inlines: TransferInline[], mediumClasses = false): string {
  return inlines
    .map((inline) => {
      if (inline.type === 'mathInline') {
        return `<span class="math-inline" data-latex="${escapeHtml(inline.latex)}">${escapeHtml(inline.unicode || inline.latex)}</span>`;
      }
      let html = escapeHtml(inline.text).replace(/\n/g, '<br>');
      const marks = inline.marks ?? [];
      if (marks.includes('code')) html = `<code${mediumAttr(mediumClasses, 'markup--code markup--p-code')}>${html}</code>`;
      if (marks.includes('bold')) html = `<strong${mediumAttr(mediumClasses, 'markup--strong markup--p-strong')}>${html}</strong>`;
      if (marks.includes('italic')) html = `<em${mediumAttr(mediumClasses, 'markup--em markup--p-em')}>${html}</em>`;
      if (marks.includes('strike')) html = `<s>${html}</s>`;
      if (inline.href) {
        html = `<a href="${escapeHtml(safeHref(inline.href))}"${mediumAttr(mediumClasses, 'markup--anchor markup--p-anchor')}>${html}</a>`;
      }
      return html;
    })
    .join('');
}

function renderListItemsHtml(items: TransferListItem[], ordered: boolean, mediumClasses = false): string {
  const tag = ordered ? 'ol' : 'ul';
  const body = items
    .map((item) => {
      const children = item.children?.length ? renderListItemsHtml(item.children, false, mediumClasses) : '';
      return `<li${mediumAttr(mediumClasses, 'graf graf--li')}>${renderInlinesHtml(item.inlines, mediumClasses)}${children}</li>`;
    })
    .join('');
  const listClass = ordered ? 'postList graf graf--ol' : 'postList graf graf--ul';
  return `<${tag}${mediumAttr(mediumClasses, listClass)}>${body}</${tag}>`;
}

/**
 * Medium splits a pasted `<pre>` block at every blank line. Put a no-break
 * space on interior empty lines so one Stet code block stays one Medium block.
 */
function mediumCodeText(code: string): string {
  return code.replace(/\n(?=\n)/g, '\n\u00a0');
}

export function renderBlocksHtml(blocks: TransferBlock[], options: HtmlRenderOptions): string {
  const medium = Boolean(options.mediumClasses);
  const placeholderParagraph = (token: string) => `<p${mediumAttr(medium, 'graf graf--p')}>${escapeHtml(token)}</p>`;

  return blocks
    .map((block, blockIndex) => {
      switch (block.type) {
        case 'paragraph':
          return `<p${mediumAttr(medium, 'graf graf--p')}>${renderInlinesHtml(block.inlines, medium)}</p>`;
        case 'heading': {
          const tag = block.level === 2 ? 'h2' : 'h3';
          const headingClass = block.level === 2 ? 'graf graf--h2' : 'graf graf--h3';
          return `<${tag}${mediumAttr(medium, headingClass)}>${renderInlinesHtml(block.inlines, medium)}</${tag}>`;
        }
        case 'quote': {
          if (medium) {
            // Medium treats each pasted blockquote as its own quote block and
            // renders extra blank quote lines when a nested <p> is included.
            return block.blocks
              .map((child) => {
                if (child.type === 'paragraph') {
                  return `<blockquote class="graf graf--blockquote graf--pullquote">${renderInlinesHtml(child.inlines, true)}</blockquote>`;
                }
                return renderBlocksHtml([child], { ...options, mediaPlaceholder: undefined });
              })
              .join('\n');
          }
          const nestedOptions = options.mediaPlaceholder ? { ...options, mediaPlaceholder: undefined } : options;
          const inner = block.blocks
            .map((child) => (child.type === 'paragraph' ? `<p>${renderInlinesHtml(child.inlines)}</p>` : renderBlocksHtml([child], nestedOptions)))
            .join('');
          return `<blockquote>${inner}</blockquote>`;
        }
        case 'list':
          return renderListItemsHtml(block.items, block.ordered, medium);
        case 'code': {
          if (medium) {
            const lang = block.language ? ` data-code-block-lang="${escapeHtml(block.language)}"` : '';
            return `<pre class="graf graf--pre" data-code-block-mode="1" spellcheck="false"${lang}><code class="markup--code markup--pre-code">${escapeHtml(mediumCodeText(block.code))}</code></pre>`;
          }
          const cls = block.language ? ` class="language-${escapeHtml(block.language)}"` : '';
          return `<pre><code${cls}>${escapeHtml(block.code)}</code></pre>`;
        }
        case 'image': {
          const placeholder = options.mediaPlaceholder?.('image', blockIndex);
          if (placeholder) return placeholderParagraph(placeholder);
          const caption = block.caption
            ? `<figcaption${mediumAttr(medium, 'imageCaption')}>${escapeHtml(block.caption)}</figcaption>`
            : '';
          return `<figure${mediumAttr(medium, 'graf graf--figure')}><img${mediumAttr(medium, 'graf-image')} src="${escapeHtml(options.imageSrc(block.assetId))}" alt="${escapeHtml(block.alt)}">${caption}</figure>`;
        }
        case 'mathBlock': {
          const placeholder = options.mediaPlaceholder?.('formula', blockIndex);
          if (placeholder) return placeholderParagraph(placeholder);
          const image = options.mathImage?.(block.latex);
          if (image) {
            const dims = image.width && image.height ? ` width="${image.width}" height="${image.height}"` : '';
            const figureClass = medium ? 'graf graf--figure math-block' : 'math-block';
            return `<figure class="${figureClass}"><img${mediumAttr(medium, 'graf-image')} src="${escapeHtml(image.src)}" alt="${escapeHtml(block.latex)}"${dims}></figure>`;
          }
          return `<p${mediumAttr(medium, 'graf graf--p math-block-fallback')}>${escapeHtml(block.latex)}</p>`;
        }
        case 'divider':
          return medium ? '<hr class="section-divider">' : '<hr>';
      }
    })
    .join('\n');
}

export interface MarkdownRenderOptions {
  imageSrc: (assetId: string) => string;
}

function renderInlinesMarkdown(inlines: TransferInline[]): string {
  return inlines
    .map((inline) => {
      if (inline.type === 'mathInline') return `$${inline.latex}$`;
      let text = inline.text;
      const marks = inline.marks ?? [];
      if (marks.includes('code')) text = `\`${text}\``;
      if (marks.includes('italic')) text = `*${text}*`;
      if (marks.includes('bold')) text = `**${text}**`;
      if (marks.includes('strike')) text = `~~${text}~~`;
      if (inline.href) text = `[${text}](${inline.href})`;
      return text;
    })
    .join('');
}

function renderListItemsMarkdown(items: TransferListItem[], ordered: boolean, depth = 0): string {
  const indent = '  '.repeat(depth);
  return items
    .map((item, index) => {
      const bullet = ordered ? `${index + 1}.` : '-';
      const children = item.children?.length ? `\n${renderListItemsMarkdown(item.children, false, depth + 1)}` : '';
      return `${indent}${bullet} ${renderInlinesMarkdown(item.inlines)}${children}`;
    })
    .join('\n');
}

export function blocksToMarkdown(blocks: TransferBlock[], options: MarkdownRenderOptions): string {
  return blocks
    .map((block) => {
      switch (block.type) {
        case 'paragraph':
          return renderInlinesMarkdown(block.inlines);
        case 'heading':
          return `${'#'.repeat(block.level)} ${renderInlinesMarkdown(block.inlines)}`;
        case 'quote':
          return block.blocks
            .map((child) => (child.type === 'paragraph' ? renderInlinesMarkdown(child.inlines) : blocksToMarkdown([child], options)))
            .join('\n\n')
            .split('\n')
            .map((line) => `> ${line}`)
            .join('\n');
        case 'list':
          return renderListItemsMarkdown(block.items, block.ordered);
        case 'code': {
          const fence = block.code.includes('```') ? '~~~~' : '```';
          return `${fence}${block.language ?? ''}\n${block.code}\n${fence}`;
        }
        case 'image': {
          const alt = block.alt.replace(/[\]]/g, '\\]');
          const caption = block.caption ? `\n\n*${block.caption}*` : '';
          return `![${alt}](${options.imageSrc(block.assetId)})${caption}`;
        }
        case 'mathBlock':
          return `$$\n${block.latex}\n$$`;
        case 'divider':
          return '---';
      }
    })
    .join('\n\n');
}

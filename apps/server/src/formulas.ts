import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { mathjax } from 'mathjax-full/js/mathjax.js';
import { TeX } from 'mathjax-full/js/input/tex.js';
import { SVG } from 'mathjax-full/js/output/svg.js';
import { liteAdaptor } from 'mathjax-full/js/adaptors/liteAdaptor.js';
import { RegisterHTMLHandler } from 'mathjax-full/js/handlers/html.js';
import { AllPackages } from 'mathjax-full/js/input/tex/AllPackages.js';

export type FormulaResult =
  | { ok: true; hash: string; png: Buffer; width: number; height: number; naturalWidth: number; naturalHeight: number }
  | { ok: false; error: string };

export function formulaHash(latex: string): string {
  return createHash('sha256').update(latex.trim()).digest('hex').slice(0, 24);
}

function decodeHtmlAttribute(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

/**
 * Renders display math to a PNG with MathJax + sharp. Results are cached on
 * disk by a hash of the LaTeX so repeated transfers are instant.
 *
 * The output is sized for Medium: roughly 20px math on a white background,
 * rendered at 2x and downsampled for clean edges, with a small white margin.
 */
export class FormulaRenderer {
  private readonly dir: string;
  private readonly html: { convert: (tex: string, options: Record<string, unknown>) => unknown };
  private readonly adaptor: { outerHTML: (node: unknown) => string };

  constructor(generatedDir: string) {
    this.dir = path.join(generatedDir, 'math');
    fs.mkdirSync(this.dir, { recursive: true });

    const adaptor = liteAdaptor();
    RegisterHTMLHandler(adaptor);
    const tex = new TeX({
      packages: AllPackages,
      formatError: (_jax: unknown, error: Error) => {
        throw error;
      },
    });
    const svg = new SVG({ fontCache: 'none' });
    this.html = mathjax.document('', { InputJax: tex, OutputJax: svg });
    this.adaptor = adaptor;
  }

  private pngPath(hash: string): string {
    return path.join(this.dir, `${hash}.png`);
  }

  private metaPath(hash: string): string {
    return path.join(this.dir, `${hash}.json`);
  }

  getCached(hash: string): { png: Buffer; width: number; height: number } | null {
    if (!/^[a-f0-9]{24}$/.test(hash)) return null;
    try {
      const png = fs.readFileSync(this.pngPath(hash));
      const meta = JSON.parse(fs.readFileSync(this.metaPath(hash), 'utf8')) as { width: number; height: number };
      return { png, width: meta.width, height: meta.height };
    } catch {
      return null;
    }
  }

  async get(latex: string): Promise<FormulaResult> {
    const source = latex.trim();
    if (!source) return { ok: false, error: 'Formula is empty.' };
    const hash = formulaHash(source);
    const cached = this.getCached(hash);
    if (cached) {
      return { ok: true, hash, png: cached.png, width: cached.width, height: cached.height, naturalWidth: cached.width - 28, naturalHeight: cached.height - 28 };
    }

    let svgMarkup: string;
    try {
      const node = this.html.convert(source, { display: true, em: 20, ex: 10, containerWidth: 1000 });
      const outer = this.adaptor.outerHTML(node);
      const errorMatch = /data-mjx-error="([^"]*)"/.exec(outer);
      if (errorMatch) {
        return { ok: false, error: decodeHtmlAttribute(errorMatch[1] ?? 'Invalid formula') };
      }
      const match = /<svg[\s\S]*<\/svg>/.exec(outer);
      if (!match) return { ok: false, error: 'Formula did not produce an image.' };
      svgMarkup = match[0].replace(/currentColor/g, '#17211c');
    } catch (error) {
      const message = error && typeof error === 'object' && 'message' in error ? String((error as { message: unknown }).message) : String(error);
      return { ok: false, error: message.replace(/\s+/g, ' ').slice(0, 240) };
    }

    try {
      // Render at 2x, then downsample to 1x so the formula lands at roughly
      // the same optical size as Medium's body text.
      const scaled = await sharp(Buffer.from(svgMarkup), { density: 144 }).png().toBuffer();
      const scaledMeta = await sharp(scaled).metadata();
      const width2x = scaledMeta.width ?? 0;
      const height2x = scaledMeta.height ?? 0;
      if (!width2x || !height2x) return { ok: false, error: 'Formula image has no dimensions.' };
      const width = Math.max(8, Math.round(width2x / 2));
      const height = Math.max(8, Math.round(height2x / 2));
      const png = await sharp(scaled)
        .flatten({ background: '#ffffff' })
        .resize({ width, height, fit: 'fill' })
        .extend({ top: 14, bottom: 14, left: 14, right: 14, background: '#ffffff' })
        .png({ compressionLevel: 9 })
        .toBuffer();
      const finalWidth = width + 28;
      const finalHeight = height + 28;
      fs.writeFileSync(this.pngPath(hash), png);
      fs.writeFileSync(this.metaPath(hash), JSON.stringify({ latex: source, width: finalWidth, height: finalHeight, naturalWidth: width, naturalHeight: height }));
      return { ok: true, hash, png, width: finalWidth, height: finalHeight, naturalWidth: width, naturalHeight: height };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { ok: false, error: message.slice(0, 240) };
    }
  }
}

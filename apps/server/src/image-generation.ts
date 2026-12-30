import sharp from 'sharp';
import type { AssetRecord, Store } from './store.ts';

/**
 * Quality-first fallback order. The IDs are exactly the Gemini image models
 * Stet supports; users can reorder or disable them in the image settings panel.
 */
export const AVAILABLE_IMAGE_MODELS = [
  'gemini-3.1-flash-image',
  'gemini-2.5-flash-image',
  'gemini-3.1-flash-lite-image',
] as const;

export type ImageModelId = (typeof AVAILABLE_IMAGE_MODELS)[number];

const DEFAULT_MODEL_ORDER: string[] = [...AVAILABLE_IMAGE_MODELS];

/**
 * Built-in fallback key. It is used only when neither the UI override nor
 * STET_GEMINI_API_KEY / GEMINI_API_KEY is configured. Paste a default key here
 * to ship one with the codebase, or leave empty and set it in the UI.
 */
export const DEFAULT_GEMINI_API_KEY = '';

const API_KEY_SETTING = 'image_generation.api_key';
const MODELS_SETTING = 'image_generation.models';
const DEFAULT_API_BASE = 'https://generativelanguage.googleapis.com/v1beta';
const REQUEST_TIMEOUT_MS = 120_000;

export type ApiKeySource = 'ui' | 'env' | 'default' | 'none';

export interface ImageModelState {
  id: string;
  enabled: boolean;
  exhausted: boolean;
  exhaustedAt: string | null;
  exhaustedReason: string | null;
}

export interface PublicImageConfig {
  apiKey: {
    configured: boolean;
    source: ApiKeySource;
    masked: string;
  };
  models: ImageModelState[];
  defaultModels: string[];
}

export interface ImageModelPatch {
  id: string;
  enabled: boolean;
}

export interface ImageConfigPatch {
  apiKey?: string;
  clearApiKey?: boolean;
  models?: ImageModelPatch[];
  resetExhausted?: boolean;
  resetModels?: boolean;
}

export type ImageFailureKind = 'exhausted' | 'auth' | 'prompt' | 'transient' | 'invalid' | 'config';

export interface ModelAttempt {
  model: string;
  kind: ImageFailureKind;
  error: string;
}

export type GenerateImageResult =
  | { ok: true; asset: AssetRecord; model: string; attempts: ModelAttempt[] }
  | { ok: false; kind: ImageFailureKind; error: string; attempts: ModelAttempt[] };

export class ImageConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ImageConfigError';
  }
}

export interface ImageGenerationDeps {
  /** Injectable for tests. Defaults to global fetch. */
  fetchImpl?: typeof fetch;
  /** Override the Gemini API root, e.g. http://127.0.0.1:9999/v1beta in tests. */
  apiBase?: string;
  timeoutMs?: number;
  /** Injectable environment, mainly for tests. */
  env?: NodeJS.ProcessEnv;
  builtInApiKey?: string;
  now?: () => Date;
}

export type GeminiImageResponse =
  | { ok: true; buffer: Buffer; mime: string }
  | { ok: false; kind: Exclude<ImageFailureKind, 'config'>; error: string; status?: number };

function maskKey(key: string): string {
  if (!key) return '';
  if (key.length <= 4) return '••••';
  return `••••${key.slice(-4)}`;
}

function defaultModels(): ImageModelState[] {
  return DEFAULT_MODEL_ORDER.map((id) => ({
    id,
    enabled: true,
    exhausted: false,
    exhaustedAt: null,
    exhaustedReason: null,
  }));
}

function cleanReason(reason: string): string {
  return reason.replace(/\s+/g, ' ').trim().slice(0, 300);
}

function classifyGeminiFailure(status: number | null, statusLabel: string, message: string): Exclude<ImageFailureKind, 'config'> {
  const haystack = `${statusLabel} ${message}`;
  if (
    status === 401 ||
    /API_KEY_INVALID|API key not valid|API key expired|invalid api key/i.test(haystack)
  ) {
    return 'auth';
  }
  if (
    status === 429 ||
    /RESOURCE_EXHAUSTED|quota|rate.?limit|exhausted|too many requests|billing|limit (?:has been )?reached/i.test(haystack)
  ) {
    return 'exhausted';
  }
  if (
    status === 404 ||
    /model.*(?:not found|not supported|does not exist|unavailable|not available)|is not found|not supported for (?:generateContent|this model)|unsupported model/i.test(haystack)
  ) {
    return 'exhausted';
  }
  if (status === 403 || /PERMISSION_DENIED|UNAUTHENTICATED/i.test(haystack)) return 'auth';
  if (status !== null && status >= 500) return 'transient';
  if (/SAFETY|PROHIBITED_CONTENT|BLOCKED|policy/i.test(haystack)) return 'prompt';
  return 'prompt';
}

/**
 * Ask one Gemini image model for a single image using generateContent.
 * Exhaustion-quota and missing-model responses are classified separately so
 * the caller can permanently skip that model and fall through to the next.
 */
export async function requestGeminiImage(input: {
  model: string;
  prompt: string;
  apiKey: string;
  fetchImpl?: typeof fetch;
  apiBase?: string;
  timeoutMs?: number;
}): Promise<GeminiImageResponse> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const apiBase = (input.apiBase ?? process.env.STET_GEMINI_API_BASE ?? DEFAULT_API_BASE).replace(/\/+$/, '');
  const url = `${apiBase}/models/${encodeURIComponent(input.model)}:generateContent`;
  const timeoutMs = input.timeoutMs ?? REQUEST_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': input.apiKey,
      },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: input.prompt }] }],
        generationConfig: { responseModalities: ['TEXT', 'IMAGE'] },
      }),
      signal: controller.signal,
    });
  } catch (error) {
    clearTimeout(timer);
    const message =
      error instanceof Error
        ? error.name === 'AbortError'
          ? `Request timed out after ${Math.round(timeoutMs / 1000)} seconds.`
          : error.message
        : String(error);
    return { ok: false, kind: 'transient', error: cleanReason(message) || 'Network request failed.' };
  }
  clearTimeout(timer);

  const raw = await response.text().catch(() => '');
  let data: any = null;
  if (raw) {
    try {
      data = JSON.parse(raw);
    } catch {
      data = null;
    }
  }

  if (!response.ok) {
    const apiError = data && typeof data === 'object' ? data.error : null;
    const message =
      cleanReason(String(apiError?.message ?? raw ?? response.statusText ?? '')) || `Request failed (${response.status}).`;
    const statusLabel = [apiError?.status, response.statusText].filter(Boolean).join(' ');
    return {
      ok: false,
      kind: classifyGeminiFailure(response.status, statusLabel, message),
      error: message,
      status: response.status,
    };
  }

  if (!data || typeof data !== 'object') {
    return { ok: false, kind: 'invalid', error: 'The model returned an unreadable response.' };
  }
  const blockReason = data.promptFeedback?.blockReason;
  if (blockReason) {
    return { ok: false, kind: 'prompt', error: `The prompt was blocked (${String(blockReason)}).` };
  }

  const candidates: any[] = Array.isArray(data.candidates) ? data.candidates : [];
  let finishReason: string | null = null;
  let image: { data: string; mime: string } | null = null;
  for (const candidate of candidates) {
    if (!finishReason && typeof candidate?.finishReason === 'string') finishReason = candidate.finishReason;
    const parts: any[] = Array.isArray(candidate?.content?.parts) ? candidate.content.parts : [];
    for (const part of parts) {
      // Interim "thought" images are not the final generated picture.
      if (part?.thought === true) continue;
      const inline = part?.inlineData ?? part?.inline_data;
      if (!inline || typeof inline.data !== 'string' || !inline.data) continue;
      const mime = String(inline.mimeType ?? inline.mime_type ?? '').toLowerCase();
      if (!mime.startsWith('image/')) continue;
      image = { data: inline.data, mime };
      break;
    }
    if (image) break;
  }

  if (!image) {
    if (finishReason && /SAFETY|PROHIBITED|BLOCK|RECITATION|SPII/i.test(finishReason)) {
      return { ok: false, kind: 'prompt', error: `The model refused the prompt (${finishReason}).` };
    }
    return {
      ok: false,
      kind: 'invalid',
      error: finishReason ? `The model returned no image (${finishReason}).` : 'The model returned no image.',
    };
  }

  try {
    const buffer = Buffer.from(image.data, 'base64');
    if (buffer.byteLength === 0) throw new Error('empty image data');
    return { ok: true, buffer, mime: image.mime };
  } catch {
    return { ok: false, kind: 'invalid', error: 'The model returned an unreadable image.' };
  }
}

function slugify(value: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return slug || 'image';
}

export class ImageGeneration {
  private readonly deps: ImageGenerationDeps;

  constructor(private readonly store: Store, deps: ImageGenerationDeps = {}) {
    this.deps = deps;
  }

  private now(): Date {
    return this.deps.now ? this.deps.now() : new Date();
  }

  private getEnv(): NodeJS.ProcessEnv {
    return this.deps.env ?? process.env;
  }

  private getApiBase(): string | undefined {
    if (this.deps.apiBase) return this.deps.apiBase;
    return this.getEnv().STET_GEMINI_API_BASE;
  }

  private getBuiltInApiKey(): string {
    return this.deps.builtInApiKey ?? DEFAULT_GEMINI_API_KEY;
  }

  resolveApiKey(): { key: string; source: ApiKeySource } {
    const override = this.store.getSetting(API_KEY_SETTING)?.trim();
    if (override) return { key: override, source: 'ui' };
    const env = this.getEnv();
    const envKey = (env.STET_GEMINI_API_KEY || env.GEMINI_API_KEY || '').trim();
    if (envKey) return { key: envKey, source: 'env' };
    const builtIn = this.getBuiltInApiKey().trim();
    if (builtIn) return { key: builtIn, source: 'default' };
    return { key: '', source: 'none' };
  }

  loadModels(): ImageModelState[] {
    const raw = this.store.getSetting(MODELS_SETTING);
    let parsed: unknown = null;
    if (raw) {
      try {
        parsed = JSON.parse(raw);
      } catch {
        parsed = null;
      }
    }
    const out: ImageModelState[] = [];
    const seen = new Set<string>();
    if (Array.isArray(parsed)) {
      for (const entry of parsed) {
        if (!entry || typeof entry !== 'object') continue;
        const id = String((entry as { id?: unknown }).id ?? '');
        if (!DEFAULT_MODEL_ORDER.includes(id) || seen.has(id)) continue;
        const item = entry as Partial<ImageModelState>;
        seen.add(id);
        out.push({
          id,
          enabled: item.enabled !== false,
          exhausted: item.exhausted === true,
          exhaustedAt: typeof item.exhaustedAt === 'string' ? item.exhaustedAt : null,
          exhaustedReason: typeof item.exhaustedReason === 'string' ? item.exhaustedReason : null,
        });
      }
    }
    for (const id of DEFAULT_MODEL_ORDER) {
      if (seen.has(id)) continue;
      out.push({ id, enabled: true, exhausted: false, exhaustedAt: null, exhaustedReason: null });
    }
    return out;
  }

  private saveModels(models: ImageModelState[]): void {
    this.store.setSetting(MODELS_SETTING, JSON.stringify(models));
  }

  getEligibleModels(): ImageModelState[] {
    return this.loadModels().filter((model) => model.enabled && !model.exhausted);
  }

  getPublicConfig(): PublicImageConfig {
    const { key, source } = this.resolveApiKey();
    return {
      apiKey: {
        configured: Boolean(key),
        source,
        masked: maskKey(key),
      },
      models: this.loadModels(),
      defaultModels: [...DEFAULT_MODEL_ORDER],
    };
  }

  updateConfig(patch: ImageConfigPatch): PublicImageConfig {
    if (patch.clearApiKey) this.store.deleteSetting(API_KEY_SETTING);
    if (typeof patch.apiKey === 'string') {
      const key = patch.apiKey.trim();
      if (key) this.store.setSetting(API_KEY_SETTING, key);
    }

    let models = this.loadModels();
    if (patch.resetModels) {
      models = defaultModels();
    } else {
      if (patch.resetExhausted) {
        models = models.map((model) => ({ ...model, exhausted: false, exhaustedAt: null, exhaustedReason: null }));
      }
      if (patch.models) {
        const ids = patch.models.map((model) => model.id);
        const unique = new Set(ids);
        if (
          ids.length !== DEFAULT_MODEL_ORDER.length ||
          unique.size !== ids.length ||
          ids.some((id) => !DEFAULT_MODEL_ORDER.includes(id))
        ) {
          throw new ImageConfigError('Select each available image model exactly once.');
        }
        if (!patch.models.some((model) => model.enabled)) {
          throw new ImageConfigError('Keep at least one image model enabled.');
        }
        const previous = new Map(models.map((model) => [model.id, model]));
        models = patch.models.map((model) => ({
          ...(previous.get(model.id) as ImageModelState),
          enabled: model.enabled,
        }));
      }
    }
    this.saveModels(models);
    return this.getPublicConfig();
  }

  private markExhausted(modelId: string, reason: string): void {
    const models = this.loadModels().map((model) =>
      model.id === modelId
        ? {
            ...model,
            exhausted: true,
            exhaustedAt: this.now().toISOString(),
            exhaustedReason: cleanReason(reason) || 'The model reported that it is exhausted.',
          }
        : model,
    );
    this.saveModels(models);
  }

  private async storeGeneratedImage(
    prompt: string,
    buffer: Buffer,
  ): Promise<{ ok: true; asset: AssetRecord } | { ok: false; error: string }> {
    try {
      const meta = await sharp(buffer).metadata();
      if (!meta.width || !meta.height) throw new Error('The generated image has no dimensions.');
      let output = buffer;
      let mime = meta.format === 'jpeg' ? 'image/jpeg' : meta.format === 'webp' ? 'image/webp' : meta.format === 'png' ? 'image/png' : '';
      let ext = mime === 'image/jpeg' ? 'jpg' : mime === 'image/webp' ? 'webp' : mime === 'image/png' ? 'png' : '';
      if (!mime || !ext) {
        output = await sharp(buffer).png().toBuffer();
        mime = 'image/png';
        ext = 'png';
      }
      const asset = this.store.createAsset({
        filename: `generated-${slugify(prompt)}.${ext}`,
        mime,
        buffer: output,
        width: meta.width,
        height: meta.height,
        ext,
      });
      return { ok: true, asset };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message.slice(0, 200) : 'The generated image could not be read.',
      };
    }
  }

  async generateImage(prompt: string): Promise<GenerateImageResult> {
    const { key } = this.resolveApiKey();
    if (!key) {
      return {
        ok: false,
        kind: 'config',
        error: 'No Gemini API key is configured. Add one in Image generation settings.',
        attempts: [],
      };
    }
    const eligible = this.getEligibleModels();
    if (eligible.length === 0) {
      return {
        ok: false,
        kind: 'config',
        error: 'All image models are disabled or marked exhausted. Enable one or reset exhausted models in settings.',
        attempts: [],
      };
    }

    const attempts: ModelAttempt[] = [];
    for (const model of eligible) {
      const result = await requestGeminiImage({
        model: model.id,
        prompt,
        apiKey: key,
        fetchImpl: this.deps.fetchImpl,
        apiBase: this.getApiBase(),
        timeoutMs: this.deps.timeoutMs,
      });

      if (result.ok) {
        const stored = await this.storeGeneratedImage(prompt, result.buffer);
        if (stored.ok) {
          return { ok: true, asset: stored.asset, model: model.id, attempts };
        }
        attempts.push({ model: model.id, kind: 'invalid', error: stored.error });
        continue;
      }

      attempts.push({ model: model.id, kind: result.kind, error: result.error });
      if (result.kind === 'exhausted') {
        this.markExhausted(model.id, result.error);
        continue;
      }
      if (result.kind === 'auth' || result.kind === 'prompt') {
        return { ok: false, kind: result.kind, error: result.error, attempts };
      }
      // Transient or malformed output: try the next model without marking this
      // one as exhausted.
    }

    const allExhausted = attempts.length > 0 && attempts.every((attempt) => attempt.kind === 'exhausted');
    if (allExhausted) {
      return {
        ok: false,
        kind: 'exhausted',
        error: 'All enabled image models are exhausted. Reset exhausted models or add another enabled model in settings.',
        attempts,
      };
    }
    const last = attempts[attempts.length - 1];
    return {
      ok: false,
      kind: last?.kind ?? 'invalid',
      error: last?.error ?? 'Image generation failed.',
      attempts,
    };
  }
}

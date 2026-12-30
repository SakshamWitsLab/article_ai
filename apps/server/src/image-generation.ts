import { randomInt } from 'node:crypto';
import sharp from 'sharp';
import type { AssetRecord, Store } from './store.ts';

export const CLOUDFLARE_PROVIDER = 'cloudflare';
export const CLOUDFLARE_IMAGE_MODEL = '@cf/black-forest-labs/flux-1-schnell';

const ACCOUNT_SETTING = 'image_generation.cloudflare_account_id';
const TOKEN_SETTING = 'image_generation.cloudflare_api_token';
const DEFAULT_API_BASE = 'https://api.cloudflare.com/client/v4';
const REQUEST_TIMEOUT_MS = 120_000;

export type CredentialSource = 'ui' | 'env' | 'none';

export interface PublicImageConfig {
  provider: typeof CLOUDFLARE_PROVIDER;
  accountId: {
    configured: boolean;
    source: CredentialSource;
    value: string;
  };
  apiToken: {
    configured: boolean;
    source: CredentialSource;
    masked: string;
  };
  model: string;
  configured: boolean;
}

export interface ImageConfigPatch {
  accountId?: string;
  apiToken?: string;
  clearCredentials?: boolean;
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
  /** Override the Cloudflare API base URL, e.g. http://127.0.0.1:9999 in tests. */
  apiBase?: string;
  timeoutMs?: number;
  /** Injectable environment, mainly for tests. */
  env?: NodeJS.ProcessEnv;
}

export type CloudflareImageResponse =
  | { ok: true; buffer: Buffer; mime: string }
  | { ok: false; kind: Exclude<ImageFailureKind, 'config'>; error: string; status?: number };

function maskKey(key: string): string {
  if (!key) return '';
  if (key.length <= 4) return '••••';
  return `••••${key.slice(-4)}`;
}

function cleanReason(reason: string): string {
  return reason.replace(/\s+/g, ' ').trim().slice(0, 300);
}

function classifyFailure(status: number | null, message: string): Exclude<ImageFailureKind, 'config'> {
  if (status === 401 || /invalid api token|unauthori[sz]ed|authentication|10000/i.test(message)) return 'auth';
  if (status === 403 || /permission|forbidden|10001/i.test(message)) return 'auth';
  if (
    status === 429 ||
    /neuron|daily|quota|rate.?limit|too many requests|limit (?:has been )?reached|exceeded/i.test(message)
  ) {
    return 'exhausted';
  }
  if (status !== null && status >= 500) return 'transient';
  if (/SAFETY|PROHIBITED_CONTENT|BLOCKED|policy|unsafe|nsfw|sensitive/i.test(message)) return 'prompt';
  return 'prompt';
}

function parseErrorMessage(status: number, raw: string, response: Response): string {
  if (raw) {
    try {
      const data = JSON.parse(raw);
      const errors: any[] = Array.isArray(data?.errors) ? data.errors : [];
      const joined = errors
        .map((error) => (typeof error === 'string' ? error : error?.message))
        .filter((message): message is string => typeof message === 'string' && message.trim().length > 0)
        .join('; ');
      if (joined) return cleanReason(joined);
      if (typeof data?.error === 'string') return cleanReason(data.error);
      if (typeof data?.error?.message === 'string') return cleanReason(data.error.message);
      if (typeof data?.message === 'string') return cleanReason(data.message);
    } catch {
      // Not JSON.
    }
  }
  return cleanReason(raw) || cleanReason(response.statusText) || `Request failed (${status}).`;
}

function decodeImage(data: any): { buffer: Buffer; mime: string } | null {
  const raw = data?.result?.image ?? data?.image ?? data?.result?.images?.[0];
  if (typeof raw !== 'string' || !raw) return null;
  const dataUri = /^data:(image\/[a-z0-9.+-]+);base64,(.*)$/i.exec(raw);
  const mime = dataUri?.[1] ?? 'image/jpeg';
  const base64 = dataUri?.[2] ?? raw;
  try {
    const buffer = Buffer.from(base64, 'base64');
    if (buffer.byteLength === 0) return null;
    return { buffer, mime };
  } catch {
    return null;
  }
}

/**
 * Ask Cloudflare Workers AI for a single FLUX.1 [schnell] image.
 * Uses the REST endpoint with the account ID and an API token.
 */
export async function requestCloudflareImage(input: {
  accountId: string;
  apiToken: string;
  prompt: string;
  model?: string;
  apiBase?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<CloudflareImageResponse> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const apiBase = (input.apiBase ?? DEFAULT_API_BASE).replace(/\/+$/, '');
  const model = input.model ?? CLOUDFLARE_IMAGE_MODEL;
  const url = `${apiBase}/accounts/${encodeURIComponent(input.accountId)}/ai/run/${model}`;
  const timeoutMs = input.timeoutMs ?? REQUEST_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${input.apiToken}`,
      },
      body: JSON.stringify({
        prompt: input.prompt.slice(0, 2048),
        steps: 4,
        seed: randomInt(1, 2_147_483_647),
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

  const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
  if (!response.ok) {
    const raw = await response.text().catch(() => '');
    const message = parseErrorMessage(response.status, raw, response);
    return {
      ok: false,
      kind: classifyFailure(response.status, message),
      error: message,
      status: response.status,
    };
  }

  if (contentType.startsWith('image/')) {
    try {
      const buffer = Buffer.from(await response.arrayBuffer());
      if (buffer.byteLength === 0) return { ok: false, kind: 'invalid', error: 'The model returned an empty image.' };
      return { ok: true, buffer, mime: contentType.split(';')[0]!.trim() };
    } catch {
      return { ok: false, kind: 'invalid', error: 'The model returned an unreadable image.' };
    }
  }

  let data: any = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  if (!data || typeof data !== 'object') {
    return { ok: false, kind: 'invalid', error: 'The model returned an unreadable response.' };
  }
  if (data.success === false) {
    const message = parseErrorMessage(response.status, JSON.stringify(data), response);
    return { ok: false, kind: classifyFailure(null, message), error: message, status: response.status };
  }
  const decoded = decodeImage(data);
  if (!decoded) {
    return { ok: false, kind: 'invalid', error: 'The model returned no image.' };
  }
  return { ok: true, buffer: decoded.buffer, mime: decoded.mime };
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

  private getEnv(): NodeJS.ProcessEnv {
    return this.deps.env ?? process.env;
  }

  private getApiBase(): string | undefined {
    if (this.deps.apiBase) return this.deps.apiBase;
    return this.getEnv().STET_CLOUDFLARE_API_BASE || this.getEnv().CLOUDFLARE_API_BASE;
  }

  resolveCredentials(): {
    accountId: string;
    accountIdSource: CredentialSource;
    apiToken: string;
    apiTokenSource: CredentialSource;
  } {
    const uiAccount = this.store.getSetting(ACCOUNT_SETTING)?.trim() ?? '';
    const envAccount = (this.getEnv().CLOUDFLARE_ACCOUNT_ID || this.getEnv().CF_ACCOUNT_ID || '').trim();
    const accountId = uiAccount || envAccount;
    const accountIdSource: CredentialSource = uiAccount ? 'ui' : envAccount ? 'env' : 'none';

    const uiToken = this.store.getSetting(TOKEN_SETTING)?.trim() ?? '';
    const envToken = (this.getEnv().CLOUDFLARE_API_TOKEN || this.getEnv().CF_API_TOKEN || '').trim();
    const apiToken = uiToken || envToken;
    const apiTokenSource: CredentialSource = uiToken ? 'ui' : envToken ? 'env' : 'none';

    return { accountId, accountIdSource, apiToken, apiTokenSource };
  }

  isConfigured(): boolean {
    const { accountId, apiToken } = this.resolveCredentials();
    return Boolean(accountId && apiToken);
  }

  getPublicConfig(): PublicImageConfig {
    const { accountId, accountIdSource, apiToken, apiTokenSource } = this.resolveCredentials();
    return {
      provider: CLOUDFLARE_PROVIDER,
      accountId: {
        configured: Boolean(accountId),
        source: accountIdSource,
        value: accountId,
      },
      apiToken: {
        configured: Boolean(apiToken),
        source: apiTokenSource,
        masked: maskKey(apiToken),
      },
      model: CLOUDFLARE_IMAGE_MODEL,
      configured: Boolean(accountId && apiToken),
    };
  }

  updateConfig(patch: ImageConfigPatch): PublicImageConfig {
    if (patch.clearCredentials) {
      this.store.deleteSetting(ACCOUNT_SETTING);
      this.store.deleteSetting(TOKEN_SETTING);
    }
    if (typeof patch.accountId === 'string') {
      const accountId = patch.accountId.trim();
      if (accountId.length > 200) throw new ImageConfigError('The Cloudflare account ID is too long.');
      if (accountId) this.store.setSetting(ACCOUNT_SETTING, accountId);
    }
    if (typeof patch.apiToken === 'string') {
      const token = patch.apiToken.trim();
      if (token.length > 400) throw new ImageConfigError('The Cloudflare API token is too long.');
      if (token) this.store.setSetting(TOKEN_SETTING, token);
    }
    return this.getPublicConfig();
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
    const { accountId, apiToken } = this.resolveCredentials();
    if (!accountId || !apiToken) {
      return {
        ok: false,
        kind: 'config',
        error: 'Cloudflare Workers AI is not configured. Add your Account ID and API Token in Image generation settings or .env.',
        attempts: [],
      };
    }

    const attempts: ModelAttempt[] = [];
    const result = await requestCloudflareImage({
      accountId,
      apiToken,
      prompt,
      model: CLOUDFLARE_IMAGE_MODEL,
      apiBase: this.getApiBase(),
      fetchImpl: this.deps.fetchImpl,
      timeoutMs: this.deps.timeoutMs,
    });
    if (!result.ok) {
      attempts.push({ model: CLOUDFLARE_IMAGE_MODEL, kind: result.kind, error: result.error });
      return { ok: false, kind: result.kind, error: result.error, attempts };
    }

    const stored = await this.storeGeneratedImage(prompt, result.buffer);
    if (!stored.ok) {
      attempts.push({ model: CLOUDFLARE_IMAGE_MODEL, kind: 'invalid', error: stored.error });
      return { ok: false, kind: 'invalid', error: stored.error, attempts };
    }
    return { ok: true, asset: stored.asset, model: CLOUDFLARE_IMAGE_MODEL, attempts };
  }
}

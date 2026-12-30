import type { ArticleRecord, ArticleStatus, ArticleSummary, TipTapDoc } from '@stet/shared';

export class ApiError extends Error {
  status: number;
  payload: Record<string, unknown>;

  constructor(message: string, status: number, payload: Record<string, unknown> = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.payload = payload;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, init);
  } catch {
    throw new ApiError('Cannot reach the local Stet server. Is it running?', 0);
  }
  const isJson = response.headers.get('content-type')?.includes('application/json');
  const payload = isJson ? ((await response.json().catch(() => ({}))) as Record<string, unknown>) : {};
  if (!response.ok) {
    const message = typeof payload.error === 'string' ? payload.error : `Request failed (${response.status}).`;
    throw new ApiError(message, response.status, payload);
  }
  return payload as T;
}

function jsonBody(value: unknown): RequestInit {
  return { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) };
}

export interface AssetResponse {
  id: string;
  filename: string;
  mime: string;
  size: number;
  width: number | null;
  height: number | null;
  createdAt: string;
  url: string;
}

export interface PairingCode {
  code: string;
  expiresAt: string;
}

export interface ArticlePatch {
  title?: string;
  subtitle?: string;
  content?: TipTapDoc;
  tags?: string[];
  status?: ArticleStatus;
  baseVersion?: number;
}

export interface ImageModelState {
  id: string;
  enabled: boolean;
  exhausted: boolean;
  exhaustedAt: string | null;
  exhaustedReason: string | null;
}

export interface ImageGenerationConfig {
  apiKey: {
    configured: boolean;
    source: 'ui' | 'env' | 'default' | 'none';
    masked: string;
  };
  models: ImageModelState[];
  defaultModels: string[];
}

export interface ImageGenerationPatch {
  apiKey?: string;
  clearApiKey?: boolean;
  models?: Array<{ id: string; enabled: boolean }>;
  resetExhausted?: boolean;
  resetModels?: boolean;
}

export interface GenerateImagesResult {
  article: ArticleRecord;
  generated: Array<{ description: string; assetId: string; model: string }>;
  failed: Array<{ description: string; error: string; kind?: string }>;
  markersFound: number;
  config: ImageGenerationConfig;
}

export const api = {
  async listArticles(status: ArticleStatus, q = ''): Promise<ArticleSummary[]> {
    const params = new URLSearchParams({ status });
    if (q.trim()) params.set('q', q.trim());
    const data = await request<{ articles: ArticleSummary[] }>(`/api/articles?${params.toString()}`);
    return data.articles;
  },

  async getArticle(id: string): Promise<ArticleRecord> {
    const data = await request<{ article: ArticleRecord }>(`/api/articles/${encodeURIComponent(id)}`);
    return data.article;
  },

  async createArticle(input: { title?: string; subtitle?: string; content?: TipTapDoc; tags?: string[] } = {}): Promise<ArticleRecord> {
    const data = await request<{ article: ArticleRecord }>('/api/articles', { method: 'POST', ...jsonBody(input) });
    return data.article;
  },

  async updateArticle(id: string, patch: ArticlePatch): Promise<ArticleRecord> {
    const data = await request<{ article: ArticleRecord }>(`/api/articles/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      ...jsonBody(patch),
    });
    return data.article;
  },

  async duplicateArticle(id: string): Promise<ArticleRecord> {
    const data = await request<{ article: ArticleRecord }>(`/api/articles/${encodeURIComponent(id)}/duplicate`, { method: 'POST' });
    return data.article;
  },

  async archiveArticle(id: string): Promise<ArticleRecord> {
    const data = await request<{ article: ArticleRecord }>(`/api/articles/${encodeURIComponent(id)}/archive`, { method: 'POST' });
    return data.article;
  },

  async restoreArticle(id: string): Promise<ArticleRecord> {
    const data = await request<{ article: ArticleRecord }>(`/api/articles/${encodeURIComponent(id)}/restore`, { method: 'POST' });
    return data.article;
  },

  async deleteArticle(id: string): Promise<void> {
    await request<{ ok: boolean }>(`/api/articles/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  async uploadAsset(file: File): Promise<AssetResponse> {
    const form = new FormData();
    form.append('file', file, file.name);
    const data = await request<{ asset: AssetResponse }>('/api/assets', { method: 'POST', body: form });
    return data.asset;
  },

  async createPairingCode(): Promise<PairingCode> {
    return request<PairingCode>('/api/extension/pairing-code', { method: 'POST' });
  },

  async getImageGenerationConfig(): Promise<ImageGenerationConfig> {
    const data = await request<{ config: ImageGenerationConfig }>('/api/image-generation/config');
    return data.config;
  },

  async updateImageGenerationConfig(patch: ImageGenerationPatch): Promise<ImageGenerationConfig> {
    const data = await request<{ config: ImageGenerationConfig }>('/api/image-generation/config', {
      method: 'PATCH',
      ...jsonBody(patch),
    });
    return data.config;
  },

  async generateImages(articleId: string, input: { baseVersion?: number } = {}): Promise<GenerateImagesResult> {
    return request<GenerateImagesResult>(`/api/articles/${encodeURIComponent(articleId)}/generate-images`, {
      method: 'POST',
      ...jsonBody(input),
    });
  },
};

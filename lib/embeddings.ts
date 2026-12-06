import type {
  NvidiaEmbedModelId,
  NvidiaEncodingFormat,
  NvidiaInputType,
  NvidiaTruncateMode,
} from './types.ts';

export const NVIDIA_EMBEDDINGS_URL =
  'https://integrate.api.nvidia.com/v1/embeddings';

export const DEFAULT_NVIDIA_EMBED_MODEL: NvidiaEmbedModelId =
  'nvidia/nemotron-3.5-embed-1b';

export const NVIDIA_EMBED_MODELS: Array<{
  id: NvidiaEmbedModelId;
  label: string;
  requiresInputType: boolean;
  summary: string;
}> = [
  {
    id: 'nvidia/nemotron-3.5-embed-1b',
    label: 'nvidia/nemotron-3.5-embed-1b',
    requiresInputType: true,
    summary: 'NVIDIA NIM · 2048d · query/passage modu',
  },
  {
    id: 'nvidia/nemotron-3.5-embed-8b',
    label: 'nvidia/nemotron-3.5-embed-8b',
    requiresInputType: true,
    summary: 'NVIDIA NIM · 4096d · yüksek doğruluk',
  },
  {
    id: 'baai/bge-m3',
    label: 'baai/bge-m3',
    requiresInputType: false,
    summary: 'NIM / FastAPI / TEI · 1024d · 100+ dil · Hibrit uyumlu',
  },
  {
    id: 'nomic-embed-text',
    label: 'nomic-embed-text',
    requiresInputType: false,
    summary: 'Özel /v1/embeddings · 768d hızlı yoğun vektör',
  },
];

export function isAllowedNvidiaModel(model: string): boolean {
  return model.trim().length > 0;
}

export function resolveActiveNvidiaModel(model: string): NvidiaEmbedModelId {
  const trimmed = model.trim();
  return trimmed || DEFAULT_NVIDIA_EMBED_MODEL;
}

export function normalizeEmbedEndpointUrl(rawUrl?: string): string {
  const trimmed = (rawUrl ?? '').trim();
  if (!trimmed) return NVIDIA_EMBEDDINGS_URL;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
  } catch {
    // ignore invalid URL and fall back
  }
  return NVIDIA_EMBEDDINGS_URL;
}

export function endpointRequiresApiKey(endpointUrl: string): boolean {
  return endpointUrl.toLowerCase().includes('integrate.api.nvidia.com');
}

export function modelRequiresInputType(model: NvidiaEmbedModelId): boolean {
  const found = NVIDIA_EMBED_MODELS.find((m) => m.id === model);
  if (found) return found.requiresInputType;
  const lower = model.toLowerCase();
  return (
    lower.includes('nv-embed') ||
    lower.includes('embed-qa') ||
    lower.includes('nemotron') ||
    lower.includes('nemoretriever')
  );
}

export function buildNvidiaEmbedPayload(params: {
  model: NvidiaEmbedModelId;
  inputs: string[];
  inputType?: NvidiaInputType;
  encodingFormat?: NvidiaEncodingFormat;
  truncate?: NvidiaTruncateMode;
  omitInputType?: boolean;
  omitTruncate?: boolean;
}): Record<string, unknown> {
  const encodingFormat: NvidiaEncodingFormat =
    params.encodingFormat === 'base64' ? 'base64' : 'float';
  const truncate: NvidiaTruncateMode =
    params.truncate === 'START' || params.truncate === 'NONE'
      ? params.truncate
      : 'END';

  const payload: Record<string, unknown> = {
    model: params.model,
    input: params.inputs,
    encoding_format: encodingFormat,
  };

  if (!params.omitTruncate) {
    payload.truncate = truncate;
  }

  if (!params.omitInputType && modelRequiresInputType(params.model)) {
    payload.input_type = params.inputType ?? 'query';
  }

  return payload;
}

interface NvidiaRawEmbeddingItem {
  embedding?: number[] | string;
  index?: number;
}

export interface EmbedApiRawResponse {
  data?: NvidiaRawEmbeddingItem[];
  embeddings?: number[][];
  embedding?: number[];
  usage?: { total_tokens?: number };
  detail?: string;
  message?: string;
  title?: string;
  error?: string | { message?: string };
}

export function parseEmbedApiResponse(
  data: EmbedApiRawResponse,
  usedModel: NvidiaEmbedModelId
): {
  vectors: number[][];
  base64Strings: string[];
  totalTokens?: number;
  usedModel: NvidiaEmbedModelId;
} {
  const vectors: number[][] = [];
  const base64Strings: string[] = [];

  if (Array.isArray(data.data)) {
    const sorted = [...data.data].sort(
      (a, b) => (a.index ?? 0) - (b.index ?? 0)
    );
    for (const item of sorted) {
      if (typeof item.embedding === 'string') {
        base64Strings.push(item.embedding);
        const buf = Buffer.from(item.embedding, 'base64');
        const floats: number[] = [];
        for (let i = 0; i + 3 < buf.length; i += 4) {
          floats.push(buf.readFloatLE(i));
        }
        vectors.push(floats);
      } else if (Array.isArray(item.embedding)) {
        vectors.push(item.embedding);
      } else {
        vectors.push([]);
      }
    }
  } else if (Array.isArray(data.embeddings)) {
    for (const vec of data.embeddings) {
      vectors.push(Array.isArray(vec) ? vec : []);
    }
  } else if (Array.isArray(data.embedding)) {
    vectors.push(data.embedding);
  }

  return {
    vectors,
    base64Strings,
    totalTokens: data.usage?.total_tokens,
    usedModel,
  };
}

async function performSingleNvidiaRequest(params: {
  apiKey?: string | null;
  endpointUrl?: string;
  model: NvidiaEmbedModelId;
  inputs: string[];
  inputType: NvidiaInputType;
  encodingFormat?: NvidiaEncodingFormat;
  truncate?: NvidiaTruncateMode;
  omitInputType?: boolean;
  omitTruncate?: boolean;
}): Promise<{
  vectors: number[][];
  base64Strings: string[];
  totalTokens?: number;
  usedModel: NvidiaEmbedModelId;
}> {
  const url = normalizeEmbedEndpointUrl(params.endpointUrl);
  const payload = buildNvidiaEmbedPayload(params);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  if (params.apiKey?.trim()) {
    headers['Authorization'] = `Bearer ${params.apiKey.trim()}`;
  }

  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });

  const data = (await res.json()) as EmbedApiRawResponse;
  if (!res.ok) {
    const errMsg =
      data.detail ||
      data.message ||
      (typeof data.error === 'string' ? data.error : data.error?.message) ||
      data.title ||
      `Embedding API HTTP ${res.status} hatası döndürdü.`;
    const err = new Error(errMsg) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }

  return parseEmbedApiResponse(data, params.model);
}

export async function callNvidiaEmbeddingsApi(params: {
  apiKey?: string | null;
  endpointUrl?: string;
  model: NvidiaEmbedModelId | string;
  inputs: string[];
  inputType: NvidiaInputType;
  encodingFormat?: NvidiaEncodingFormat;
  truncate?: NvidiaTruncateMode;
}): Promise<{
  vectors: number[][];
  base64Strings: string[];
  totalTokens?: number;
  usedModel: NvidiaEmbedModelId;
}> {
  const activeModel = resolveActiveNvidiaModel(params.model);
  try {
    return await performSingleNvidiaRequest({
      ...params,
      model: activeModel,
    });
  } catch (err) {
    const msg = (err instanceof Error ? err.message : '').toLowerCase();
    if (
      msg.includes('input_type') ||
      msg.includes('truncate') ||
      msg.includes('extra fields')
    ) {
      return await performSingleNvidiaRequest({
        ...params,
        model: activeModel,
        omitInputType: msg.includes('input_type'),
        omitTruncate: msg.includes('truncate'),
      });
    }
    throw err;
  }
}

export function cosineSimilarity(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;

  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < len; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

export function vectorNorm(vec: number[]): number {
  let sum = 0;
  for (let i = 0; i < vec.length; i++) {
    sum += vec[i] * vec[i];
  }
  return Math.sqrt(sum);
}

export function chunkTerminalLines(
  rawText: string,
  linesPerChunk = 4,
  maxChunks = 0
): string[] {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  if (lines.length === 0) return [];

  const step = Math.max(1, linesPerChunk);
  const chunks: string[] = [];
  for (let i = 0; i < lines.length; i += step) {
    chunks.push(lines.slice(i, i + step).join('\n'));
  }
  return maxChunks > 0 ? chunks.slice(-maxChunks) : chunks;
}

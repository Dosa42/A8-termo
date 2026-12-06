import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { cosineSimilarity } from './embeddings.ts';
import type {
  NvidiaEmbedMatch,
  NvidiaEmbedModelId,
  VectorIndexStats,
} from './types.ts';

export interface IndexedChunk {
  id: string;
  path: string;
  chunkIndex: number;
  text: string;
  vector: number[];
  route?: string;
  fileHash?: string;
  updatedAt?: string;
}

interface PersistedVectorPayload {
  version: number;
  stats: VectorIndexStats;
  chunks: IndexedChunk[];
}

interface GlobalVectorStore {
  __zvmVectorChunks?: IndexedChunk[];
  __zvmVectorStats?: VectorIndexStats;
  __zvmVectorLoaded?: boolean;
  __zvmVectorMtimeMs?: number;
  __zvmVectorDbPathOverride?: string | null;
}

const store = globalThis as unknown as GlobalVectorStore;

export function getVectorDbFilePath(): string {
  if (store.__zvmVectorDbPathOverride) {
    return store.__zvmVectorDbPathOverride;
  }
  const envPath = process.env.ZVM_RAG_DB_PATH?.trim();
  if (envPath) {
    return path.resolve(envPath);
  }
  return path.resolve(process.cwd(), '.data', 'zvm-rag-db.json');
}

export function setVectorDbPathForTest(customPath: string | null): void {
  store.__zvmVectorDbPathOverride = customPath;
  store.__zvmVectorLoaded = false;
  store.__zvmVectorMtimeMs = 0;
  delete store.__zvmVectorChunks;
  delete store.__zvmVectorStats;
}

export function computeContentHash(text: string): string {
  return crypto
    .createHash('sha256')
    .update(text, 'utf8')
    .digest('hex')
    .slice(0, 16);
}

function defaultStats(): VectorIndexStats {
  return {
    rootPaths: [],
    fileCount: 0,
    chunkCount: 0,
    model: null,
    dimensions: 0,
    updatedAt: null,
    routes: {},
    endpointUrl: null,
  };
}

export function normalizeRouteName(rawRoute?: string): string {
  const clean = (rawRoute ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
  return clean || 'general';
}

function buildRouteCounts(chunks: IndexedChunk[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const chunk of chunks) {
    const route = normalizeRouteName(chunk.route);
    counts[route] = (counts[route] ?? 0) + 1;
  }
  return counts;
}

function computeStatsFromChunks(
  chunks: IndexedChunk[],
  rootPaths: string[],
  model: NvidiaEmbedModelId | null,
  endpointUrl?: string | null
): VectorIndexStats {
  const uniqueFiles = new Set(chunks.map((c) => c.path));
  const dimensions =
    chunks.find((c) => c.vector.length > 0)?.vector.length ?? 0;
  return {
    rootPaths,
    fileCount: uniqueFiles.size,
    chunkCount: chunks.length,
    model,
    dimensions,
    updatedAt:
      chunks.length > 0
        ? new Date().toLocaleTimeString('tr-TR', {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
          })
        : null,
    routes: buildRouteCounts(chunks),
    endpointUrl: endpointUrl ?? null,
  };
}

function hydrateFromDiskIfNeeded(): void {
  const dbPath = getVectorDbFilePath();
  try {
    if (!fs.existsSync(dbPath)) {
      if (!store.__zvmVectorLoaded) {
        store.__zvmVectorChunks = [];
        store.__zvmVectorStats = defaultStats();
        store.__zvmVectorLoaded = true;
        store.__zvmVectorMtimeMs = 0;
      }
      return;
    }

    const stat = fs.statSync(dbPath);
    if (
      store.__zvmVectorLoaded &&
      store.__zvmVectorMtimeMs === stat.mtimeMs
    ) {
      return;
    }

    const raw = fs.readFileSync(dbPath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<PersistedVectorPayload>;
    const chunks = Array.isArray(parsed.chunks) ? parsed.chunks : [];
    const stats = parsed.stats
      ? {
          ...defaultStats(),
          ...parsed.stats,
          routes: buildRouteCounts(chunks),
        }
      : computeStatsFromChunks(chunks, [], null);

    store.__zvmVectorChunks = chunks;
    store.__zvmVectorStats = stats;
    store.__zvmVectorLoaded = true;
    store.__zvmVectorMtimeMs = stat.mtimeMs;
  } catch {
    if (!store.__zvmVectorLoaded) {
      store.__zvmVectorChunks = [];
      store.__zvmVectorStats = defaultStats();
      store.__zvmVectorLoaded = true;
      store.__zvmVectorMtimeMs = 0;
    }
  }
}

function persistToDisk(chunks: IndexedChunk[], stats: VectorIndexStats): void {
  const dbPath = getVectorDbFilePath();
  try {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    const tmpPath = `${dbPath}.${process.pid}.tmp`;
    const payload: PersistedVectorPayload = {
      version: 2,
      stats,
      chunks,
    };
    fs.writeFileSync(tmpPath, JSON.stringify(payload), 'utf8');
    fs.renameSync(tmpPath, dbPath);
    const stat = fs.statSync(dbPath);
    store.__zvmVectorMtimeMs = stat.mtimeMs;
    store.__zvmVectorLoaded = true;
  } catch {
    // keep in-memory state if write fails
  }
}

export function getVectorIndexStats(): VectorIndexStats {
  hydrateFromDiskIfNeeded();
  return store.__zvmVectorStats ?? defaultStats();
}

export function getVectorChunks(route?: string): IndexedChunk[] {
  hydrateFromDiskIfNeeded();
  const all = store.__zvmVectorChunks ?? [];
  if (!route || route === 'all' || route === 'auto') return all;
  const target = normalizeRouteName(route);
  return all.filter((c) => normalizeRouteName(c.route) === target);
}

export function clearVectorIndex(route?: string): VectorIndexStats {
  hydrateFromDiskIfNeeded();
  if (!route || route === 'all') {
    store.__zvmVectorChunks = [];
    const empty = defaultStats();
    store.__zvmVectorStats = empty;
    persistToDisk([], empty);
    return empty;
  }

  const target = normalizeRouteName(route);
  const current = store.__zvmVectorChunks ?? [];
  const remaining = current.filter(
    (c) => normalizeRouteName(c.route) !== target
  );
  const prevStats = store.__zvmVectorStats ?? defaultStats();
  const nextStats = computeStatsFromChunks(
    remaining,
    remaining.length > 0 ? prevStats.rootPaths : [],
    remaining.length > 0 ? prevStats.model : null,
    remaining.length > 0 ? prevStats.endpointUrl : null
  );
  store.__zvmVectorChunks = remaining;
  store.__zvmVectorStats = nextStats;
  persistToDisk(remaining, nextStats);
  return nextStats;
}

export function updateVectorIndex(params: {
  chunks: IndexedChunk[];
  mode: 'replace' | 'append';
  rootPath: string;
  model: NvidiaEmbedModelId;
  route?: string;
  endpointUrl?: string | null;
}): VectorIndexStats {
  hydrateFromDiskIfNeeded();
  const defaultRoute = params.route
    ? normalizeRouteName(params.route)
    : undefined;

  const incoming = params.chunks.map((c) => ({
    ...c,
    route: normalizeRouteName(c.route ?? defaultRoute ?? 'general'),
    fileHash: c.fileHash ?? computeContentHash(c.text),
    updatedAt: c.updatedAt ?? new Date().toISOString(),
  }));

  const currentChunks = store.__zvmVectorChunks ?? [];
  const currentStats = store.__zvmVectorStats ?? defaultStats();
  const sameModel =
    !currentStats.model || currentStats.model === params.model;

  let baseChunks: IndexedChunk[] = [];
  if (params.mode === 'append' && sameModel) {
    const incomingPaths = new Set(
      incoming.map((c) => `${normalizeRouteName(c.route)}:${c.path}`)
    );
    baseChunks = currentChunks.filter(
      (c) => !incomingPaths.has(`${normalizeRouteName(c.route)}:${c.path}`)
    );
  }

  const merged = [...baseChunks, ...incoming];
  store.__zvmVectorChunks = merged;

  const prevRoots =
    params.mode === 'append' && sameModel ? currentStats.rootPaths : [];
  const rootPaths = Array.from(new Set([...prevRoots, params.rootPath]));

  const stats = computeStatsFromChunks(
    merged,
    rootPaths,
    params.model,
    params.endpointUrl ?? currentStats.endpointUrl ?? null
  );
  store.__zvmVectorStats = stats;
  persistToDisk(merged, stats);
  return stats;
}

export function tokenizeSearchText(input: string): string[] {
  return input
    .toLowerCase()
    .split(/[^a-z0-9çğıöşü_.-]+/i)
    .flatMap((token) => {
      const cleaned = token.replace(/^[._-]+|[._-]+$/g, '');
      if (cleaned.length < 2) return [];
      const parts = cleaned.split(/[._/-]+/).filter((p) => p.length >= 2);
      return parts.length > 1 ? [cleaned, ...parts] : [cleaned];
    });
}

export function computeKeywordScore(
  queryText: string,
  chunkText: string,
  chunkPath: string,
  idfMap?: Map<string, number>
): number {
  const queryLower = queryText.trim().toLowerCase();
  if (!queryLower) return 0;

  const queryTokens = Array.from(new Set(tokenizeSearchText(queryLower)));
  if (queryTokens.length === 0) return 0;

  const hayText = chunkText.toLowerCase();
  const hayPath = chunkPath.toLowerCase();
  const docTokens = tokenizeSearchText(`${hayPath} ${hayText}`);
  const tf = new Map<string, number>();
  for (const tok of docTokens) {
    tf.set(tok, (tf.get(tok) ?? 0) + 1);
  }

  const k1 = 1.5;
  const b = 0.75;
  const avgDocLen = 120;
  const docLen = Math.max(1, docTokens.length);

  let rawScore = 0;
  let maxPossible = 0;

  for (const qt of queryTokens) {
    const idf = idfMap?.get(qt) ?? 1.2;
    maxPossible += idf * 2.5;

    const count = tf.get(qt) ?? 0;
    if (count > 0) {
      const bm25Term =
        (idf * (count * (k1 + 1))) /
        (count + k1 * (1 - b + b * (docLen / avgDocLen)));
      rawScore += bm25Term;
    } else if (hayText.includes(qt) || hayPath.includes(qt)) {
      rawScore += idf * 0.75;
    }

    if (hayPath.includes(qt)) {
      rawScore += idf * 0.45;
    }
  }

  if (queryLower.length >= 4 && hayText.includes(queryLower)) {
    rawScore += maxPossible * 0.25;
  }

  if (maxPossible <= 0) return 0;
  return Math.min(1, Math.max(0, rawScore / maxPossible));
}

function buildIdfMap(chunks: IndexedChunk[]): Map<string, number> {
  const df = new Map<string, number>();
  const totalDocs = Math.max(1, chunks.length);
  for (const chunk of chunks) {
    const unique = new Set(tokenizeSearchText(`${chunk.path} ${chunk.text}`));
    for (const tok of unique) {
      df.set(tok, (df.get(tok) ?? 0) + 1);
    }
  }
  const idf = new Map<string, number>();
  for (const [tok, count] of df.entries()) {
    idf.set(tok, Math.log(1 + (totalDocs - count + 0.5) / (count + 0.5)));
  }
  return idf;
}

export function searchVectorIndex(params: {
  queryVector?: number[];
  queryText?: string;
  route?: string;
  topK?: number;
  minScore?: number;
  hybridWeight?: number;
}): NvidiaEmbedMatch[] {
  const chunks = getVectorChunks(params.route);
  if (chunks.length === 0) return [];

  const hasVector = Boolean(params.queryVector && params.queryVector.length > 0);
  const queryText = (params.queryText ?? '').trim();
  if (!hasVector && !queryText) return [];

  const rawWeight =
    typeof params.hybridWeight === 'number' && Number.isFinite(params.hybridWeight)
      ? Math.max(0, Math.min(1, params.hybridWeight))
      : 0.72;
  const vectorWeight = hasVector ? (queryText ? rawWeight : 1) : 0;
  const keywordWeight = queryText ? 1 - vectorWeight : 0;

  const minScore = Number.isFinite(params.minScore)
    ? Number(params.minScore)
    : 0;
  const requestedTopK = params.topK;
  const limit =
    requestedTopK === 0
      ? chunks.length
      : Math.max(1, Math.round(requestedTopK ?? 8));

  const idfMap = queryText ? buildIdfMap(chunks) : undefined;

  return chunks
    .map((chunk) => {
      const rawCosine =
        hasVector && chunk.vector.length > 0
          ? cosineSimilarity(params.queryVector ?? [], chunk.vector)
          : 0;
      const vectorScore = Math.max(0, Math.min(1, rawCosine));
      const keywordScore = queryText
        ? computeKeywordScore(queryText, chunk.text, chunk.path, idfMap)
        : 0;

      const combined = Number(
        (vectorWeight * vectorScore + keywordWeight * keywordScore).toFixed(4)
      );

      const matchType: NvidiaEmbedMatch['matchType'] =
        vectorWeight > 0 && keywordWeight > 0
          ? 'hybrid'
          : vectorWeight > 0
            ? 'vector'
            : 'keyword';

      return {
        index: chunk.chunkIndex,
        path: chunk.path,
        route: normalizeRouteName(chunk.route),
        text: chunk.text,
        score: combined,
        vectorScore: Number(vectorScore.toFixed(4)),
        keywordScore: Number(keywordScore.toFixed(4)),
        matchType,
      };
    })
    .filter((item) => item.score >= minScore)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

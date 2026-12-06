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
}

interface GlobalVectorStore {
  __zvmVectorChunks?: IndexedChunk[];
  __zvmVectorStats?: VectorIndexStats;
}

const store = globalThis as unknown as GlobalVectorStore;

function defaultStats(): VectorIndexStats {
  return {
    rootPaths: [],
    fileCount: 0,
    chunkCount: 0,
    model: null,
    dimensions: 0,
    updatedAt: null,
  };
}

export function getVectorIndexStats(): VectorIndexStats {
  return store.__zvmVectorStats ?? defaultStats();
}

export function getVectorChunks(): IndexedChunk[] {
  return store.__zvmVectorChunks ?? [];
}

export function clearVectorIndex(): VectorIndexStats {
  store.__zvmVectorChunks = [];
  const empty = defaultStats();
  store.__zvmVectorStats = empty;
  return empty;
}

export function updateVectorIndex(params: {
  chunks: IndexedChunk[];
  mode: 'replace' | 'append';
  rootPath: string;
  model: NvidiaEmbedModelId;
}): VectorIndexStats {
  const prevChunks =
    params.mode === 'append' &&
    store.__zvmVectorStats?.model === params.model
      ? getVectorChunks()
      : [];

  const merged = [...prevChunks, ...params.chunks];
  store.__zvmVectorChunks = merged;

  const uniqueFiles = new Set(merged.map((c) => c.path));
  const prevRoots =
    params.mode === 'append' && store.__zvmVectorStats?.model === params.model
      ? store.__zvmVectorStats.rootPaths
      : [];
  const rootPaths = Array.from(new Set([...prevRoots, params.rootPath]));
  const dimensions = merged[0]?.vector.length ?? 0;

  const stats: VectorIndexStats = {
    rootPaths,
    fileCount: uniqueFiles.size,
    chunkCount: merged.length,
    model: params.model,
    dimensions,
    updatedAt: new Date().toLocaleTimeString('tr-TR', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }),
  };
  store.__zvmVectorStats = stats;
  return stats;
}

export function searchVectorIndex(params: {
  queryVector: number[];
  topK?: number;
  minScore?: number;
}): NvidiaEmbedMatch[] {
  const chunks = getVectorChunks();
  if (chunks.length === 0 || params.queryVector.length === 0) return [];

  const topK = Math.max(1, Math.min(20, Math.round(params.topK ?? 5)));
  const minScore = Number.isFinite(params.minScore)
    ? Number(params.minScore)
    : 0;

  return chunks
    .map((chunk) => ({
      index: chunk.chunkIndex,
      path: chunk.path,
      text: chunk.text,
      score: cosineSimilarity(params.queryVector, chunk.vector),
    }))
    .filter((item) => item.score >= minScore)
    .sort((a, b) => b.score - a.score)
    .slice(0, topK);
}

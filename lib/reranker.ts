import { endpointRequiresApiKey } from './embeddings.ts';
import { tokenizeSearchText } from './vector-index.ts';
import type { NvidiaEmbedMatch, RerankerConfig } from './types.ts';

export const DEFAULT_NVIDIA_RERANK_URL =
  'https://ai.api.nvidia.com/v1/retrieval/nvidia/llama-3.2-nv-rerankqa-1b-v2/reranking';

export function localRrfRerank(
  query: string,
  candidates: NvidiaEmbedMatch[],
  topK: number
): NvidiaEmbedMatch[] {
  if (candidates.length === 0) return [];
  const limit =
    topK === 0 ? candidates.length : Math.max(1, Math.round(topK));
  const queryLower = query.trim().toLowerCase();
  const queryTokens = Array.from(new Set(tokenizeSearchText(queryLower)));

  // Build token bigrams for phrase proximity boost
  const queryBigrams: string[] = [];
  for (let i = 0; i + 1 < queryTokens.length; i++) {
    queryBigrams.push(`${queryTokens[i]} ${queryTokens[i + 1]}`);
  }

  // Secondary rank by keywordScore to compute RRF between dense/hybrid rank & lexical rank
  const byKeyword = [...candidates]
    .map((c, idx) => ({ idx, kw: c.keywordScore ?? 0 }))
    .sort((a, b) => b.kw - a.kw);
  const kwRankByIdx = new Map<number, number>();
  byKeyword.forEach((item, rank) => kwRankByIdx.set(item.idx, rank));

  const scored = candidates.map((cand, baseRank) => {
    const rrfK = 60;
    const rrfBase = 1 / (rrfK + baseRank + 1);
    const kwRank = kwRankByIdx.get(baseRank) ?? baseRank;
    const rrfKw = 1 / (rrfK + kwRank + 1);
    const rrfNormalized = ((rrfBase + rrfKw) / (2 / (rrfK + 1))); // [0..1]

    const textLower = `${cand.path ?? ''} ${cand.text}`.toLowerCase();
    let tokenCoverage = 0;
    if (queryTokens.length > 0) {
      const hits = queryTokens.filter((t) => textLower.includes(t)).length;
      tokenCoverage = hits / queryTokens.length;
    }

    let bigramBoost = 0;
    if (queryBigrams.length > 0) {
      const bgHits = queryBigrams.filter((bg) => textLower.includes(bg)).length;
      bigramBoost = (bgHits / queryBigrams.length) * 0.2;
    }

    const exactPhraseBoost =
      queryLower.length >= 4 && textLower.includes(queryLower) ? 0.18 : 0;

    const rerankScore = Number(
      Math.min(
        1,
        Math.max(
          0,
          0.42 * cand.score +
            0.25 * rrfNormalized +
            0.25 * tokenCoverage +
            bigramBoost +
            exactPhraseBoost
        )
      ).toFixed(4)
    );

    return {
      ...cand,
      rerankScore,
      score: rerankScore,
    };
  });

  scored.sort((a, b) => (b.rerankScore ?? b.score) - (a.rerankScore ?? a.score));
  return scored.slice(0, limit);
}

interface HttpRerankRawResponse {
  rankings?: Array<{ index?: number; logit?: number; score?: number }>;
  results?: Array<{
    index?: number;
    relevance_score?: number;
    score?: number;
  }>;
  detail?: string;
  message?: string;
  error?: string | { message?: string };
}

function sigmoid(x: number): number {
  return 1 / (1 + Math.exp(-x));
}

export async function rerankMatches(params: {
  query: string;
  candidates: NvidiaEmbedMatch[];
  topK: number;
  config: RerankerConfig;
  apiKey?: string | null;
}): Promise<{
  matches: NvidiaEmbedMatch[];
  rerankUsed: boolean;
  rerankMode: string;
  warning?: string;
}> {
  const { query, candidates, topK, config, apiKey } = params;
  if (!config.enabled || candidates.length === 0) {
    const limit =
      topK === 0 ? candidates.length : Math.max(1, Math.round(topK));
    return {
      matches: candidates.slice(0, limit),
      rerankUsed: false,
      rerankMode: 'disabled',
    };
  }

  if (config.mode !== 'http-rerank') {
    return {
      matches: localRrfRerank(query, candidates, topK),
      rerankUsed: true,
      rerankMode: 'local-rrf',
    };
  }

  const endpointUrl =
    config.endpointUrl.trim() || DEFAULT_NVIDIA_RERANK_URL;
  const needsKey = endpointRequiresApiKey(endpointUrl);
  if (needsKey && !apiKey) {
    return {
      matches: localRrfRerank(query, candidates, topK),
      rerankUsed: true,
      rerankMode: 'local-rrf-fallback',
      warning:
        'HTTP Reranker için NVIDIA API anahtarı bulunamadı; yerel RRF reranker kullanıldı.',
    };
  }

  const isNvidiaEndpoint = endpointUrl
    .toLowerCase()
    .includes('nvidia.com');
  const payload = isNvidiaEndpoint
    ? {
        model: config.model || 'nvidia/llama-3.2-nv-rerankqa-1b-v2',
        query: { text: query },
        passages: candidates.map((c) => ({ text: c.text })),
        truncate: 'END',
      }
    : {
        model: config.model || 'BAAI/bge-reranker-v2-m3',
        query,
        documents: candidates.map((c) => c.text),
        top_n:
          topK === 0 ? candidates.length : Math.max(1, Math.round(topK)),
      };

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  if (apiKey?.trim()) {
    headers['Authorization'] = `Bearer ${apiKey.trim()}`;
  }

  try {
    const res = await fetch(endpointUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });
    const data = (await res.json()) as HttpRerankRawResponse;
    if (!res.ok) {
      const errMsg =
        data.detail ||
        data.message ||
        (typeof data.error === 'string' ? data.error : data.error?.message) ||
        `HTTP ${res.status}`;
      throw new Error(errMsg);
    }

    const scoreMap = new Map<number, number>();
    if (Array.isArray(data.rankings)) {
      for (const r of data.rankings) {
        if (typeof r.index === 'number') {
          const val =
            typeof r.score === 'number'
              ? r.score
              : typeof r.logit === 'number'
                ? sigmoid(r.logit)
                : 0;
          scoreMap.set(r.index, Number(val.toFixed(4)));
        }
      }
    } else if (Array.isArray(data.results)) {
      for (const r of data.results) {
        if (typeof r.index === 'number') {
          const val =
            typeof r.relevance_score === 'number'
              ? r.relevance_score
              : typeof r.score === 'number'
                ? r.score
                : 0;
          scoreMap.set(r.index, Number(val.toFixed(4)));
        }
      }
    }

    if (scoreMap.size === 0) {
      throw new Error('Rerank yanıtı boş döndü.');
    }

    const limit =
      topK === 0 ? candidates.length : Math.max(1, Math.round(topK));
    const reranked = candidates
      .map((cand, idx) => {
        const rs = scoreMap.get(idx) ?? cand.score;
        return {
          ...cand,
          rerankScore: rs,
          score: rs,
        };
      })
      .sort((a, b) => (b.rerankScore ?? 0) - (a.rerankScore ?? 0))
      .slice(0, limit);

    return {
      matches: reranked,
      rerankUsed: true,
      rerankMode: `http-rerank (${endpointUrl})`,
    };
  } catch (err) {
    const msg =
      err instanceof Error ? err.message : 'Rerank isteği başarısız oldu';
    return {
      matches: localRrfRerank(query, candidates, topK),
      rerankUsed: true,
      rerankMode: 'local-rrf-fallback',
      warning: `HTTP Reranker yanıt vermedi (${msg}); yerel RRF reranker kullanıldı.`,
    };
  }
}

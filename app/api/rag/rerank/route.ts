import { NextRequest, NextResponse } from 'next/server';
import { getEffectiveNvidiaKey } from '@/lib/nvidia-key-store';
import { DEFAULT_NVIDIA_RERANK_URL, rerankMatches } from '@/lib/reranker';
import { getPipelineConfig } from '@/lib/semantic-router';
import type { NvidiaEmbedMatch, RerankerConfig } from '@/lib/types';

export async function GET() {
  const config = getPipelineConfig().reranker;
  return NextResponse.json({
    endpoint: '/api/rag/rerank',
    defaultNvidiaRerankUrl: DEFAULT_NVIDIA_RERANK_URL,
    config,
  });
}

interface RerankDocumentInput {
  text?: string;
  path?: string;
  score?: number;
  route?: string;
  index?: number;
}

interface RerankPostBody {
  query?: string;
  documents?: Array<string | RerankDocumentInput>;
  topK?: number;
  mode?: 'local-rrf' | 'http-rerank';
  endpointUrl?: string;
  model?: string;
}

export async function POST(req: NextRequest) {
  let body: RerankPostBody;
  try {
    body = (await req.json()) as RerankPostBody;
  } catch {
    return NextResponse.json(
      { error: 'Geçersiz JSON isteği.' },
      { status: 400 }
    );
  }

  const query = (body.query ?? '').trim();
  if (!query) {
    return NextResponse.json(
      { error: 'Sorgu metni (query) boş olamaz.' },
      { status: 400 }
    );
  }

  const rawDocs = Array.isArray(body.documents) ? body.documents : [];
  if (rawDocs.length === 0) {
    return NextResponse.json(
      { error: 'En az bir belge (documents) gönderin.' },
      { status: 400 }
    );
  }

  const candidates: NvidiaEmbedMatch[] = rawDocs
    .map((doc, idx): NvidiaEmbedMatch | null => {
      if (typeof doc === 'string') {
        const text = doc.trim();
        if (!text) return null;
        return { index: idx, text, score: 0.5 };
      }
      const text = String(doc?.text ?? '').trim();
      if (!text) return null;
      return {
        index: typeof doc.index === 'number' ? doc.index : idx,
        text,
        score:
          typeof doc.score === 'number' && Number.isFinite(doc.score)
            ? doc.score
            : 0.5,
        path: doc.path,
        route: doc.route,
      };
    })
    .filter((item): item is NvidiaEmbedMatch => item !== null);

  if (candidates.length === 0) {
    return NextResponse.json(
      { error: 'Geçerli belge metni bulunamadı.' },
      { status: 400 }
    );
  }

  const savedConfig = getPipelineConfig().reranker;
  const effectiveConfig: RerankerConfig = {
    enabled: true,
    mode:
      body.mode === 'http-rerank' || body.mode === 'local-rrf'
        ? body.mode
        : savedConfig.mode,
    endpointUrl:
      typeof body.endpointUrl === 'string'
        ? body.endpointUrl.trim()
        : savedConfig.endpointUrl,
    model:
      typeof body.model === 'string' && body.model.trim()
        ? body.model.trim()
        : savedConfig.model,
    topN: savedConfig.topN,
  };

  const topK =
    typeof body.topK === 'number' && Number.isFinite(body.topK)
      ? Math.max(0, Math.round(body.topK))
      : candidates.length;

  const startedAt = Date.now();
  const { apiKey } = getEffectiveNvidiaKey();
  const result = await rerankMatches({
    query,
    candidates,
    topK,
    config: effectiveConfig,
    apiKey,
  });

  return NextResponse.json({
    query,
    matches: result.matches,
    rerankUsed: result.rerankUsed,
    rerankMode: result.rerankMode,
    warning: result.warning,
    latencyMs: Date.now() - startedAt,
  });
}

import { NextRequest, NextResponse } from 'next/server';
import {
  callNvidiaEmbeddingsApi,
  endpointRequiresApiKey,
  normalizeEmbedEndpointUrl,
  resolveActiveNvidiaModel,
} from '@/lib/embeddings';
import { getEffectiveNvidiaKey } from '@/lib/nvidia-key-store';
import {
  clearVectorIndex,
  getVectorIndexStats,
  searchVectorIndex,
} from '@/lib/vector-index';
import type { NvidiaTruncateMode } from '@/lib/types';

export async function GET() {
  return NextResponse.json({
    stats: getVectorIndexStats(),
  });
}

export async function DELETE(req: NextRequest) {
  const route = req.nextUrl.searchParams.get('route') ?? undefined;
  return NextResponse.json({
    stats: clearVectorIndex(route),
  });
}

export async function POST(req: NextRequest) {
  const stats = getVectorIndexStats();
  if (stats.chunkCount === 0 || !stats.model) {
    return NextResponse.json(
      {
        error:
          'İndeks henüz boş. Önce "Dosya & Ingest" sekmesinden bir dizini indeksleyin veya HTTP ingest kullanın.',
      },
      { status: 400 }
    );
  }

  let body: {
    query?: string;
    route?: string;
    topK?: number;
    minScore?: number;
    hybridWeight?: number;
    endpointUrl?: string;
    truncate?: NvidiaTruncateMode;
  };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json(
      { error: 'Geçersiz JSON isteği.' },
      { status: 400 }
    );
  }

  const query = (body.query ?? '').trim();
  if (!query) {
    return NextResponse.json(
      { error: 'Arama sorgusu boş olamaz.' },
      { status: 400 }
    );
  }

  const endpointUrl = normalizeEmbedEndpointUrl(
    body.endpointUrl || stats.endpointUrl || ''
  );
  const { apiKey } = getEffectiveNvidiaKey();
  const needsKey = endpointRequiresApiKey(endpointUrl);

  const model = resolveActiveNvidiaModel(stats.model);
  const startedAt = Date.now();

  let queryVec: number[] = [];
  let usedModel = model;
  let totalTokens: number | undefined;

  if (!needsKey || apiKey) {
    try {
      const embedRes = await callNvidiaEmbeddingsApi({
        apiKey,
        endpointUrl,
        model,
        inputs: [query],
        inputType: 'query',
        encodingFormat: 'float',
        truncate: body.truncate ?? 'END',
      });
      queryVec = embedRes.vectors[0] ?? [];
      usedModel = embedRes.usedModel;
      totalTokens = embedRes.totalTokens;
    } catch (err) {
      if (needsKey && !apiKey) {
        return NextResponse.json(
          {
            needsRamdiskProbe: true,
            error:
              "NVIDIA API anahtarı bulunamadı. Önce Ramdisk'ten Oku ile anahtarı yükleyin.",
          },
          { status: 500 }
        );
      }
      const message =
        err instanceof Error ? err.message : 'Vektör indeks araması başarısız.';
      return NextResponse.json(
        { error: `Embedding API hatası: ${message}` },
        { status: 502 }
      );
    }
  }

  const matches = searchVectorIndex({
    queryVector: queryVec,
    queryText: query,
    route: body.route,
    topK: body.topK ?? 5,
    minScore: body.minScore ?? 0,
    hybridWeight: body.hybridWeight ?? 0.72,
  });

  return NextResponse.json({
    model: usedModel,
    dimensions: queryVec.length || stats.dimensions,
    latencyMs: Date.now() - startedAt,
    preview: queryVec.slice(0, 6),
    totalTokens,
    matches,
    stats,
  });
}

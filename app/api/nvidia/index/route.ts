import { NextRequest, NextResponse } from 'next/server';
import {
  callNvidiaEmbeddingsApi,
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

export async function DELETE() {
  return NextResponse.json({
    stats: clearVectorIndex(),
  });
}

export async function POST(req: NextRequest) {
  const stats = getVectorIndexStats();
  if (stats.chunkCount === 0 || !stats.model) {
    return NextResponse.json(
      {
        error:
          'İndeks henüz boş. Önce "Dosya & Ingest" sekmesinden bir dizini özyinelemeli olarak indeksleyin.',
      },
      { status: 400 }
    );
  }

  const { apiKey } = getEffectiveNvidiaKey();
  if (!apiKey) {
    return NextResponse.json(
      {
        needsRamdiskProbe: true,
        error:
          "NVIDIA API anahtarı bulunamadı. Önce Ramdisk'ten Oku ile anahtarı yükleyin.",
      },
      { status: 500 }
    );
  }

  let body: {
    query?: string;
    topK?: number;
    minScore?: number;
    truncate?: NvidiaTruncateMode;
  };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: 'Geçersiz JSON isteği.' }, { status: 400 });
  }

  const query = (body.query ?? '').trim();
  if (!query) {
    return NextResponse.json(
      { error: 'Arama sorgusu boş olamaz.' },
      { status: 400 }
    );
  }

  const model = resolveActiveNvidiaModel(stats.model);
  const startedAt = Date.now();

  try {
    const { vectors, totalTokens, usedModel } = await callNvidiaEmbeddingsApi({
      apiKey,
      model,
      inputs: [query],
      inputType: 'query',
      encodingFormat: 'float',
      truncate: body.truncate ?? 'END',
    });

    const queryVec = vectors[0] ?? [];
    const matches = searchVectorIndex({
      queryVector: queryVec,
      topK: body.topK ?? 5,
      minScore: body.minScore ?? 0,
    });

    return NextResponse.json({
      model: usedModel,
      dimensions: queryVec.length,
      latencyMs: Date.now() - startedAt,
      preview: queryVec.slice(0, 6),
      totalTokens,
      matches,
      stats,
    });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Vektör indeks araması başarısız.';
    return NextResponse.json(
      { error: `NVIDIA API hatası: ${message}` },
      { status: 502 }
    );
  }
}

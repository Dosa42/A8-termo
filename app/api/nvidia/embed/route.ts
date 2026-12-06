import { NextRequest, NextResponse } from 'next/server';
import {
  callNvidiaEmbeddingsApi,
  chunkTerminalLines,
  cosineSimilarity,
  DEFAULT_NVIDIA_EMBED_MODEL,
  resolveActiveNvidiaModel,
  vectorNorm,
} from '@/lib/embeddings';
import { getEffectiveNvidiaKey } from '@/lib/nvidia-key-store';
import { stripAnsiAndTail } from '@/lib/pty-protocol';
import type {
  NvidiaEncodingFormat,
  NvidiaInputType,
  NvidiaTruncateMode,
} from '@/lib/types';

interface EmbedRequestBody {
  model?: string;
  mode?: 'embed' | 'search-pty';
  text?: string;
  inputType?: NvidiaInputType;
  encodingFormat?: NvidiaEncodingFormat;
  truncate?: NvidiaTruncateMode;
  topK?: number;
  minScore?: number;
  terminalContext?: string;
}

export async function POST(req: NextRequest) {
  const { apiKey, source } = getEffectiveNvidiaKey();
  if (!apiKey) {
    return NextResponse.json(
      {
        needsRamdiskProbe: true,
        error:
          "Henüz NVIDIA API anahtarı okunamadı. Bağlı hosttaki \"Ramdisk'ten Oku\" düğmesine basın veya A8 Konsol / ZVM hostuna bağlanın.",
      },
      { status: 500 }
    );
  }

  let body: EmbedRequestBody;
  try {
    body = (await req.json()) as EmbedRequestBody;
  } catch {
    return NextResponse.json({ error: 'Geçersiz JSON isteği.' }, { status: 400 });
  }

  const requestedModel = body.model ?? DEFAULT_NVIDIA_EMBED_MODEL;
  const model = resolveActiveNvidiaModel(requestedModel);

  const text = (body.text ?? '').trim();
  if (!text) {
    return NextResponse.json(
      { error: 'Metin veya arama sorgusu boş olamaz.' },
      { status: 400 }
    );
  }

  const encodingFormat: NvidiaEncodingFormat =
    body.encodingFormat === 'base64' ? 'base64' : 'float';
  const truncate: NvidiaTruncateMode =
    body.truncate === 'START' || body.truncate === 'NONE'
      ? body.truncate
      : 'END';
  const topK = Math.max(1, Math.min(100, Number(body.topK) || 4));
  const minScore = Number.isFinite(Number(body.minScore))
    ? Number(body.minScore)
    : 0;

  const startedAt = Date.now();

  try {
    if (body.mode === 'search-pty') {
      const cleaned = stripAnsiAndTail(body.terminalContext ?? '', 80);
      const chunks = chunkTerminalLines(cleaned, 4);
      if (chunks.length === 0) {
        return NextResponse.json(
          { error: 'PTY tamponunda aranacak çıktı bulunamadı.' },
          { status: 400 }
        );
      }

      const [queryRes, passagesRes] = await Promise.all([
        callNvidiaEmbeddingsApi({
          apiKey,
          model,
          inputs: [text],
          inputType: 'query',
          encodingFormat: 'float',
          truncate,
        }),
        callNvidiaEmbeddingsApi({
          apiKey,
          model,
          inputs: chunks,
          inputType: 'passage',
          encodingFormat: 'float',
          truncate,
        }),
      ]);

      const queryVec = queryRes.vectors[0] ?? [];
      const matches = chunks
        .map((chunk, idx) => ({
          index: idx,
          text: chunk,
          score: cosineSimilarity(queryVec, passagesRes.vectors[idx] ?? []),
        }))
        .filter((item) => item.score >= minScore)
        .sort((a, b) => b.score - a.score)
        .slice(0, topK);

      return NextResponse.json({
        model: queryRes.usedModel,
        source,
        dimensions: queryVec.length,
        latencyMs: Date.now() - startedAt,
        preview: queryVec.slice(0, 6),
        norm: Number(vectorNorm(queryVec).toFixed(4)),
        totalTokens:
          (queryRes.totalTokens ?? 0) + (passagesRes.totalTokens ?? 0) ||
          undefined,
        matches,
      });
    }

    const inputType: NvidiaInputType =
      body.inputType === 'passage' ? 'passage' : 'query';
    const { vectors, base64Strings, totalTokens, usedModel } =
      await callNvidiaEmbeddingsApi({
        apiKey,
        model,
        inputs: [text],
        inputType,
        encodingFormat,
        truncate,
      });
    const vec = vectors[0] ?? [];

    return NextResponse.json({
      model: usedModel,
      source,
      dimensions: vec.length,
      latencyMs: Date.now() - startedAt,
      preview: vec.slice(0, 8),
      base64Preview: base64Strings[0]
        ? `${base64Strings[0].slice(0, 72)}...`
        : undefined,
      norm: Number(vectorNorm(vec).toFixed(4)),
      totalTokens,
    });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'NVIDIA NIM API isteği başarısız.';
    return NextResponse.json(
      { error: `NVIDIA API hatası: ${message}` },
      { status: 502 }
    );
  }
}

import { NextRequest, NextResponse } from 'next/server';
import {
  callNvidiaEmbeddingsApi,
  DEFAULT_NVIDIA_EMBED_MODEL,
  endpointRequiresApiKey,
  normalizeEmbedEndpointUrl,
  resolveActiveNvidiaModel,
} from '@/lib/embeddings';
import { chunkTextWithOverlap, sanitizeBoundedInt } from '@/lib/ingest-protocol';
import { getEffectiveNvidiaKey } from '@/lib/nvidia-key-store';
import {
  normalizeRouteName,
  updateVectorIndex,
  type IndexedChunk,
} from '@/lib/vector-index';
import type { NvidiaTruncateMode } from '@/lib/types';

interface RagIngestDoc {
  path: string;
  content: string;
  route?: string;
}

interface RagIngestRequest {
  route?: string;
  path?: string;
  content?: string;
  documents?: RagIngestDoc[];
  mode?: 'replace' | 'append';
  model?: string;
  endpointUrl?: string;
  chunkSize?: number;
  chunkOverlap?: number;
  batchSize?: number;
  truncate?: NvidiaTruncateMode;
}

export async function POST(req: NextRequest) {
  let body: RagIngestRequest;
  try {
    body = (await req.json()) as RagIngestRequest;
  } catch {
    return NextResponse.json(
      { error: 'Geçersiz JSON isteği.' },
      { status: 400 }
    );
  }

  const rawDocs: RagIngestDoc[] = Array.isArray(body.documents)
    ? body.documents
    : body.content?.trim()
      ? [{ path: body.path?.trim() || '/manual/note.txt', content: body.content }]
      : [];

  const docs = rawDocs
    .map((d) => ({
      path: String(d.path || '/manual/doc.txt').trim(),
      content: String(d.content || '').trim(),
      route: d.route ? normalizeRouteName(d.route) : undefined,
    }))
    .filter((d) => d.content.length > 0);

  if (docs.length === 0) {
    return NextResponse.json(
      { error: 'İndekslenecek en az bir belge veya metin içeriği gerekli.' },
      { status: 400 }
    );
  }

  const endpointUrl = normalizeEmbedEndpointUrl(body.endpointUrl);
  const { apiKey } = getEffectiveNvidiaKey();
  if (endpointRequiresApiKey(endpointUrl) && !apiKey) {
    return NextResponse.json(
      {
        needsRamdiskProbe: true,
        error:
          "NVIDIA API anahtarı bulunamadı. Ramdisk'ten Oku ile anahtarı yükleyin veya özel /v1/embeddings endpoint adresi belirtin.",
      },
      { status: 500 }
    );
  }

  const model = resolveActiveNvidiaModel(
    body.model ?? DEFAULT_NVIDIA_EMBED_MODEL
  );
  const route = normalizeRouteName(body.route);
  const chunkSize = sanitizeBoundedInt(body.chunkSize, 120, 4000, 800);
  const chunkOverlap = sanitizeBoundedInt(body.chunkOverlap, 0, 1000, 120);
  const batchSize = sanitizeBoundedInt(body.batchSize, 1, 64, 16);
  const truncate: NvidiaTruncateMode =
    body.truncate === 'START' || body.truncate === 'NONE'
      ? body.truncate
      : 'END';

  const pending: Array<{
    path: string;
    chunkIndex: number;
    text: string;
    route: string;
  }> = [];

  for (const doc of docs) {
    const parts = chunkTextWithOverlap(doc.content, chunkSize, chunkOverlap);
    parts.forEach((part, idx) => {
      pending.push({
        path: doc.path,
        chunkIndex: idx,
        text: `Dosya: ${doc.path}\n${part}`,
        route: doc.route ?? route,
      });
    });
  }

  if (pending.length === 0) {
    return NextResponse.json(
      { error: 'Belgelerden metin parçası oluşturulamadı.' },
      { status: 400 }
    );
  }

  const indexedChunks: IndexedChunk[] = [];
  let usedModel = model;

  try {
    for (let i = 0; i < pending.length; i += batchSize) {
      const slice = pending.slice(i, i + batchSize);
      const res = await callNvidiaEmbeddingsApi({
        apiKey,
        endpointUrl,
        model: usedModel,
        inputs: slice.map((s) => s.text),
        inputType: 'passage',
        encodingFormat: 'float',
        truncate,
      });
      usedModel = res.usedModel;
      slice.forEach((item, idx) => {
        indexedChunks.push({
          id: `${item.route}:${item.path}#${item.chunkIndex}`,
          path: item.path,
          chunkIndex: item.chunkIndex,
          text: item.text,
          vector: res.vectors[idx] ?? [],
          route: item.route,
        });
      });
    }

    const stats = updateVectorIndex({
      chunks: indexedChunks,
      mode: body.mode === 'replace' ? 'replace' : 'append',
      rootPath: docs[0].path,
      model: usedModel,
      route,
      endpointUrl,
    });

    return NextResponse.json({
      ok: true,
      route,
      model: usedModel,
      filesIndexed: docs.length,
      chunksEmbedded: indexedChunks.length,
      stats,
    });
  } catch (err) {
    const msg =
      err instanceof Error ? err.message : 'RAG ingest işlemi başarısız oldu.';
    return NextResponse.json({ error: msg }, { status: 502 });
  }
}

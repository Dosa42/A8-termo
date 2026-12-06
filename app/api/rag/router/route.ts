import { NextRequest, NextResponse } from 'next/server';
import {
  callNvidiaEmbeddingsApi,
  DEFAULT_NVIDIA_EMBED_MODEL,
  endpointRequiresApiKey,
  normalizeEmbedEndpointUrl,
  resolveActiveNvidiaModel,
} from '@/lib/embeddings';
import { getEffectiveNvidiaKey } from '@/lib/nvidia-key-store';
import {
  buildRagContextBlock,
  classifyQueryRoute,
  deleteSemanticRoute,
  getRouteSyncStatus,
  getSemanticRoutes,
  resetDefaultSemanticRoutes,
  syncRouteEmbeddings,
  upsertSemanticRoute,
} from '@/lib/semantic-router';
import {
  getVectorChunks,
  getVectorIndexStats,
  normalizeRouteName,
  searchVectorIndex,
} from '@/lib/vector-index';
import type { NvidiaTruncateMode } from '@/lib/types';

export async function GET(req: NextRequest) {
  const stats = getVectorIndexStats();
  const model =
    req.nextUrl.searchParams.get('model') ||
    stats.model ||
    DEFAULT_NVIDIA_EMBED_MODEL;
  const endpointUrl =
    req.nextUrl.searchParams.get('endpointUrl') || stats.endpointUrl || '';

  return NextResponse.json({
    routes: getSemanticRoutes(),
    syncStatus: getRouteSyncStatus({ model, endpointUrl }),
    stats,
  });
}

interface RouterPostBody {
  action?:
    | 'route-and-search'
    | 'upsert-route'
    | 'delete-route'
    | 'reset-routes'
    | 'sync-routes';
  query?: string;
  model?: string;
  endpointUrl?: string;
  topK?: number;
  minScore?: number;
  thresholdOverride?: number;
  hybridWeight?: number;
  routeOverride?: string;
  truncate?: NvidiaTruncateMode;
  syncIfMissing?: boolean;
  routeId?: string;
  route?: {
    id?: string;
    name?: string;
    namespace?: string;
    description?: string;
    exemplars?: string[];
    threshold?: number;
    macroCommand?: string;
    keywords?: string[];
  };
}

export async function POST(req: NextRequest) {
  let body: RouterPostBody;
  try {
    body = (await req.json()) as RouterPostBody;
  } catch {
    return NextResponse.json(
      { error: 'Geçersiz JSON isteği.' },
      { status: 400 }
    );
  }

  const stats = getVectorIndexStats();
  const model = resolveActiveNvidiaModel(
    body.model || stats.model || DEFAULT_NVIDIA_EMBED_MODEL
  );
  const endpointUrl = normalizeEmbedEndpointUrl(
    body.endpointUrl || stats.endpointUrl || ''
  );
  const action = body.action ?? 'route-and-search';

  if (action === 'upsert-route') {
    const raw = body.route;
    if (!raw || !raw.name?.trim()) {
      return NextResponse.json(
        { error: 'Rota adı boş olamaz.' },
        { status: 400 }
      );
    }
    const exemplars = Array.isArray(raw.exemplars)
      ? raw.exemplars.map((e) => String(e).trim()).filter(Boolean)
      : [];
    if (exemplars.length === 0) {
      return NextResponse.json(
        { error: 'En az bir örnek cümle (exemplar) girin.' },
        { status: 400 }
      );
    }

    const saved = upsertSemanticRoute({
      id: raw.id,
      name: raw.name,
      namespace: raw.namespace,
      description: raw.description,
      exemplars,
      threshold: raw.threshold,
      macroCommand: raw.macroCommand,
      keywords: Array.isArray(raw.keywords) ? raw.keywords : [],
    });

    return NextResponse.json({
      saved,
      routes: getSemanticRoutes(),
      syncStatus: getRouteSyncStatus({ model, endpointUrl }),
      stats: getVectorIndexStats(),
    });
  }

  if (action === 'delete-route') {
    if (!body.routeId?.trim()) {
      return NextResponse.json(
        { error: 'Silinecek rota kimliği gerekli.' },
        { status: 400 }
      );
    }
    const routes = deleteSemanticRoute(body.routeId);
    return NextResponse.json({
      routes,
      syncStatus: getRouteSyncStatus({ model, endpointUrl }),
      stats: getVectorIndexStats(),
    });
  }

  if (action === 'reset-routes') {
    const routes = resetDefaultSemanticRoutes();
    return NextResponse.json({
      routes,
      syncStatus: getRouteSyncStatus({ model, endpointUrl }),
      stats: getVectorIndexStats(),
    });
  }

  const { apiKey } = getEffectiveNvidiaKey();
  const needsKey = endpointRequiresApiKey(endpointUrl);

  if (action === 'sync-routes') {
    if (needsKey && !apiKey) {
      return NextResponse.json(
        {
          needsRamdiskProbe: true,
          error:
            "Rota örneklerini NVIDIA ile vektörleştirmek için API anahtarı gerekli. Ramdisk'ten Oku'ya basın veya özel /v1/embeddings adresi girin.",
        },
        { status: 500 }
      );
    }

    try {
      const syncResult = await syncRouteEmbeddings({
        apiKey,
        model,
        endpointUrl,
      });
      return NextResponse.json({
        syncResult,
        routes: getSemanticRoutes(),
        syncStatus: getRouteSyncStatus({ model, endpointUrl }),
        stats: getVectorIndexStats(),
      });
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Rota senkronizasyonu başarısız.';
      return NextResponse.json({ error: msg }, { status: 502 });
    }
  }

  const query = (body.query ?? '').trim();
  if (!query) {
    return NextResponse.json(
      { error: 'Sorgu metni boş olamaz.' },
      { status: 400 }
    );
  }

  const startedAt = Date.now();
  let queryVector: number[] = [];
  let usedModel = model;
  let totalTokens = 0;
  let embeddingMode: 'hybrid-vector' | 'keyword-only' = 'keyword-only';
  let warning: string | undefined;

  if (!needsKey || apiKey) {
    try {
      if (body.syncIfMissing !== false) {
        const currentSync = getRouteSyncStatus({ model, endpointUrl });
        if (currentSync.syncedRouteIds.length < currentSync.totalRoutes) {
          const syncRes = await syncRouteEmbeddings({
            apiKey,
            model,
            endpointUrl,
          });
          totalTokens += syncRes.totalTokens;
        }
      }

      const embedRes = await callNvidiaEmbeddingsApi({
        apiKey,
        endpointUrl,
        model,
        inputs: [query],
        inputType: 'query',
        encodingFormat: 'float',
        truncate: body.truncate ?? 'END',
      });
      queryVector = embedRes.vectors[0] ?? [];
      usedModel = embedRes.usedModel;
      totalTokens += embedRes.totalTokens ?? 0;
      if (queryVector.length > 0) {
        embeddingMode = 'hybrid-vector';
      }
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Embedding çağrısı başarısız';
      warning = `Embedding API yanıt vermedi (${msg}); BM25 / anahtar kelime modunda devam edildi.`;
    }
  } else {
    warning =
      "API anahtarı yüklü değil; router ve RAG araması anahtar kelime (BM25) modunda çalıştı. Tam vektör için Ramdisk'ten Oku veya özel /v1/embeddings adresi kullanın.";
  }

  const classification = classifyQueryRoute({
    query,
    queryVector,
    model: usedModel,
    endpointUrl,
    thresholdOverride: body.thresholdOverride,
  });

  const rawOverride = (body.routeOverride ?? '').trim();
  const manualOverride = Boolean(rawOverride && rawOverride !== 'auto');
  const routes = getSemanticRoutes();
  const overrideRouteObj = manualOverride
    ? routes.find(
        (r) =>
          r.id === normalizeRouteName(rawOverride) ||
          r.namespace === normalizeRouteName(rawOverride)
      )
    : undefined;

  const selectedRoute = manualOverride
    ? normalizeRouteName(rawOverride)
    : classification.selectedRoute;
  const selectedRouteName = manualOverride
    ? overrideRouteObj?.name ?? selectedRoute
    : classification.selectedRouteName;
  const macroCommand = manualOverride
    ? overrideRouteObj?.macroCommand
    : classification.macroCommand;

  const topK =
    typeof body.topK === 'number' && Number.isFinite(body.topK)
      ? Math.max(0, Math.round(body.topK))
      : 6;
  const minScore =
    typeof body.minScore === 'number' && Number.isFinite(body.minScore)
      ? body.minScore
      : 0;
  const hybridWeight =
    typeof body.hybridWeight === 'number' && Number.isFinite(body.hybridWeight)
      ? body.hybridWeight
      : 0.72;

  const scopedChunks =
    selectedRoute === 'general' || selectedRoute === 'all'
      ? getVectorChunks('all')
      : getVectorChunks(selectedRoute);

  let fallbackUsed = classification.fallbackUsed;
  const searchRoute =
    selectedRoute === 'general' || selectedRoute === 'all'
      ? 'all'
      : selectedRoute;

  let matches = searchVectorIndex({
    queryVector,
    queryText: query,
    route: searchRoute,
    topK,
    minScore,
    hybridWeight,
  });

  if (
    matches.length === 0 &&
    searchRoute !== 'all' &&
    getVectorChunks('all').length > 0 &&
    !manualOverride
  ) {
    matches = searchVectorIndex({
      queryVector,
      queryText: query,
      route: 'all',
      topK,
      minScore,
      hybridWeight,
    });
    if (matches.length > 0 || scopedChunks.length === 0) {
      fallbackUsed = true;
    }
  }

  const contextBlock = buildRagContextBlock(matches, selectedRoute);

  return NextResponse.json({
    query,
    selectedRoute,
    selectedRouteName,
    routeScore: classification.routeScore,
    thresholdUsed: classification.thresholdUsed,
    fallbackUsed,
    manualOverride,
    macroCommand,
    allRouteScores: classification.allRouteScores,
    matches,
    contextBlock,
    model: usedModel,
    dimensions: queryVector.length,
    latencyMs: Date.now() - startedAt,
    totalTokens: totalTokens || undefined,
    stats: getVectorIndexStats(),
    syncStatus: getRouteSyncStatus({ model: usedModel, endpointUrl }),
    embeddingMode,
    warning,
  });
}

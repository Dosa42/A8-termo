import { NextRequest, NextResponse } from 'next/server';
import {
  callNvidiaEmbeddingsApi,
  DEFAULT_NVIDIA_EMBED_MODEL,
  endpointRequiresApiKey,
  normalizeEmbedEndpointUrl,
  resolveActiveNvidiaModel,
} from '@/lib/embeddings';
import { getEffectiveNvidiaKey } from '@/lib/nvidia-key-store';
import { rerankMatches } from '@/lib/reranker';
import {
  buildRagContextBlock,
  classifyQueryRoute,
  deleteSemanticRoute,
  evaluateBlocklist,
  evaluateEnforcerPreRoute,
  getPipelineConfig,
  getRouteSyncStatus,
  getSemanticRoutes,
  resetDefaultSemanticRoutes,
  syncRouteEmbeddings,
  updatePipelineConfig,
  upsertSemanticRoute,
} from '@/lib/semantic-router';
import {
  getVectorChunks,
  getVectorIndexStats,
  normalizeRouteName,
  searchVectorIndex,
} from '@/lib/vector-index';
import type {
  BlocklistConfig,
  EnforcerConfig,
  NvidiaTruncateMode,
  RerankerConfig,
} from '@/lib/types';

function getPortsMetadata() {
  const appPort = Number(process.env.PORT ?? 3000) || 3000;
  const rawGateway = Number(process.env.RAG_GATEWAY_PORT ?? 0);
  const gatewayPort =
    Number.isInteger(rawGateway) && rawGateway > 0 && rawGateway !== appPort
      ? rawGateway
      : null;

  return {
    appPort,
    gatewayPort,
    endpoints: {
      router: '/api/rag/router',
      rerank: '/api/rag/rerank',
      ingest: '/api/rag/ingest',
      index: '/api/nvidia/index',
      embed: '/api/nvidia/embed',
    },
    gatewayRoutes: {
      health: '/health',
      route: '/v1/route',
      rerank: '/v1/rerank',
      ingest: '/v1/ingest',
      index: '/v1/index',
      embeddings: '/v1/embeddings',
    },
  };
}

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
    pipelineConfig: getPipelineConfig(),
    ports: getPortsMetadata(),
  });
}

interface RouterPostBody {
  action?:
    | 'route-and-search'
    | 'upsert-route'
    | 'delete-route'
    | 'reset-routes'
    | 'sync-routes'
    | 'update-pipeline';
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
  pipeline?: {
    blocklist?: Partial<BlocklistConfig>;
    enforcer?: Partial<EnforcerConfig>;
    reranker?: Partial<RerankerConfig>;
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

  if (action === 'update-pipeline') {
    const pipelineConfig = updatePipelineConfig(body.pipeline ?? {});
    return NextResponse.json({
      pipelineConfig,
      routes: getSemanticRoutes(),
      syncStatus: getRouteSyncStatus({ model, endpointUrl }),
      stats: getVectorIndexStats(),
      ports: getPortsMetadata(),
    });
  }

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
      pipelineConfig: getPipelineConfig(),
      ports: getPortsMetadata(),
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
      pipelineConfig: getPipelineConfig(),
      ports: getPortsMetadata(),
    });
  }

  if (action === 'reset-routes') {
    const routes = resetDefaultSemanticRoutes();
    return NextResponse.json({
      routes,
      syncStatus: getRouteSyncStatus({ model, endpointUrl }),
      stats: getVectorIndexStats(),
      pipelineConfig: getPipelineConfig(),
      ports: getPortsMetadata(),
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
        pipelineConfig: getPipelineConfig(),
        ports: getPortsMetadata(),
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
  const pipelineConfig = getPipelineConfig();
  const ports = getPortsMetadata();

  // Stage 0a: Fast pattern / external Blocklist check before embedding call
  const preBlock = await evaluateBlocklist({
    query,
    config: { ...pipelineConfig.blocklist, semanticExemplars: [] },
  });
  if (preBlock.blocked) {
    return NextResponse.json({
      query,
      selectedRoute: 'blocked',
      selectedRouteName: 'Blocklist Engeli',
      routeScore: 0,
      thresholdUsed: pipelineConfig.blocklist.threshold,
      fallbackUsed: false,
      manualOverride: false,
      blocked: true,
      blockReason: preBlock.reason,
      matchedBlockRule: preBlock.matchedRule,
      enforced: {
        applied: false,
        strictNamespace: pipelineConfig.enforcer.strictNamespace,
        commandPolicy: pipelineConfig.enforcer.commandPolicy,
      },
      rerankUsed: false,
      rerankMode: 'skipped',
      allRouteScores: [],
      matches: [],
      contextBlock: '',
      model,
      dimensions: 0,
      latencyMs: Date.now() - startedAt,
      stats: getVectorIndexStats(),
      syncStatus: getRouteSyncStatus({ model, endpointUrl }),
      pipelineConfig,
      ports,
      embeddingMode: 'keyword-only' as const,
    });
  }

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

  // Stage 0b: Semantic Blocklist check (if exemplars configured)
  if (
    pipelineConfig.blocklist.enabled &&
    pipelineConfig.blocklist.semanticExemplars.length > 0
  ) {
    const semBlock = await evaluateBlocklist({
      query,
      queryVector,
      model: usedModel,
      endpointUrl,
      apiKey,
      config: {
        ...pipelineConfig.blocklist,
        patterns: [],
        externalEndpointUrl: '',
      },
    });
    if (semBlock.blocked) {
      return NextResponse.json({
        query,
        selectedRoute: 'blocked',
        selectedRouteName: 'Semantic Blocklist Engeli',
        routeScore: 0,
        thresholdUsed: pipelineConfig.blocklist.threshold,
        fallbackUsed: false,
        manualOverride: false,
        blocked: true,
        blockReason: semBlock.reason,
        matchedBlockRule: semBlock.matchedRule,
        enforced: {
          applied: false,
          strictNamespace: pipelineConfig.enforcer.strictNamespace,
          commandPolicy: pipelineConfig.enforcer.commandPolicy,
        },
        rerankUsed: false,
        rerankMode: 'skipped',
        allRouteScores: [],
        matches: [],
        contextBlock: '',
        model: usedModel,
        dimensions: queryVector.length,
        latencyMs: Date.now() - startedAt,
        totalTokens: totalTokens || undefined,
        stats: getVectorIndexStats(),
        syncStatus: getRouteSyncStatus({ model: usedModel, endpointUrl }),
        pipelineConfig,
        ports,
        embeddingMode,
        warning,
      });
    }
  }

  // Stage 1: Route Classification + Enforcer Pre-Route rules
  const enforcerPre = await evaluateEnforcerPreRoute({
    query,
    config: pipelineConfig.enforcer,
  });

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
  const forcedRoute = !manualOverride ? enforcerPre.forcedRoute : undefined;

  const targetRouteName = manualOverride
    ? normalizeRouteName(rawOverride)
    : forcedRoute || classification.selectedRoute;

  const matchedRouteObj = routes.find(
    (r) => r.id === targetRouteName || r.namespace === targetRouteName
  );

  const selectedRoute = targetRouteName;
  const selectedRouteName =
    manualOverride || forcedRoute
      ? matchedRouteObj?.name ?? selectedRoute
      : classification.selectedRouteName;
  const rawMacroCommand =
    manualOverride || forcedRoute
      ? matchedRouteObj?.macroCommand
      : classification.macroCommand;
  const commandDenied =
    pipelineConfig.enforcer.enabled &&
    pipelineConfig.enforcer.commandPolicy === 'deny';
  const macroCommand = commandDenied ? undefined : rawMacroCommand;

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

  const candidateK =
    topK === 0
      ? 0
      : pipelineConfig.reranker.enabled
        ? Math.max(topK, pipelineConfig.reranker.topN)
        : topK;

  const scopedChunks =
    selectedRoute === 'general' || selectedRoute === 'all'
      ? getVectorChunks('all')
      : getVectorChunks(selectedRoute);

  let fallbackUsed = forcedRoute ? false : classification.fallbackUsed;
  const searchRoute =
    selectedRoute === 'general' || selectedRoute === 'all'
      ? 'all'
      : selectedRoute;

  let candidates = searchVectorIndex({
    queryVector,
    queryText: query,
    route: searchRoute,
    topK: candidateK,
    minScore,
    hybridWeight,
  });

  const strictNamespace = Boolean(
    pipelineConfig.enforcer.enabled && pipelineConfig.enforcer.strictNamespace
  );

  if (
    !strictNamespace &&
    candidates.length === 0 &&
    searchRoute !== 'all' &&
    getVectorChunks('all').length > 0 &&
    !manualOverride
  ) {
    candidates = searchVectorIndex({
      queryVector,
      queryText: query,
      route: 'all',
      topK: candidateK,
      minScore,
      hybridWeight,
    });
    if (candidates.length > 0 || scopedChunks.length === 0) {
      fallbackUsed = true;
    }
  }

  // Stage 2: Reranker (local RRF or HTTP /v1/rerank / NVIDIA NIM)
  const rerankResult = await rerankMatches({
    query,
    candidates,
    topK,
    config: pipelineConfig.reranker,
    apiKey,
  });
  const matches = rerankResult.matches;
  if (rerankResult.warning) {
    warning = warning
      ? `${warning} | ${rerankResult.warning}`
      : rerankResult.warning;
  }

  // Stage 3: Enforcer context truncation & policy metadata
  const maxChars = pipelineConfig.enforcer.enabled
    ? pipelineConfig.enforcer.maxContextChars
    : 0;
  const { contextBlock, truncated } = buildRagContextBlock(
    matches,
    selectedRoute,
    maxChars
  );

  const enforcerApplied = Boolean(
    pipelineConfig.enforcer.enabled &&
      (strictNamespace ||
        enforcerPre.forcedByRule ||
        pipelineConfig.enforcer.commandPolicy !== 'allow' ||
        truncated ||
        enforcerPre.externalDecision)
  );

  return NextResponse.json({
    query,
    selectedRoute,
    selectedRouteName,
    routeScore: classification.routeScore,
    thresholdUsed: classification.thresholdUsed,
    fallbackUsed,
    manualOverride,
    blocked: false,
    enforced: {
      applied: enforcerApplied,
      strictNamespace,
      commandPolicy: pipelineConfig.enforcer.enabled
        ? pipelineConfig.enforcer.commandPolicy
        : 'allow',
      forcedByRule: enforcerPre.forcedByRule,
      truncatedContext: truncated,
      externalDecision: enforcerPre.externalDecision,
    },
    rerankUsed: rerankResult.rerankUsed,
    rerankMode: rerankResult.rerankMode,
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
    pipelineConfig,
    ports,
    embeddingMode,
    warning,
  });
}

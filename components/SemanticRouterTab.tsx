'use client';

import { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  GitBranch,
  Network,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Shield,
  ShieldAlert,
  Sliders,
  Terminal,
  Trash2,
} from 'lucide-react';
import type {
  NvidiaEmbedModelId,
  NvidiaTruncateMode,
  RouterPipelineConfig,
  RouterSearchResult,
  SemanticRoute,
  VectorIndexStats,
} from '@/lib/types';

interface RouterSyncStatus {
  model: string;
  endpointUrl: string;
  syncedRouteIds: string[];
  totalRoutes: number;
}

interface PortsMetadata {
  appPort: number;
  gatewayPort: number | null;
  endpoints: {
    router: string;
    rerank: string;
    ingest: string;
    index: string;
    embed: string;
  };
  gatewayRoutes: {
    health: string;
    route: string;
    rerank: string;
    ingest: string;
    index: string;
    embeddings: string;
  };
}

const DEFAULT_PIPELINE_UI: RouterPipelineConfig = {
  blocklist: {
    enabled: false,
    patterns: [],
    semanticExemplars: [],
    threshold: 0.72,
    externalEndpointUrl: '',
  },
  enforcer: {
    enabled: true,
    strictNamespace: false,
    commandPolicy: 'allow',
    maxContextChars: 0,
    forceRouteRules: [],
    externalEndpointUrl: '',
  },
  reranker: {
    enabled: true,
    mode: 'local-rrf',
    endpointUrl: '',
    model: 'nvidia/llama-3.2-nv-rerankqa-1b-v2',
    topN: 18,
  },
};

interface SemanticRouterTabProps {
  isConnected: boolean;
  onGetTerminalTail: () => string;
  onInjectCommand: (command: string, execute?: boolean) => void;
  onProbeNvidiaKey: () => void;
  embedModel: NvidiaEmbedModelId;
  endpointUrl: string;
  truncateMode: NvidiaTruncateMode;
  topK: number;
  minScore: number;
  hybridWeight: number;
  routes: SemanticRoute[];
  syncStatus: RouterSyncStatus;
  indexStats: VectorIndexStats;
  onRoutesUpdated: (
    nextRoutes: SemanticRoute[],
    nextSync?: RouterSyncStatus,
    nextStats?: VectorIndexStats
  ) => void;
}

type RouterView = 'query' | 'pipeline' | 'ports';

export default function SemanticRouterTab({
  isConnected,
  onGetTerminalTail,
  onInjectCommand,
  onProbeNvidiaKey,
  embedModel,
  endpointUrl,
  truncateMode,
  topK,
  minScore,
  hybridWeight,
  routes,
  syncStatus,
  indexStats,
  onRoutesUpdated,
}: SemanticRouterTabProps) {
  const [view, setView] = useState<RouterView>('query');

  const [query, setQuery] = useState('');
  const [routeOverride, setRouteOverride] = useState<string>('auto');
  const [thresholdOverride, setThresholdOverride] = useState<string>('');
  const [loading, setLoading] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<
    (RouterSearchResult & {
      embeddingMode?: 'hybrid-vector' | 'keyword-only';
      warning?: string;
    }) | null
  >(null);
  const [copiedContext, setCopiedContext] = useState(false);
  const [confirmMacroPending, setConfirmMacroPending] = useState(false);

  const [pipeline, setPipeline] =
    useState<RouterPipelineConfig>(DEFAULT_PIPELINE_UI);
  const [ports, setPorts] = useState<PortsMetadata | null>(null);
  const [blockPatternsText, setBlockPatternsText] = useState('');
  const [blockExemplarsText, setBlockExemplarsText] = useState('');
  const [forceRulesText, setForceRulesText] = useState('');
  const [savingPipeline, setSavingPipeline] = useState(false);
  const [pipelineNotice, setPipelineNotice] = useState('');
  const [copiedCurl, setCopiedCurl] = useState<string | null>(null);

  const [editorOpen, setEditorOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | undefined>(undefined);
  const [formName, setFormName] = useState('');
  const [formNamespace, setFormNamespace] = useState('');
  const [formDescription, setFormDescription] = useState('');
  const [formExemplars, setFormExemplars] = useState('');
  const [formKeywords, setFormKeywords] = useState('');
  const [formThreshold, setFormThreshold] = useState('0.36');
  const [formMacro, setFormMacro] = useState('');
  const [savingRoute, setSavingRoute] = useState(false);

  const applyLoadedPipeline = (cfg: RouterPipelineConfig) => {
    setPipeline(cfg);
    setBlockPatternsText(cfg.blocklist.patterns.join('\n'));
    setBlockExemplarsText(cfg.blocklist.semanticExemplars.join('\n'));
    setForceRulesText(
      cfg.enforcer.forceRouteRules
        .map((r) => `${r.pattern} => ${r.route}`)
        .join('\n')
    );
  };

  useEffect(() => {
    let cancelled = false;
    fetch('/api/rag/router')
      .then((res) => res.json())
      .then(
        (data: {
          pipelineConfig?: RouterPipelineConfig;
          ports?: PortsMetadata;
        }) => {
          if (cancelled) return;
          if (data.pipelineConfig) {
            applyLoadedPipeline(data.pipelineConfig);
          }
          if (data.ports) {
            setPorts(data.ports);
          }
        }
      )
      .catch(() => {
        // ignore initial fetch error
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const runRouteAndSearch = async () => {
    const trimmed = query.trim();
    if (!trimmed) {
      setError('Lütfen yönlendirilecek ve RAG üzerinde aranacak sorguyu girin.');
      return;
    }
    setError('');
    setConfirmMacroPending(false);
    setLoading(true);
    try {
      const parsedThreshold = thresholdOverride.trim()
        ? Number(thresholdOverride)
        : undefined;
      const res = await fetch('/api/rag/router', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'route-and-search',
          query: trimmed,
          model: embedModel,
          endpointUrl: endpointUrl.trim() || undefined,
          topK,
          minScore,
          hybridWeight,
          routeOverride,
          truncate: truncateMode,
          thresholdOverride: Number.isFinite(parsedThreshold)
            ? parsedThreshold
            : undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok || data.error) {
        if (data.needsRamdiskProbe && isConnected) onProbeNvidiaKey();
        setError(data.error ?? 'Semantic Router isteği başarısız oldu.');
      } else {
        setResult(data);
        if (data.pipelineConfig) applyLoadedPipeline(data.pipelineConfig);
        if (data.ports) setPorts(data.ports);
        if (data.syncStatus || data.stats) {
          onRoutesUpdated(routes, data.syncStatus, data.stats);
        }
      }
    } catch {
      setError('Router API sunucusuna bağlanılamadı.');
    } finally {
      setLoading(false);
    }
  };

  const handleSavePipeline = async () => {
    setError('');
    setPipelineNotice('');
    setSavingPipeline(true);
    try {
      const patterns = blockPatternsText
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);
      const semanticExemplars = blockExemplarsText
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);
      const forceRouteRules = forceRulesText
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => {
          const arrowIdx = line.indexOf('=>');
          if (arrowIdx === -1) return null;
          const pattern = line.slice(0, arrowIdx).trim();
          const route = line.slice(arrowIdx + 2).trim();
          if (!pattern || !route) return null;
          return { pattern, route };
        })
        .filter((item): item is { pattern: string; route: string } =>
          Boolean(item)
        );

      const res = await fetch('/api/rag/router', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'update-pipeline',
          model: embedModel,
          endpointUrl: endpointUrl.trim() || undefined,
          pipeline: {
            blocklist: {
              ...pipeline.blocklist,
              patterns,
              semanticExemplars,
            },
            enforcer: {
              ...pipeline.enforcer,
              forceRouteRules,
            },
            reranker: pipeline.reranker,
          },
        }),
      });
      const data = await res.json();
      if (!res.ok || data.error) {
        setError(data.error ?? 'Pipeline ayarları kaydedilemedi.');
      } else {
        if (data.pipelineConfig) applyLoadedPipeline(data.pipelineConfig);
        if (data.ports) setPorts(data.ports);
        setPipelineNotice('Blocklist, Enforcer ve Reranker ayarları kaydedildi.');
      }
    } catch {
      setError('Pipeline ayarları kaydedilirken ağ hatası oluştu.');
    } finally {
      setSavingPipeline(false);
    }
  };

  const handleSyncRoutes = async () => {
    setError('');
    setSyncing(true);
    try {
      const res = await fetch('/api/rag/router', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'sync-routes',
          model: embedModel,
          endpointUrl: endpointUrl.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok || data.error) {
        if (data.needsRamdiskProbe && isConnected) onProbeNvidiaKey();
        setError(data.error ?? 'Rota örnekleri vektörleştirilemedi.');
      } else {
        onRoutesUpdated(data.routes ?? routes, data.syncStatus, data.stats);
      }
    } catch {
      setError('Senkronizasyon sırasında ağ hatası oluştu.');
    } finally {
      setSyncing(false);
    }
  };

  const openCreateEditor = () => {
    setEditingId(undefined);
    setFormName('');
    setFormNamespace('');
    setFormDescription('');
    setFormExemplars('');
    setFormKeywords('');
    setFormThreshold('0.36');
    setFormMacro('');
    setEditorOpen(true);
  };

  const openEditEditor = (route: SemanticRoute) => {
    setEditingId(route.id);
    setFormName(route.name);
    setFormNamespace(route.namespace);
    setFormDescription(route.description);
    setFormExemplars(route.exemplars.join('\n'));
    setFormKeywords((route.keywords ?? []).join(', '));
    setFormThreshold(String(route.threshold));
    setFormMacro(route.macroCommand ?? '');
    setEditorOpen(true);
  };

  const handleSaveRoute = async () => {
    if (!formName.trim()) {
      setError('Rota adı zorunludur.');
      return;
    }
    const exemplars = formExemplars
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    if (exemplars.length === 0) {
      setError('En az bir örnek cümle (exemplar) satırı girin.');
      return;
    }

    setSavingRoute(true);
    setError('');
    try {
      const res = await fetch('/api/rag/router', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'upsert-route',
          model: embedModel,
          endpointUrl: endpointUrl.trim() || undefined,
          route: {
            id: editingId,
            name: formName.trim(),
            namespace: formNamespace.trim() || undefined,
            description: formDescription.trim(),
            exemplars,
            keywords: formKeywords
              .split(',')
              .map((k) => k.trim())
              .filter(Boolean),
            threshold: Number(formThreshold) || 0.36,
            macroCommand: formMacro.trim() || undefined,
          },
        }),
      });
      const data = await res.json();
      if (!res.ok || data.error) {
        setError(data.error ?? 'Rota kaydedilemedi.');
      } else {
        onRoutesUpdated(data.routes ?? routes, data.syncStatus, data.stats);
        setEditorOpen(false);
      }
    } catch {
      setError('Rota kaydedilirken sunucu hatası oluştu.');
    } finally {
      setSavingRoute(false);
    }
  };

  const handleDeleteRoute = async (routeId: string) => {
    setError('');
    try {
      const res = await fetch('/api/rag/router', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'delete-route',
          routeId,
          model: embedModel,
          endpointUrl: endpointUrl.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (res.ok && data.routes) {
        onRoutesUpdated(data.routes, data.syncStatus, data.stats);
      }
    } catch {
      setError('Rota silinemedi.');
    }
  };

  const handleResetRoutes = async () => {
    setError('');
    try {
      const res = await fetch('/api/rag/router', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'reset-routes',
          model: embedModel,
          endpointUrl: endpointUrl.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (res.ok && data.routes) {
        onRoutesUpdated(data.routes, data.syncStatus, data.stats);
        if (data.pipelineConfig) applyLoadedPipeline(data.pipelineConfig);
      }
    } catch {
      setError('Varsayılan rotalar geri yüklenemedi.');
    }
  };

  const handleCopyContext = async () => {
    if (!result?.contextBlock) return;
    try {
      await navigator.clipboard.writeText(result.contextBlock);
      setCopiedContext(true);
      setTimeout(() => setCopiedContext(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleCopyText = async (id: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedCurl(id);
      setTimeout(() => setCopiedCurl(null), 1600);
    } catch {
      // ignore clipboard errors
    }
  };

  const syncedCount = syncStatus.syncedRouteIds.length;
  const activeAppPort = ports?.appPort ?? 3000;
  const routerCurl = `curl -s http://127.0.0.1:${activeAppPort}/api/rag/router -H "Content-Type: application/json" -d '{"query":"bat0 mesh durumu","topK":5}'`;
  const rerankCurl = `curl -s http://127.0.0.1:${activeAppPort}/api/rag/rerank -H "Content-Type: application/json" -d '{"query":"bat0 mesh","documents":["bat0 gw_mode client","wlan0 dhcp"]}'`;

  return (
    <div className="space-y-4">
      {/* Sub-view switcher: Sorgu / Pipeline / Portlar */}
      <div className="grid grid-cols-3 gap-1 p-1 bg-[#0B0D10] border border-white/[0.08] rounded-md">
        <button
          type="button"
          onClick={() => setView('query')}
          className={`h-7 px-2 flex items-center justify-center gap-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap ${
            view === 'query'
              ? 'bg-[#1D222C] text-[#E5A93C]'
              : 'text-neutral-400 hover:text-neutral-200'
          }`}
        >
          <GitBranch className="w-3 h-3 shrink-0" aria-hidden="true" />
          <span>Sorgu</span>
        </button>
        <button
          type="button"
          onClick={() => setView('pipeline')}
          className={`h-7 px-2 flex items-center justify-center gap-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap ${
            view === 'pipeline'
              ? 'bg-[#1D222C] text-[#E5A93C]'
              : 'text-neutral-400 hover:text-neutral-200'
          }`}
        >
          <Sliders className="w-3 h-3 shrink-0" aria-hidden="true" />
          <span>Pipeline</span>
        </button>
        <button
          type="button"
          onClick={() => setView('ports')}
          className={`h-7 px-2 flex items-center justify-center gap-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap ${
            view === 'ports'
              ? 'bg-[#1D222C] text-[#E5A93C]'
              : 'text-neutral-400 hover:text-neutral-200'
          }`}
        >
          <Network className="w-3 h-3 shrink-0" aria-hidden="true" />
          <span>Portlar</span>
        </button>
      </div>

      {error && (
        <div
          role="alert"
          className="p-2.5 text-xs text-red-200 bg-red-950/35 border border-red-500/30 rounded-md leading-relaxed"
        >
          {error}
        </div>
      )}

      {view === 'query' && (
        <>
          <div className="p-3 bg-[#0B0D10] border border-white/[0.08] rounded-md space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 min-w-0">
                <GitBranch
                  className="w-3.5 h-3.5 text-[#E5A93C] shrink-0"
                  aria-hidden="true"
                />
                <span className="text-xs font-semibold text-[#F3F4F6] truncate">
                  Semantic Router + Hibrit RAG
                </span>
              </div>
              <button
                type="button"
                onClick={() => {
                  const tail = onGetTerminalTail();
                  if (tail) {
                    setQuery(tail);
                    setError('');
                  } else {
                    setError('Terminal tamponunda henüz çıktı yok.');
                  }
                }}
                className="text-[11px] text-[#E5A93C] hover:text-[#F0B94D] whitespace-nowrap shrink-0"
              >
                PTY Çıktısını Al
              </button>
            </div>

            <div className="flex flex-wrap gap-1.5 text-[10px] font-mono text-neutral-400">
              <span>
                Blocklist:{' '}
                <strong
                  className={
                    pipeline.blocklist.enabled
                      ? 'text-red-300'
                      : 'text-neutral-500'
                  }
                >
                  {pipeline.blocklist.enabled ? 'AÇIK' : 'kapalı'}
                </strong>
              </span>
              <span>·</span>
              <span>
                Enforcer:{' '}
                <strong
                  className={
                    pipeline.enforcer.enabled
                      ? 'text-emerald-300'
                      : 'text-neutral-500'
                  }
                >
                  {pipeline.enforcer.enabled
                    ? pipeline.enforcer.commandPolicy
                    : 'kapalı'}
                </strong>
              </span>
              <span>·</span>
              <span>
                Rerank:{' '}
                <strong
                  className={
                    pipeline.reranker.enabled
                      ? 'text-[#E5A93C]'
                      : 'text-neutral-500'
                  }
                >
                  {pipeline.reranker.enabled ? pipeline.reranker.mode : 'kapalı'}
                </strong>
              </span>
            </div>

            <textarea
              rows={3}
              aria-label="Semantic Router sorgusu"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                if (error) setError('');
              }}
              placeholder="Örn: bat0 mesh komşuları neden düşüyor? veya a8-nav saat yenileme..."
              className="w-full px-2.5 py-2 text-xs bg-[#111419] text-[#E6E9EF] placeholder:text-neutral-600 border border-white/[0.1] rounded-md resize-none focus:outline-none focus:border-[#E5A93C]"
            />

            <div className="grid grid-cols-2 gap-1.5">
              <div>
                <label
                  htmlFor="router-override-select"
                  className="block text-[10px] text-neutral-400 mb-1"
                >
                  Rota Seçimi
                </label>
                <select
                  id="router-override-select"
                  value={routeOverride}
                  onChange={(e) => setRouteOverride(e.target.value)}
                  className="w-full h-8 px-2 text-[11px] font-mono bg-[#111419] text-neutral-200 border border-white/[0.1] rounded focus:outline-none focus:border-[#E5A93C]"
                >
                  <option value="auto">Oto (Semantic)</option>
                  <option value="all">Tüm İndeks</option>
                  {routes.map((r) => (
                    <option key={r.id} value={r.namespace}>
                      {r.namespace}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label
                  htmlFor="router-threshold-override"
                  className="block text-[10px] text-neutral-400 mb-1"
                >
                  Eşik Override (ops.)
                </label>
                <input
                  id="router-threshold-override"
                  type="number"
                  min={0.01}
                  max={0.99}
                  step={0.05}
                  value={thresholdOverride}
                  onChange={(e) => setThresholdOverride(e.target.value)}
                  placeholder="Oto (0.36)"
                  className="w-full h-8 px-2 text-[11px] font-mono tabular-nums bg-[#111419] text-neutral-200 border border-white/[0.1] rounded focus:outline-none focus:border-[#E5A93C]"
                />
              </div>
            </div>

            <div className="flex gap-1.5">
              <button
                type="button"
                disabled={loading}
                onClick={runRouteAndSearch}
                className="flex-1 h-9 px-3 flex items-center justify-center gap-1.5 text-xs font-semibold text-[#0B0D10] bg-[#E5A93C] hover:bg-[#F0B94D] disabled:opacity-45 rounded-md transition-colors whitespace-nowrap"
              >
                <GitBranch className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>{loading ? 'Yönlendiriliyor...' : 'Route & RAG Ara'}</span>
              </button>

              <button
                type="button"
                disabled={syncing}
                onClick={handleSyncRoutes}
                title="Rota örnek cümlelerini vektörleştir ve önbelleğe al"
                className="h-9 px-2.5 flex items-center gap-1 text-[11px] font-medium text-neutral-200 bg-[#171B22] hover:bg-[#1E242E] border border-white/[0.1] disabled:opacity-45 rounded-md transition-colors whitespace-nowrap shrink-0"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
                <span className="font-mono tabular-nums">
                  {syncedCount}/{routes.length}
                </span>
              </button>
            </div>
          </div>

          {result && (
            <div className="p-3 bg-[#0B0D10] border border-white/[0.08] rounded-md space-y-3">
              {result.blocked && (
                <div className="p-2.5 bg-red-950/40 border border-red-500/40 rounded space-y-1">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-red-200">
                    <ShieldAlert className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span>BLOCKLIST TARAFINDAN ENGELLENDİ</span>
                  </div>
                  {result.blockReason && (
                    <div className="text-[11px] text-red-100">
                      {result.blockReason}
                    </div>
                  )}
                  {result.matchedBlockRule && (
                    <div className="text-[10px] font-mono text-red-300">
                      Kural: {result.matchedBlockRule}
                    </div>
                  )}
                </div>
              )}

              {result.warning && (
                <div className="p-2 text-[11px] text-amber-200 bg-amber-950/30 border border-amber-500/25 rounded leading-snug">
                  {result.warning}
                </div>
              )}

              <div className="flex items-start justify-between gap-2 border-b border-white/[0.06] pb-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="text-xs font-mono font-semibold text-[#E5A93C]">
                      {result.selectedRoute}
                    </span>
                    <span className="text-[11px] text-neutral-400 truncate">
                      ({result.selectedRouteName})
                    </span>
                  </div>
                  <div className="text-[10px] font-mono text-neutral-500 mt-0.5">
                    {result.embeddingMode === 'hybrid-vector'
                      ? `Hibrit (Vektör+BM25 · ${result.dimensions}d)`
                      : 'BM25 / Anahtar Kelime Modu'}
                    {result.manualOverride ? ' · Manuel' : ''}
                    {result.fallbackUsed ? ' · Genel Fallback' : ''}
                  </div>
                  {(result.enforced?.applied || result.rerankUsed) && (
                    <div className="text-[10px] font-mono text-neutral-400 mt-1 space-y-0.5">
                      {result.enforced?.applied && (
                        <div>
                          Enforcer: policy={result.enforced.commandPolicy}
                          {result.enforced.strictNamespace ? ' · strictNs' : ''}
                          {result.enforced.forcedByRule
                            ? ` · rule=${result.enforced.forcedByRule}`
                            : ''}
                          {result.enforced.truncatedContext ? ' · truncated' : ''}
                          {result.enforced.externalDecision
                            ? ` · ext=${result.enforced.externalDecision}`
                            : ''}
                        </div>
                      )}
                      {result.rerankUsed && (
                        <div className="text-[#E5A93C]/90">
                          Rerank: {result.rerankMode}
                        </div>
                      )}
                    </div>
                  )}
                </div>
                <div className="text-right font-mono tabular-nums shrink-0">
                  <div className="text-xs text-emerald-400">
                    {(result.routeScore * 100).toFixed(1)}%
                  </div>
                  <div className="text-[10px] text-neutral-500">
                    {result.latencyMs} ms
                  </div>
                </div>
              </div>

              {result.enforced?.commandPolicy === 'deny' && !result.macroCommand && (
                <div className="p-2 text-[11px] font-mono text-neutral-400 bg-[#111419] border border-white/[0.07] rounded">
                  Enforcer Politikası (deny): Rota makro komutu çalıştırılmadı.
                </div>
              )}

              {result.macroCommand && (
                <div className="p-2 bg-[#111419] border border-white/[0.07] rounded space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[10px] uppercase tracking-wide text-neutral-400 font-medium">
                      Rota Komutu
                    </span>
                    {result.enforced?.commandPolicy === 'confirm' &&
                    confirmMacroPending ? (
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => setConfirmMacroPending(false)}
                          className="h-6 px-2 text-[10px] text-neutral-300 bg-[#171B22] border border-white/[0.1] rounded"
                        >
                          İptal
                        </button>
                        <button
                          type="button"
                          disabled={!isConnected}
                          onClick={() => {
                            onInjectCommand(result.macroCommand!, true);
                            setConfirmMacroPending(false);
                          }}
                          className="h-6 px-2 flex items-center gap-1 text-[10px] font-semibold text-[#0B0D10] bg-emerald-400 hover:bg-emerald-300 disabled:opacity-40 rounded"
                        >
                          <Check className="w-2.5 h-2.5" aria-hidden="true" />
                          <span>Onayla ve Çalıştır</span>
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        disabled={!isConnected}
                        onClick={() => {
                          if (result.enforced?.commandPolicy === 'confirm') {
                            setConfirmMacroPending(true);
                          } else {
                            onInjectCommand(result.macroCommand!, true);
                          }
                        }}
                        title={
                          isConnected
                            ? 'Komutu canlı PTY terminalinde çalıştır'
                            : 'Çalıştırmak için önce bir PTY düğümüne bağlanın'
                        }
                        className="h-6 px-2 flex items-center gap-1 text-[10px] font-semibold text-[#0B0D10] bg-[#E5A93C] hover:bg-[#F0B94D] disabled:opacity-40 rounded transition-colors"
                      >
                        <Play className="w-2.5 h-2.5" aria-hidden="true" />
                        <span>
                          {result.enforced?.commandPolicy === 'confirm'
                            ? 'Onayla & Çalıştır'
                            : 'Terminalde Çalıştır'}
                        </span>
                      </button>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5 text-[11px] font-mono text-neutral-200 break-all">
                    <Terminal
                      className="w-3 h-3 text-neutral-500 shrink-0"
                      aria-hidden="true"
                    />
                    <span>{result.macroCommand}</span>
                  </div>
                </div>
              )}

              {!result.blocked && (
                <>
                  <div className="space-y-1">
                    <div className="text-[10px] text-neutral-500 font-medium">
                      Rota Skor Dağılımı
                    </div>
                    {result.allRouteScores.map((rs) => (
                      <div
                        key={rs.routeId}
                        className="flex items-center justify-between gap-2 text-[11px] font-mono"
                      >
                        <span
                          className={`truncate ${
                            rs.namespace === result.selectedRoute
                              ? 'text-[#E5A93C]'
                              : 'text-neutral-400'
                          }`}
                        >
                          {rs.namespace}
                        </span>
                        <div className="flex items-center gap-2 shrink-0 tabular-nums">
                          <span className="text-[10px] text-neutral-500">
                            v:{(rs.vectorScore * 100).toFixed(0)} k:
                            {(rs.keywordScore * 100).toFixed(0)}
                          </span>
                          <span
                            className={
                              rs.matched ? 'text-emerald-400' : 'text-neutral-500'
                            }
                          >
                            {(rs.score * 100).toFixed(1)}%
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>

                  <div className="space-y-2 pt-2 border-t border-white/[0.06]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] text-neutral-300 font-medium">
                        RAG Eşleşmeleri ({result.matches.length})
                      </span>
                      {result.contextBlock && (
                        <button
                          type="button"
                          onClick={handleCopyContext}
                          className="h-6 px-2 flex items-center gap-1 text-[10px] text-neutral-300 hover:text-white bg-[#171B22] border border-white/[0.08] rounded"
                        >
                          {copiedContext ? (
                            <Check
                              className="w-3 h-3 text-emerald-400"
                              aria-hidden="true"
                            />
                          ) : (
                            <Copy className="w-3 h-3" aria-hidden="true" />
                          )}
                          <span>
                            {copiedContext ? 'Kopyalandı' : 'Bağlamı Kopyala'}
                          </span>
                        </button>
                      )}
                    </div>

                    {result.matches.length === 0 ? (
                      <div className="p-2.5 text-[11px] text-neutral-500 bg-[#111419] border border-white/[0.06] rounded">
                        Bu rota için henüz indekslenmiş parça bulunmuyor. &quot;Dosya &amp; Ingest&quot; sekmesinden veya HTTP API üzerinden belge ekleyin.
                      </div>
                    ) : (
                      result.matches.map((m, idx) => (
                        <div
                          key={`${m.path ?? 'rag'}-${m.index}-${idx}`}
                          className="p-2 bg-[#111419] border border-white/[0.06] rounded space-y-1"
                        >
                          <div className="flex items-center justify-between gap-2 text-[10px] font-mono tabular-nums">
                            <span className="text-neutral-300 truncate">
                              {m.path ?? `Blok #${m.index + 1}`}
                            </span>
                            <span className="text-emerald-400 shrink-0">
                              {(m.score * 100).toFixed(1)}%
                            </span>
                          </div>
                          <div className="flex items-center justify-between text-[10px] font-mono text-neutral-500">
                            <span>rota: {m.route ?? 'general'}</span>
                            <span>
                              v:{((m.vectorScore ?? 0) * 100).toFixed(0)}% · bm25:
                              {((m.keywordScore ?? 0) * 100).toFixed(0)}%
                              {typeof m.rerankScore === 'number'
                                ? ` · r:${(m.rerankScore * 100).toFixed(0)}%`
                                : ''}
                            </span>
                          </div>
                          <pre className="text-[11px] font-mono text-neutral-200 whitespace-pre-wrap break-all">
                            {m.text}
                          </pre>
                        </div>
                      ))
                    )}
                  </div>
                </>
              )}
            </div>
          )}

          <div className="p-3 bg-[#0B0D10] border border-white/[0.08] rounded-md space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[#F3F4F6]">
                Rota Tanımları ({routes.length})
              </span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={handleResetRoutes}
                  title="Varsayılan A8/ZVM rotalarını geri yükle"
                  className="h-7 px-2 flex items-center gap-1 text-[10px] text-neutral-300 hover:text-white bg-[#171B22] border border-white/[0.08] rounded"
                >
                  <RotateCcw className="w-3 h-3" aria-hidden="true" />
                  <span>Sıfırla</span>
                </button>
                <button
                  type="button"
                  onClick={openCreateEditor}
                  className="h-7 px-2 flex items-center gap-1 text-[10px] font-medium text-[#0B0D10] bg-[#E5A93C] hover:bg-[#F0B94D] rounded"
                >
                  <Plus className="w-3 h-3" aria-hidden="true" />
                  <span>Yeni Rota</span>
                </button>
              </div>
            </div>

            {editorOpen && (
              <div className="p-2.5 bg-[#111419] border border-[#E5A93C]/35 rounded space-y-2">
                <div className="grid grid-cols-2 gap-1.5">
                  <input
                    type="text"
                    placeholder="Rota Adı (örn: FastAPI Servisi)"
                    value={formName}
                    onChange={(e) => setFormName(e.target.value)}
                    className="h-8 px-2 text-xs bg-[#0B0D10] text-neutral-200 border border-white/[0.1] rounded focus:outline-none focus:border-[#E5A93C]"
                  />
                  <input
                    type="text"
                    placeholder="Namespace (örn: fastapi_rag)"
                    value={formNamespace}
                    onChange={(e) => setFormNamespace(e.target.value)}
                    className="h-8 px-2 text-xs font-mono bg-[#0B0D10] text-neutral-200 border border-white/[0.1] rounded focus:outline-none focus:border-[#E5A93C]"
                  />
                </div>

                <input
                  type="text"
                  placeholder="Kısa açıklama"
                  value={formDescription}
                  onChange={(e) => setFormDescription(e.target.value)}
                  className="w-full h-8 px-2 text-xs bg-[#0B0D10] text-neutral-200 border border-white/[0.1] rounded focus:outline-none focus:border-[#E5A93C]"
                />

                <textarea
                  rows={3}
                  placeholder="Örnek sorgu cümleleri (her satıra 1 exemplar)"
                  value={formExemplars}
                  onChange={(e) => setFormExemplars(e.target.value)}
                  className="w-full px-2 py-1.5 text-xs bg-[#0B0D10] text-neutral-200 border border-white/[0.1] rounded resize-none focus:outline-none focus:border-[#E5A93C]"
                />

                <div className="grid grid-cols-3 gap-1.5">
                  <input
                    type="text"
                    placeholder="Anahtar kelimeler (virgülle)"
                    value={formKeywords}
                    onChange={(e) => setFormKeywords(e.target.value)}
                    className="col-span-2 h-8 px-2 text-[11px] font-mono bg-[#0B0D10] text-neutral-200 border border-white/[0.1] rounded focus:outline-none focus:border-[#E5A93C]"
                  />
                  <input
                    type="number"
                    min={0.01}
                    max={0.99}
                    step={0.05}
                    value={formThreshold}
                    onChange={(e) => setFormThreshold(e.target.value)}
                    className="h-8 px-2 text-[11px] font-mono tabular-nums bg-[#0B0D10] text-neutral-200 border border-white/[0.1] rounded focus:outline-none focus:border-[#E5A93C]"
                  />
                </div>

                <input
                  type="text"
                  placeholder="Opsiyonel terminal komutu (örn: ps -ef | grep uvicorn)"
                  value={formMacro}
                  onChange={(e) => setFormMacro(e.target.value)}
                  className="w-full h-8 px-2 text-[11px] font-mono bg-[#0B0D10] text-neutral-200 border border-white/[0.1] rounded focus:outline-none focus:border-[#E5A93C]"
                />

                <div className="flex justify-end gap-1.5">
                  <button
                    type="button"
                    onClick={() => setEditorOpen(false)}
                    className="h-7 px-2.5 text-[11px] text-neutral-400 hover:text-white bg-[#171B22] rounded"
                  >
                    Vazgeç
                  </button>
                  <button
                    type="button"
                    disabled={savingRoute}
                    onClick={handleSaveRoute}
                    className="h-7 px-3 text-[11px] font-semibold text-[#0B0D10] bg-[#E5A93C] hover:bg-[#F0B94D] disabled:opacity-45 rounded"
                  >
                    {savingRoute ? 'Kaydediliyor...' : 'Kaydet'}
                  </button>
                </div>
              </div>
            )}

            <div className="space-y-1.5">
              {routes.map((route) => {
                const chunkCount = indexStats.routes?.[route.namespace] ?? 0;
                const isSynced = syncStatus.syncedRouteIds.includes(route.id);
                return (
                  <div
                    key={route.id}
                    className="p-2 bg-[#111419] border border-white/[0.06] rounded space-y-1"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="text-xs font-medium text-neutral-200 truncate">
                            {route.name}
                          </span>
                          <span className="text-[10px] font-mono text-[#E5A93C]">
                            {route.namespace}
                          </span>
                        </div>
                        <div className="text-[10px] font-mono text-neutral-500">
                          {route.exemplars.length} örnek · eşik:{' '}
                          {route.threshold.toFixed(2)} · {chunkCount} parça
                          {isSynced ? ' · vektör hazır' : ''}
                        </div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => openEditEditor(route)}
                          aria-label={`${route.name} rotasını düzenle`}
                          className="p-1 text-neutral-400 hover:text-white bg-[#171B22] rounded"
                        >
                          <Pencil className="w-3 h-3" aria-hidden="true" />
                        </button>
                        {routes.length > 1 && (
                          <button
                            type="button"
                            onClick={() => handleDeleteRoute(route.id)}
                            aria-label={`${route.name} rotasını sil`}
                            className="p-1 text-neutral-400 hover:text-red-300 bg-[#171B22] rounded"
                          >
                            <Trash2 className="w-3 h-3" aria-hidden="true" />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </>
      )}

      {view === 'pipeline' && (
        <div className="space-y-3">
          {/* Blocklist Card */}
          <div className="p-3 bg-[#0B0D10] border border-white/[0.08] rounded-md space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <ShieldAlert
                  className="w-3.5 h-3.5 text-red-300 shrink-0"
                  aria-hidden="true"
                />
                <span className="text-xs font-semibold text-[#F3F4F6]">
                  1. Blocklist (Kural + Semantic Filtre)
                </span>
              </div>
              <label className="flex items-center gap-1.5 text-[11px] text-neutral-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={pipeline.blocklist.enabled}
                  onChange={(e) =>
                    setPipeline((prev) => ({
                      ...prev,
                      blocklist: {
                        ...prev.blocklist,
                        enabled: e.target.checked,
                      },
                    }))
                  }
                  className="accent-[#E5A93C]"
                />
                <span>Aktif</span>
              </label>
            </div>

            <div>
              <label className="block text-[10px] text-neutral-400 mb-1">
                Engellenecek Desen / Regex Kuralları (satır başına 1 kural, örn: /rm -rf/i)
              </label>
              <textarea
                rows={2}
                value={blockPatternsText}
                onChange={(e) => setBlockPatternsText(e.target.value)}
                placeholder="/rm\s+-rf/i"
                className="w-full px-2 py-1.5 text-[11px] font-mono bg-[#111419] text-neutral-200 border border-white/[0.1] rounded resize-none focus:outline-none focus:border-[#E5A93C]"
              />
            </div>

            <div>
              <label className="block text-[10px] text-neutral-400 mb-1">
                Semantic Block Exemplar&apos;ları (satır başına 1 örnek)
              </label>
              <textarea
                rows={2}
                value={blockExemplarsText}
                onChange={(e) => setBlockExemplarsText(e.target.value)}
                placeholder="opsiyonel anlamsal engelleme cümlesi..."
                className="w-full px-2 py-1.5 text-[11px] bg-[#111419] text-neutral-200 border border-white/[0.1] rounded resize-none focus:outline-none focus:border-[#E5A93C]"
              />
            </div>

            <div className="grid grid-cols-3 gap-1.5">
              <div>
                <label className="block text-[10px] text-neutral-400 mb-1">
                  Semantic Eşik
                </label>
                <input
                  type="number"
                  min={0.05}
                  max={0.99}
                  step={0.05}
                  value={pipeline.blocklist.threshold}
                  onChange={(e) =>
                    setPipeline((prev) => ({
                      ...prev,
                      blocklist: {
                        ...prev.blocklist,
                        threshold: Number(e.target.value) || 0.72,
                      },
                    }))
                  }
                  className="w-full h-8 px-2 text-[11px] font-mono tabular-nums bg-[#111419] text-neutral-200 border border-white/[0.1] rounded focus:outline-none focus:border-[#E5A93C]"
                />
              </div>
              <div className="col-span-2">
                <label className="block text-[10px] text-neutral-400 mb-1">
                  Harici Blocklist URL / Port (ops.)
                </label>
                <input
                  type="text"
                  value={pipeline.blocklist.externalEndpointUrl}
                  onChange={(e) =>
                    setPipeline((prev) => ({
                      ...prev,
                      blocklist: {
                        ...prev.blocklist,
                        externalEndpointUrl: e.target.value,
                      },
                    }))
                  }
                  placeholder="http://127.0.0.1:8003/v1/blocklist"
                  className="w-full h-8 px-2 text-[11px] font-mono bg-[#111419] text-neutral-200 border border-white/[0.1] rounded focus:outline-none focus:border-[#E5A93C]"
                />
              </div>
            </div>
          </div>

          {/* Enforcer Card */}
          <div className="p-3 bg-[#0B0D10] border border-white/[0.08] rounded-md space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <Shield
                  className="w-3.5 h-3.5 text-emerald-300 shrink-0"
                  aria-hidden="true"
                />
                <span className="text-xs font-semibold text-[#F3F4F6]">
                  2. Enforcer (Rota &amp; Çıktı Politikası)
                </span>
              </div>
              <label className="flex items-center gap-1.5 text-[11px] text-neutral-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={pipeline.enforcer.enabled}
                  onChange={(e) =>
                    setPipeline((prev) => ({
                      ...prev,
                      enforcer: {
                        ...prev.enforcer,
                        enabled: e.target.checked,
                      },
                    }))
                  }
                  className="accent-[#E5A93C]"
                />
                <span>Aktif</span>
              </label>
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              <div>
                <label className="block text-[10px] text-neutral-400 mb-1">
                  Komut Politikası
                </label>
                <select
                  value={pipeline.enforcer.commandPolicy}
                  onChange={(e) =>
                    setPipeline((prev) => ({
                      ...prev,
                      enforcer: {
                        ...prev.enforcer,
                        commandPolicy: e.target.value as
                          | 'allow'
                          | 'confirm'
                          | 'deny',
                      },
                    }))
                  }
                  className="w-full h-8 px-2 text-[11px] font-mono bg-[#111419] text-neutral-200 border border-white/[0.1] rounded focus:outline-none focus:border-[#E5A93C]"
                >
                  <option value="allow">allow (Serbest)</option>
                  <option value="confirm">confirm (2-Tık Onay)</option>
                  <option value="deny">deny (Komutu Engelle)</option>
                </select>
              </div>

              <div>
                <label className="block text-[10px] text-neutral-400 mb-1">
                  Maks Bağlam Char (0=sınırsız)
                </label>
                <input
                  type="number"
                  min={0}
                  step={500}
                  value={pipeline.enforcer.maxContextChars}
                  onChange={(e) =>
                    setPipeline((prev) => ({
                      ...prev,
                      enforcer: {
                        ...prev.enforcer,
                        maxContextChars: Math.max(
                          0,
                          Number(e.target.value) || 0
                        ),
                      },
                    }))
                  }
                  className="w-full h-8 px-2 text-[11px] font-mono tabular-nums bg-[#111419] text-neutral-200 border border-white/[0.1] rounded focus:outline-none focus:border-[#E5A93C]"
                />
              </div>
            </div>

            <label className="flex items-center gap-2 text-[11px] text-neutral-300 cursor-pointer">
              <input
                type="checkbox"
                checked={pipeline.enforcer.strictNamespace}
                onChange={(e) =>
                  setPipeline((prev) => ({
                    ...prev,
                    enforcer: {
                      ...prev.enforcer,
                      strictNamespace: e.target.checked,
                    },
                  }))
                }
                className="accent-[#E5A93C]"
              />
              <span>
                Strict Namespace (Rota boşsa tüm indekse fallback yapma)
              </span>
            </label>

            <div>
              <label className="block text-[10px] text-neutral-400 mb-1">
                Zorunlu Rota Kuralları (pattern =&gt; route)
              </label>
              <textarea
                rows={2}
                value={forceRulesText}
                onChange={(e) => setForceRulesText(e.target.value)}
                placeholder="/bat0|wlan0/ => network_mesh"
                className="w-full px-2 py-1.5 text-[11px] font-mono bg-[#111419] text-neutral-200 border border-white/[0.1] rounded resize-none focus:outline-none focus:border-[#E5A93C]"
              />
            </div>

            <div>
              <label className="block text-[10px] text-neutral-400 mb-1">
                Harici Enforcer URL / Port (ops.)
              </label>
              <input
                type="text"
                value={pipeline.enforcer.externalEndpointUrl}
                onChange={(e) =>
                  setPipeline((prev) => ({
                    ...prev,
                    enforcer: {
                      ...prev.enforcer,
                      externalEndpointUrl: e.target.value,
                    },
                  }))
                }
                placeholder="http://127.0.0.1:8004/v1/enforce"
                className="w-full h-8 px-2 text-[11px] font-mono bg-[#111419] text-neutral-200 border border-white/[0.1] rounded focus:outline-none focus:border-[#E5A93C]"
              />
            </div>
          </div>

          {/* Reranker Card */}
          <div className="p-3 bg-[#0B0D10] border border-white/[0.08] rounded-md space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <Sliders
                  className="w-3.5 h-3.5 text-[#E5A93C] shrink-0"
                  aria-hidden="true"
                />
                <span className="text-xs font-semibold text-[#F3F4F6]">
                  3. Reranker (2. Aşama Sıralama)
                </span>
              </div>
              <label className="flex items-center gap-1.5 text-[11px] text-neutral-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={pipeline.reranker.enabled}
                  onChange={(e) =>
                    setPipeline((prev) => ({
                      ...prev,
                      reranker: {
                        ...prev.reranker,
                        enabled: e.target.checked,
                      },
                    }))
                  }
                  className="accent-[#E5A93C]"
                />
                <span>Aktif</span>
              </label>
            </div>

            <div className="grid grid-cols-3 gap-1.5">
              <div className="col-span-2">
                <label className="block text-[10px] text-neutral-400 mb-1">
                  Reranker Modu
                </label>
                <select
                  value={pipeline.reranker.mode}
                  onChange={(e) =>
                    setPipeline((prev) => ({
                      ...prev,
                      reranker: {
                        ...prev.reranker,
                        mode:
                          e.target.value === 'http-rerank'
                            ? 'http-rerank'
                            : 'local-rrf',
                      },
                    }))
                  }
                  className="w-full h-8 px-2 text-[11px] font-mono bg-[#111419] text-neutral-200 border border-white/[0.1] rounded focus:outline-none focus:border-[#E5A93C]"
                >
                  <option value="local-rrf">local-rrf (Yerel RRF)</option>
                  <option value="http-rerank">
                    http-rerank (NVIDIA / FastAPI)
                  </option>
                </select>
              </div>
              <div>
                <label className="block text-[10px] text-neutral-400 mb-1">
                  Aday (topN)
                </label>
                <input
                  type="number"
                  min={1}
                  max={200}
                  value={pipeline.reranker.topN}
                  onChange={(e) =>
                    setPipeline((prev) => ({
                      ...prev,
                      reranker: {
                        ...prev.reranker,
                        topN: Math.max(1, Number(e.target.value) || 18),
                      },
                    }))
                  }
                  className="w-full h-8 px-2 text-[11px] font-mono tabular-nums bg-[#111419] text-neutral-200 border border-white/[0.1] rounded focus:outline-none focus:border-[#E5A93C]"
                />
              </div>
            </div>

            <div>
              <label className="block text-[10px] text-neutral-400 mb-1">
                Reranker Endpoint URL / Port (boş = NVIDIA NIM NeMo Rerank)
              </label>
              <input
                type="text"
                value={pipeline.reranker.endpointUrl}
                onChange={(e) =>
                  setPipeline((prev) => ({
                    ...prev,
                    reranker: {
                      ...prev.reranker,
                      endpointUrl: e.target.value,
                    },
                  }))
                }
                placeholder="http://127.0.0.1:8002/v1/rerank"
                className="w-full h-8 px-2 text-[11px] font-mono bg-[#111419] text-neutral-200 border border-white/[0.1] rounded focus:outline-none focus:border-[#E5A93C]"
              />
            </div>

            <div>
              <label className="block text-[10px] text-neutral-400 mb-1">
                Reranker Model
              </label>
              <input
                type="text"
                value={pipeline.reranker.model}
                onChange={(e) =>
                  setPipeline((prev) => ({
                    ...prev,
                    reranker: {
                      ...prev.reranker,
                      model: e.target.value,
                    },
                  }))
                }
                placeholder="nvidia/llama-3.2-nv-rerankqa-1b-v2"
                className="w-full h-8 px-2 text-[11px] font-mono bg-[#111419] text-neutral-200 border border-white/[0.1] rounded focus:outline-none focus:border-[#E5A93C]"
              />
            </div>
          </div>

          {pipelineNotice && (
            <div className="p-2 text-[11px] text-emerald-200 bg-emerald-950/30 border border-emerald-500/30 rounded">
              {pipelineNotice}
            </div>
          )}

          <button
            type="button"
            disabled={savingPipeline}
            onClick={handleSavePipeline}
            className="w-full h-9 px-3 flex items-center justify-center gap-1.5 text-xs font-semibold text-[#0B0D10] bg-[#E5A93C] hover:bg-[#F0B94D] disabled:opacity-45 rounded-md transition-colors"
          >
            <Save className="w-3.5 h-3.5" aria-hidden="true" />
            <span>
              {savingPipeline
                ? 'Kaydediliyor...'
                : 'Pipeline Ayarlarını Kaydet'}
            </span>
          </button>
        </div>
      )}

      {view === 'ports' && (
        <div className="space-y-3">
          <div className="p-3 bg-[#0B0D10] border border-white/[0.08] rounded-md space-y-2">
            <div className="text-xs font-semibold text-[#F3F4F6]">
              Semantic Router Mimarisi
            </div>
            <p className="text-[11px] text-neutral-400 leading-relaxed">
              Sorguyu LLM/RAG öncesinde anlamsal olarak sınıflandıran karar katmanıdır:
              <span className="block font-mono text-[10px] text-[#E5A93C] mt-1">
                Query → Blocklist → Enforcer Pre-Route → Route Classifier → Hibrit RAG → Reranker → Enforcer Çıktı
              </span>
            </p>
          </div>

          <div className="p-3 bg-[#0B0D10] border border-white/[0.08] rounded-md space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[#F3F4F6]">
                Aktif Uygulama Portu ({activeAppPort})
              </span>
              <span className="text-[10px] font-mono text-emerald-400">
                CANLI HTTP
              </span>
            </div>
            <div className="space-y-1 text-[11px] font-mono">
              <div className="flex justify-between gap-2 text-neutral-300">
                <span>Router + Pipeline</span>
                <span className="text-[#E5A93C]">
                  :{activeAppPort}/api/rag/router
                </span>
              </div>
              <div className="flex justify-between gap-2 text-neutral-300">
                <span>Standalone Reranker</span>
                <span className="text-[#E5A93C]">
                  :{activeAppPort}/api/rag/rerank
                </span>
              </div>
              <div className="flex justify-between gap-2 text-neutral-300">
                <span>Doğrudan Ingest</span>
                <span className="text-[#E5A93C]">
                  :{activeAppPort}/api/rag/ingest
                </span>
              </div>
              <div className="flex justify-between gap-2 text-neutral-300">
                <span>Hibrit Vektör DB</span>
                <span className="text-[#E5A93C]">
                  :{activeAppPort}/api/nvidia/index
                </span>
              </div>
              <div className="flex justify-between gap-2 text-neutral-300">
                <span>Embed / PTY Arama</span>
                <span className="text-[#E5A93C]">
                  :{activeAppPort}/api/nvidia/embed
                </span>
              </div>
            </div>
          </div>

          <div className="p-3 bg-[#0B0D10] border border-white/[0.08] rounded-md space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[#F3F4F6]">
                Ayrı Gateway Portu (RAG_GATEWAY_PORT)
              </span>
              <span
                className={`text-[10px] font-mono ${
                  ports?.gatewayPort ? 'text-emerald-400' : 'text-neutral-500'
                }`}
              >
                {ports?.gatewayPort ? `:${ports.gatewayPort} AKTİF` : 'opsiyonel'}
              </span>
            </div>
            <p className="text-[11px] text-neutral-400 leading-relaxed">
              ZVM/A8 üzerinde ayrı bir mikro-servis portu açmak için ortam değişkenine{' '}
              <code className="text-[#E5A93C] font-mono">RAG_GATEWAY_PORT=8787</code>{' '}
              ekleyin. Açıldığında{' '}
              <code className="font-mono text-neutral-300">/health</code>,{' '}
              <code className="font-mono text-neutral-300">/v1/route</code>,{' '}
              <code className="font-mono text-neutral-300">/v1/rerank</code>,{' '}
              <code className="font-mono text-neutral-300">/v1/ingest</code>,{' '}
              <code className="font-mono text-neutral-300">/v1/index</code>{' '}
              rotalarını sunar.
            </p>
          </div>

          <div className="p-3 bg-[#0B0D10] border border-white/[0.08] rounded-md space-y-1.5">
            <div className="text-xs font-semibold text-[#F3F4F6]">
              Harici Mikro-Servis Portları
            </div>
            <div className="space-y-1 text-[10px] font-mono">
              <div className="flex justify-between gap-2">
                <span className="text-neutral-400">Embeddings:</span>
                <span className="text-neutral-200 truncate">
                  {endpointUrl.trim() || 'NVIDIA NIM (:443)'}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-neutral-400">Reranker:</span>
                <span className="text-neutral-200 truncate">
                  {pipeline.reranker.mode === 'local-rrf'
                    ? 'Dahili local-rrf (:3000)'
                    : pipeline.reranker.endpointUrl.trim() ||
                      'NVIDIA NIM Rerank (:443)'}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-neutral-400">Blocklist:</span>
                <span className="text-neutral-200 truncate">
                  {pipeline.blocklist.externalEndpointUrl.trim() ||
                    'Dahili kurallar (:3000)'}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-neutral-400">Enforcer:</span>
                <span className="text-neutral-200 truncate">
                  {pipeline.enforcer.externalEndpointUrl.trim() ||
                    'Dahili kurallar (:3000)'}
                </span>
              </div>
            </div>
          </div>

          <div className="p-3 bg-[#0B0D10] border border-white/[0.08] rounded-md space-y-2">
            <div className="text-xs font-semibold text-[#F3F4F6]">
              Hızlı curl Testleri
            </div>
            <div className="space-y-1.5">
              <div className="p-2 bg-[#111419] border border-white/[0.06] rounded space-y-1">
                <div className="flex items-center justify-between text-[10px] text-neutral-400">
                  <span>Router &amp; RAG</span>
                  <button
                    type="button"
                    onClick={() => handleCopyText('router', routerCurl)}
                    className="flex items-center gap-1 text-[#E5A93C] hover:text-[#F0B94D]"
                  >
                    {copiedCurl === 'router' ? (
                      <Check className="w-3 h-3" aria-hidden="true" />
                    ) : (
                      <Copy className="w-3 h-3" aria-hidden="true" />
                    )}
                    <span>{copiedCurl === 'router' ? 'Kopyalandı' : 'Kopyala'}</span>
                  </button>
                </div>
                <pre className="text-[10px] font-mono text-neutral-300 whitespace-pre-wrap break-all">
                  {routerCurl}
                </pre>
              </div>

              <div className="p-2 bg-[#111419] border border-white/[0.06] rounded space-y-1">
                <div className="flex items-center justify-between text-[10px] text-neutral-400">
                  <span>Standalone Reranker</span>
                  <button
                    type="button"
                    onClick={() => handleCopyText('rerank', rerankCurl)}
                    className="flex items-center gap-1 text-[#E5A93C] hover:text-[#F0B94D]"
                  >
                    {copiedCurl === 'rerank' ? (
                      <Check className="w-3 h-3" aria-hidden="true" />
                    ) : (
                      <Copy className="w-3 h-3" aria-hidden="true" />
                    )}
                    <span>{copiedCurl === 'rerank' ? 'Kopyalandı' : 'Kopyala'}</span>
                  </button>
                </div>
                <pre className="text-[10px] font-mono text-neutral-300 whitespace-pre-wrap break-all">
                  {rerankCurl}
                </pre>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

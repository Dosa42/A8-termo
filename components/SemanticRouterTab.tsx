'use client';

import { useState } from 'react';
import {
  Check,
  Copy,
  GitBranch,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Terminal,
  Trash2,
} from 'lucide-react';
import type {
  NvidiaEmbedModelId,
  NvidiaTruncateMode,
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

  const runRouteAndSearch = async () => {
    const trimmed = query.trim();
    if (!trimmed) {
      setError('Lütfen yönlendirilecek ve RAG üzerinde aranacak sorguyu girin.');
      return;
    }
    setError('');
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

  const syncedCount = syncStatus.syncedRouteIds.length;

  return (
    <div className="space-y-4">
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

      {error && (
        <div
          role="alert"
          className="p-2.5 text-xs text-red-200 bg-red-950/35 border border-red-500/30 rounded-md leading-relaxed"
        >
          {error}
        </div>
      )}

      {result && (
        <div className="p-3 bg-[#0B0D10] border border-white/[0.08] rounded-md space-y-3">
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

          {result.macroCommand && (
            <div className="p-2 bg-[#111419] border border-white/[0.07] rounded space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] uppercase tracking-wide text-neutral-400 font-medium">
                  Rota Komutu
                </span>
                <button
                  type="button"
                  disabled={!isConnected}
                  onClick={() => onInjectCommand(result.macroCommand!, true)}
                  title={
                    isConnected
                      ? 'Komutu canlı PTY terminalinde çalıştır'
                      : 'Çalıştırmak için önce bir PTY düğümüne bağlanın'
                  }
                  className="h-6 px-2 flex items-center gap-1 text-[10px] font-semibold text-[#0B0D10] bg-[#E5A93C] hover:bg-[#F0B94D] disabled:opacity-40 rounded transition-colors"
                >
                  <Play className="w-2.5 h-2.5" aria-hidden="true" />
                  <span>Terminalde Çalıştır</span>
                </button>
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
                  <span>{copiedContext ? 'Kopyalandı' : 'Bağlamı Kopyala'}</span>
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
                    </span>
                  </div>
                  <pre className="text-[11px] font-mono text-neutral-200 whitespace-pre-wrap break-all">
                    {m.text}
                  </pre>
                </div>
              ))
            )}
          </div>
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
    </div>
  );
}

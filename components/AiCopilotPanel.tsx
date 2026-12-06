'use client';

import { useEffect, useState } from 'react';
import {
  ArrowUp,
  Cpu,
  Database,
  FileText,
  Folder,
  FolderSearch,
  GitBranch,
  HardDrive,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Trash2,
  Upload,
} from 'lucide-react';
import { NVIDIA_EMBED_MODELS } from '@/lib/embeddings';
import type {
  FsEntry,
  IngestOptions,
  NvidiaEmbedModelId,
  NvidiaEmbedResult,
  NvidiaEncodingFormat,
  NvidiaInputType,
  NvidiaTruncateMode,
  SemanticRoute,
  VectorIndexStats,
} from '@/lib/types';
import SemanticRouterTab from './SemanticRouterTab';

type EmbedSubTab = 'vector' | 'router' | 'explorer' | 'options';

interface RouterSyncStatus {
  model: string;
  endpointUrl: string;
  syncedRouteIds: string[];
  totalRoutes: number;
}

interface AiCopilotPanelProps {
  isConnected: boolean;
  onGetTerminalTail: () => string;
  onInjectCommand: (command: string, execute?: boolean) => void;
  nvidiaKeyReady: boolean;
  nvidiaKeySource: 'env' | 'ramdisk' | 'none';
  nvidiaKeyProbing: boolean;
  nvidiaKeyMessage: string;
  onProbeNvidiaKey: () => void;
  fsPath: string;
  fsEntries: FsEntry[];
  fsLoading: boolean;
  fsError: string;
  onListDir: (path: string) => void;
  ingestStage: 'idle' | 'reading' | 'embedding' | 'done' | 'error';
  ingestMessage: string;
  indexStats: VectorIndexStats;
  onIngestDir: (options: IngestOptions) => void;
  onClearIndex: () => void;
  onIndexStatsUpdated?: (stats: VectorIndexStats) => void;
}

function getParentDir(path: string): string {
  const clean = path.trim().replace(/\/+/g, '/');
  if (!clean || clean === '/') return '/';
  const trimmed =
    clean.length > 1 && clean.endsWith('/') ? clean.slice(0, -1) : clean;
  const idx = trimmed.lastIndexOf('/');
  return idx <= 0 ? '/' : trimmed.slice(0, idx);
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}K`;
  return `${(bytes / (1024 * 1024)).toFixed(1)}M`;
}

function formatShortModelLabel(modelId: string): string {
  if (modelId === 'nvidia/nemotron-3.5-embed-1b') return 'nemotron-3.5-1b';
  if (modelId === 'nvidia/nemotron-3.5-embed-8b') return 'nemotron-3.5-8b';
  return modelId;
}

export default function AiCopilotPanel({
  isConnected,
  onGetTerminalTail,
  onInjectCommand,
  nvidiaKeyReady,
  nvidiaKeySource,
  nvidiaKeyProbing,
  nvidiaKeyMessage,
  onProbeNvidiaKey,
  fsPath,
  fsEntries,
  fsLoading,
  fsError,
  onListDir,
  ingestStage,
  ingestMessage,
  indexStats,
  onIngestDir,
  onClearIndex,
  onIndexStatsUpdated,
}: AiCopilotPanelProps) {
  const [subTab, setSubTab] = useState<EmbedSubTab>('vector');

  const [embedModel, setEmbedModel] = useState<NvidiaEmbedModelId>(
    'nvidia/nemotron-3.5-embed-1b'
  );
  const [endpointUrl, setEndpointUrl] = useState<string>('');
  const [embedInputType, setEmbedInputType] =
    useState<NvidiaInputType>('query');
  const [encodingFormat, setEncodingFormat] =
    useState<NvidiaEncodingFormat>('float');
  const [truncateMode, setTruncateMode] = useState<NvidiaTruncateMode>('END');
  const [batchSize, setBatchSize] = useState<number>(16);
  const [topK, setTopK] = useState<number>(5);
  const [minScore, setMinScore] = useState<number>(0);
  const [hybridWeight, setHybridWeight] = useState<number>(0.72);

  const [embedText, setEmbedText] = useState('');
  const [embedLoading, setEmbedLoading] = useState(false);
  const [embedError, setEmbedError] = useState('');
  const [embedResult, setEmbedResult] = useState<NvidiaEmbedResult | null>(null);

  const [routes, setRoutes] = useState<SemanticRoute[]>([]);
  const [syncStatus, setSyncStatus] = useState<RouterSyncStatus>({
    model: 'nvidia/nemotron-3.5-embed-1b',
    endpointUrl: '',
    syncedRouteIds: [],
    totalRoutes: 0,
  });

  const [explorerInput, setExplorerInput] = useState('/root');
  const [ingestPath, setIngestPath] = useState('/root');
  const [ingestRoute, setIngestRoute] = useState('general');
  const [maxDepth, setMaxDepth] = useState(4);
  const [maxFiles, setMaxFiles] = useState(50);
  const [maxFileKb, setMaxFileKb] = useState(64);
  const [chunkSize, setChunkSize] = useState(800);
  const [chunkOverlap, setChunkOverlap] = useState(120);
  const [extensions, setExtensions] = useState(
    '*.py,*.ts,*.js,*.sh,*.json,*.md,*.conf,*.txt'
  );
  const [excludeDirs, setExcludeDirs] = useState(
    'node_modules,.git,__pycache__,proc,sys,dev'
  );
  const [ingestMode, setIngestMode] = useState<'replace' | 'append'>('replace');

  const [notePath, setNotePath] = useState('/notes/a8-runbook.md');
  const [noteContent, setNoteContent] = useState('');
  const [noteIngesting, setNoteIngesting] = useState(false);
  const [noteFeedback, setNoteFeedback] = useState('');

  useEffect(() => {
    let cancelled = false;
    const params = new URLSearchParams();
    if (embedModel) params.set('model', embedModel);
    if (endpointUrl.trim()) params.set('endpointUrl', endpointUrl.trim());

    fetch(`/api/rag/router?${params.toString()}`)
      .then((res) => res.json())
      .then(
        (data: {
          routes?: SemanticRoute[];
          syncStatus?: RouterSyncStatus;
          stats?: VectorIndexStats;
        }) => {
          if (cancelled) return;
          if (Array.isArray(data.routes)) setRoutes(data.routes);
          if (data.syncStatus) setSyncStatus(data.syncStatus);
          if (data.stats && onIndexStatsUpdated) onIndexStatsUpdated(data.stats);
        }
      )
      .catch(() => {
        // ignore initial fetch error
      });

    return () => {
      cancelled = true;
    };
  }, [embedModel, endpointUrl, onIndexStatsUpdated]);

  const selectedNvidiaModel =
    NVIDIA_EMBED_MODELS.find((m) => m.id === embedModel) ?? {
      id: embedModel,
      label: embedModel,
      requiresInputType: true,
      summary: 'Özel /v1/embeddings modeli',
    };

  const runNvidiaEmbed = async (mode: 'embed' | 'search-pty' | 'search-index') => {
    const trimmed = embedText.trim();
    if (!trimmed) {
      setEmbedError('Lütfen vektörleştirmek veya aramak için metin girin.');
      return;
    }

    setEmbedError('');
    setEmbedLoading(true);

    try {
      if (mode === 'search-index') {
        const res = await fetch('/api/nvidia/index', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            query: trimmed,
            topK,
            minScore,
            hybridWeight,
            endpointUrl: endpointUrl.trim() || undefined,
            truncate: truncateMode,
          }),
        });
        const data = (await res.json()) as NvidiaEmbedResult & {
          error?: string;
          needsRamdiskProbe?: boolean;
        };
        if (!res.ok || data.error) {
          if (data.needsRamdiskProbe && isConnected) onProbeNvidiaKey();
          setEmbedError(data.error ?? 'İndeks araması başarısız oldu.');
          setEmbedResult(null);
        } else {
          setEmbedResult(data);
        }
        return;
      }

      const terminalContext =
        mode === 'search-pty' ? onGetTerminalTail() : undefined;
      const res = await fetch('/api/nvidia/embed', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: embedModel,
          endpointUrl: endpointUrl.trim() || undefined,
          mode,
          text: trimmed,
          inputType: embedInputType,
          encodingFormat,
          truncate: truncateMode,
          topK,
          minScore,
          terminalContext,
        }),
      });

      const data = (await res.json()) as NvidiaEmbedResult & {
        error?: string;
        needsRamdiskProbe?: boolean;
      };
      if (!res.ok || data.error) {
        if (data.needsRamdiskProbe && isConnected) {
          onProbeNvidiaKey();
        }
        setEmbedError(data.error ?? 'Embedding API isteği başarısız oldu.');
        setEmbedResult(null);
      } else {
        setEmbedResult(data);
      }
    } catch {
      setEmbedError('Sunucu ile bağlantı kurulamadı.');
      setEmbedResult(null);
    } finally {
      setEmbedLoading(false);
    }
  };

  const navigateExplorer = (nextPath: string) => {
    setExplorerInput(nextPath);
    onListDir(nextPath);
  };

  const handleStartRecursiveIngest = () => {
    onIngestDir({
      rootPath: ingestPath.trim() || '/',
      maxDepth,
      extensions,
      excludeDirs,
      chunkSize,
      chunkOverlap,
      maxFileKb,
      maxFiles,
      mode: ingestMode,
      model: embedModel,
      endpointUrl: endpointUrl.trim() || undefined,
      route: ingestRoute,
      truncate: truncateMode,
      batchSize,
    });
  };

  const handleDirectNoteIngest = async () => {
    const trimmed = noteContent.trim();
    if (!trimmed) {
      setNoteFeedback('Lütfen indekslenecek metin içeriğini girin.');
      return;
    }
    setNoteIngesting(true);
    setNoteFeedback('');
    try {
      const res = await fetch('/api/rag/ingest', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          route: ingestRoute,
          path: notePath.trim() || '/notes/doc.md',
          content: trimmed,
          mode: 'append',
          model: embedModel,
          endpointUrl: endpointUrl.trim() || undefined,
          chunkSize,
          chunkOverlap,
          truncate: truncateMode,
          batchSize,
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        chunksEmbedded?: number;
        stats?: VectorIndexStats;
        error?: string;
        needsRamdiskProbe?: boolean;
      };
      if (!res.ok || data.error) {
        if (data.needsRamdiskProbe && isConnected) onProbeNvidiaKey();
        setNoteFeedback(data.error ?? 'Metin indekslenemedi.');
      } else {
        setNoteFeedback(
          `Kaydedildi (${ingestRoute}): ${data.chunksEmbedded ?? 0} parça vektör DB'ye eklendi.`
        );
        setNoteContent('');
        if (data.stats && onIndexStatsUpdated) onIndexStatsUpdated(data.stats);
      }
    } catch {
      setNoteFeedback('RAG ingest sunucusuna bağlanılamadı.');
    } finally {
      setNoteIngesting(false);
    }
  };

  const isIngesting =
    ingestStage === 'reading' || ingestStage === 'embedding';

  const availableRouteOptions = Array.from(
    new Set(['general', ...routes.map((r) => r.namespace)])
  );

  return (
    <aside
      aria-label="NVIDIA Embedding Paneli"
      className="flex flex-col h-full bg-[#111419] border-l border-white/[0.08] min-h-0"
    >
      {/* Header + Ramdisk Key Status + 4 Sub-tabs */}
      <div className="p-4 border-b border-white/[0.08] space-y-3 shrink-0">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-[#F3F4F6]">
              NVIDIA Embed
            </h2>
            <p className="text-[11px] text-neutral-500 mt-0.5 truncate">
              {embedModel} · {encodingFormat} · {truncateMode}
            </p>
          </div>
          {indexStats.chunkCount > 0 && (
            <div className="text-[11px] font-mono tabular-nums text-emerald-400 whitespace-nowrap">
              {indexStats.fileCount}d / {indexStats.chunkCount}v
            </div>
          )}
        </div>

        {/* Compact Ramdisk Key Row */}
        <div className="p-2 bg-[#0B0D10] border border-white/[0.08] rounded-md space-y-1">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 min-w-0">
              <HardDrive
                className={`w-3.5 h-3.5 shrink-0 ${
                  nvidiaKeyReady ? 'text-emerald-400' : 'text-[#E5A93C]'
                }`}
                aria-hidden="true"
              />
              <span className="text-[11px] font-medium text-neutral-200 truncate">
                {nvidiaKeyReady
                  ? nvidiaKeySource === 'ramdisk'
                    ? 'Anahtar: Ramdisk Hazır'
                    : 'Anahtar: Ortam Hazır'
                  : 'Anahtar: Ramdisk Bekleniyor'}
              </span>
            </div>
            <button
              type="button"
              disabled={nvidiaKeyProbing}
              onClick={onProbeNvidiaKey}
              className="h-6 px-2 text-[11px] font-medium text-[#E5A93C] hover:text-[#F0B94D] bg-[#171B22] hover:bg-[#1E242E] border border-white/[0.08] disabled:opacity-45 rounded transition-colors whitespace-nowrap shrink-0"
            >
              {nvidiaKeyProbing ? 'Okunuyor...' : "Ramdisk'ten Oku"}
            </button>
          </div>
          {nvidiaKeyMessage && (
            <p className="text-[11px] text-neutral-400 leading-snug">
              {nvidiaKeyMessage}
            </p>
          )}
        </div>

        {/* 4-Tab Workbench Switcher */}
        <div
          role="tablist"
          aria-label="NVIDIA Embed çalışma sekmeleri"
          className="grid grid-cols-4 gap-1 p-1 bg-[#0B0D10] rounded-md border border-white/[0.06]"
        >
          <button
            role="tab"
            type="button"
            aria-selected={subTab === 'vector'}
            onClick={() => setSubTab('vector')}
            className={`h-8 px-1 flex items-center justify-center gap-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap ${
              subTab === 'vector'
                ? 'bg-[#1D222C] text-[#F3F4F6]'
                : 'text-neutral-400 hover:text-neutral-200'
            }`}
          >
            <Search className="w-3 h-3 shrink-0" aria-hidden="true" />
            <span>Vektör &amp; Ara</span>
          </button>
          <button
            role="tab"
            type="button"
            aria-selected={subTab === 'router'}
            onClick={() => setSubTab('router')}
            className={`h-8 px-1 flex items-center justify-center gap-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap ${
              subTab === 'router'
                ? 'bg-[#1D222C] text-[#E5A93C]'
                : 'text-neutral-400 hover:text-neutral-200'
            }`}
          >
            <GitBranch className="w-3 h-3 shrink-0" aria-hidden="true" />
            <span>Router</span>
          </button>
          <button
            role="tab"
            type="button"
            aria-selected={subTab === 'explorer'}
            onClick={() => setSubTab('explorer')}
            className={`h-8 px-1 flex items-center justify-center gap-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap ${
              subTab === 'explorer'
                ? 'bg-[#1D222C] text-[#E5A93C]'
                : 'text-neutral-400 hover:text-neutral-200'
            }`}
          >
            <FolderSearch className="w-3 h-3 shrink-0" aria-hidden="true" />
            <span>Dosya &amp; Ingest</span>
          </button>
          <button
            role="tab"
            type="button"
            aria-selected={subTab === 'options'}
            onClick={() => setSubTab('options')}
            className={`h-8 px-1 flex items-center justify-center gap-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap ${
              subTab === 'options'
                ? 'bg-[#1D222C] text-[#F3F4F6]'
                : 'text-neutral-400 hover:text-neutral-200'
            }`}
          >
            <SlidersHorizontal
              className="w-3 h-3 shrink-0"
              aria-hidden="true"
            />
            <span>Opsiyonlar</span>
          </button>
        </div>
      </div>

      {/* Tab Body */}
      <div className="flex-1 overflow-y-auto p-4 space-y-4 min-h-0">
        {subTab === 'vector' && (
          <>
            <div className="grid grid-cols-2 gap-1.5">
              {NVIDIA_EMBED_MODELS.map((m) => {
                const selected = m.id === embedModel;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => {
                      setEmbedModel(m.id);
                      setEmbedError('');
                    }}
                    className={`p-2 rounded-md border text-left transition-colors ${
                      selected
                        ? 'bg-[#171B22] border-[#E5A93C]/50 text-[#F3F4F6]'
                        : 'bg-[#0B0D10] border-white/[0.08] text-neutral-400 hover:text-neutral-200'
                    }`}
                  >
                    <div className="text-[11px] font-mono truncate">
                      {formatShortModelLabel(m.id)}
                    </div>
                  </button>
                );
              })}
            </div>

            {selectedNvidiaModel.requiresInputType && (
              <div className="grid grid-cols-2 gap-1 p-1 bg-[#0B0D10] rounded-md border border-white/[0.06]">
                <button
                  type="button"
                  onClick={() => setEmbedInputType('query')}
                  className={`h-7 text-[11px] font-mono rounded transition-colors ${
                    embedInputType === 'query'
                      ? 'bg-[#1D222C] text-[#F3F4F6]'
                      : 'text-neutral-400 hover:text-neutral-200'
                  }`}
                >
                  query (Sorgu)
                </button>
                <button
                  type="button"
                  onClick={() => setEmbedInputType('passage')}
                  className={`h-7 text-[11px] font-mono rounded transition-colors ${
                    embedInputType === 'passage'
                      ? 'bg-[#1D222C] text-[#F3F4F6]'
                      : 'text-neutral-400 hover:text-neutral-200'
                  }`}
                >
                  passage (Belge)
                </button>
              </div>
            )}

            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="nvidia-embed-input"
                  className="text-xs font-medium text-neutral-300"
                >
                  Metin veya Arama Sorgusu
                </label>
                <button
                  type="button"
                  onClick={() => {
                    const tail = onGetTerminalTail();
                    if (tail) {
                      setEmbedText(tail);
                      setEmbedError('');
                    } else {
                      setEmbedError('Terminal tamponunda henüz çıktı yok.');
                    }
                  }}
                  className="text-[11px] text-[#E5A93C] hover:text-[#F0B94D] whitespace-nowrap"
                >
                  PTY Çıktısını Al
                </button>
              </div>

              <textarea
                id="nvidia-embed-input"
                rows={3}
                value={embedText}
                onChange={(e) => {
                  setEmbedText(e.target.value);
                  if (embedError) setEmbedError('');
                }}
                placeholder="Vektörleştirilecek metin veya indeks/PTY arama sorgusu..."
                className="w-full px-3 py-2 text-xs bg-[#0B0D10] text-[#E6E9EF] placeholder:text-neutral-600 border border-white/[0.1] rounded-md resize-none focus:outline-none focus:border-[#E5A93C]"
              />

              <div className="grid grid-cols-3 gap-1.5">
                <button
                  type="button"
                  disabled={embedLoading}
                  onClick={() => runNvidiaEmbed('embed')}
                  className="h-9 px-2 flex items-center justify-center gap-1 text-[11px] font-semibold text-[#0B0D10] bg-[#E5A93C] hover:bg-[#F0B94D] disabled:opacity-45 rounded-md transition-colors whitespace-nowrap"
                >
                  <Cpu className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>{embedLoading ? 'İşleniyor' : 'Vektör Üret'}</span>
                </button>

                <button
                  type="button"
                  disabled={embedLoading}
                  onClick={() => runNvidiaEmbed('search-pty')}
                  className="h-9 px-2 flex items-center justify-center gap-1 text-[11px] font-medium text-neutral-200 bg-[#181C24] hover:bg-[#222834] border border-white/[0.1] disabled:opacity-45 rounded-md transition-colors whitespace-nowrap"
                >
                  <Search className="w-3 h-3 shrink-0" aria-hidden="true" />
                  <span>PTY&apos;de Ara</span>
                </button>

                <button
                  type="button"
                  disabled={embedLoading || indexStats.chunkCount === 0}
                  onClick={() => runNvidiaEmbed('search-index')}
                  title={
                    indexStats.chunkCount === 0
                      ? 'Önce Dosya & Ingest sekmesinden dizin indeksleyin'
                      : `${indexStats.chunkCount} indekslenmiş parçada hibrit ara`
                  }
                  className="h-9 px-2 flex items-center justify-center gap-1 text-[11px] font-medium text-neutral-200 bg-[#181C24] hover:bg-[#222834] border border-white/[0.1] disabled:opacity-40 rounded-md transition-colors whitespace-nowrap"
                >
                  <Database className="w-3 h-3 shrink-0" aria-hidden="true" />
                  <span>İndekste Ara</span>
                </button>
              </div>
            </div>

            {embedError && (
              <div
                role="alert"
                className="p-3 text-xs text-red-200 bg-red-950/35 border border-red-500/30 rounded-md leading-relaxed"
              >
                {embedError}
              </div>
            )}

            {embedResult && (
              <div className="p-3 bg-[#0B0D10] border border-white/[0.08] rounded-md space-y-3">
                <div className="flex items-center justify-between text-xs border-b border-white/[0.06] pb-2">
                  <span className="font-mono text-[#E5A93C] truncate">
                    {embedResult.model}
                  </span>
                  <span className="font-mono tabular-nums text-neutral-400">
                    {embedResult.latencyMs} ms
                  </span>
                </div>

                <dl className="grid grid-cols-3 gap-2 text-xs">
                  <div>
                    <dt className="text-[11px] text-neutral-500">Boyut</dt>
                    <dd className="font-mono tabular-nums text-neutral-200 mt-0.5">
                      {embedResult.dimensions}d
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[11px] text-neutral-500">L2 Norm</dt>
                    <dd className="font-mono tabular-nums text-neutral-200 mt-0.5">
                      {embedResult.norm ?? '-'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[11px] text-neutral-500">Token</dt>
                    <dd className="font-mono tabular-nums text-neutral-200 mt-0.5">
                      {embedResult.totalTokens ?? '-'}
                    </dd>
                  </div>
                </dl>

                {embedResult.base64Preview && (
                  <div>
                    <div className="text-[11px] text-neutral-500 mb-1">
                      Base64 Vektör Önizleme
                    </div>
                    <div className="p-2 bg-[#111419] border border-white/[0.06] rounded text-[11px] font-mono text-neutral-300 break-all">
                      {embedResult.base64Preview}
                    </div>
                  </div>
                )}

                {embedResult.preview && embedResult.preview.length > 0 && (
                  <div>
                    <div className="text-[11px] text-neutral-500 mb-1">
                      Float Vektör (ilk {embedResult.preview.length} bileşen)
                    </div>
                    <div className="p-2 bg-[#111419] border border-white/[0.06] rounded text-[11px] font-mono tabular-nums text-neutral-300 break-all">
                      [{embedResult.preview.map((n) => n.toFixed(4)).join(', ')}...]
                    </div>
                  </div>
                )}

                {embedResult.matches && embedResult.matches.length > 0 && (
                  <div className="space-y-1.5 pt-1 border-t border-white/[0.06]">
                    <div className="text-[11px] text-neutral-400 font-medium">
                      En Yakın Eşleşmeler (Hibrit · Top {embedResult.matches.length})
                    </div>
                    {embedResult.matches.map((m, idx) => (
                      <div
                        key={`${m.path ?? 'pty'}-${m.index}-${idx}`}
                        className="p-2 bg-[#111419] border border-white/[0.06] rounded space-y-1"
                      >
                        <div className="flex items-center justify-between gap-2 text-[11px] font-mono tabular-nums">
                          <span className="text-neutral-400 truncate">
                            {m.path
                              ? `${m.path} (#${m.index + 1})`
                              : `Blok #${m.index + 1}`}
                          </span>
                          <span className="text-emerald-400 shrink-0">
                            {(m.score * 100).toFixed(1)}%
                          </span>
                        </div>
                        {m.route && (
                          <div className="text-[10px] font-mono text-[#E5A93C]">
                            rota: {m.route}
                          </div>
                        )}
                        <pre className="text-[11px] font-mono text-neutral-200 whitespace-pre-wrap break-all">
                          {m.text}
                        </pre>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </>
        )}

        {subTab === 'router' && (
          <SemanticRouterTab
            isConnected={isConnected}
            onGetTerminalTail={onGetTerminalTail}
            onInjectCommand={onInjectCommand}
            onProbeNvidiaKey={onProbeNvidiaKey}
            embedModel={embedModel}
            endpointUrl={endpointUrl}
            truncateMode={truncateMode}
            topK={topK}
            minScore={minScore}
            hybridWeight={hybridWeight}
            routes={routes}
            syncStatus={syncStatus}
            indexStats={indexStats}
            onRoutesUpdated={(nextRoutes, nextSync, nextStats) => {
              setRoutes(nextRoutes);
              if (nextSync) setSyncStatus(nextSync);
              if (nextStats && onIndexStatsUpdated) onIndexStatsUpdated(nextStats);
            }}
          />
        )}

        {subTab === 'explorer' && (
          <div className="space-y-4">
            <div className="p-3 bg-[#0B0D10] border border-white/[0.08] rounded-md space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[#F3F4F6]">
                  Host Dosya Gezgini
                </span>
                <span className="text-[11px] font-mono text-neutral-500 truncate max-w-[160px]">
                  {fsPath}
                </span>
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={!isConnected || fsLoading}
                  onClick={() => navigateExplorer(getParentDir(explorerInput))}
                  title="Üst dizine çık"
                  className="h-8 px-2 flex items-center justify-center text-neutral-300 hover:text-white bg-[#171B22] hover:bg-[#1E242E] border border-white/[0.08] disabled:opacity-45 rounded transition-colors shrink-0"
                >
                  <ArrowUp className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
                <input
                  type="text"
                  aria-label="Gezgin dizin yolu"
                  value={explorerInput}
                  onChange={(e) => setExplorerInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      navigateExplorer(explorerInput);
                    }
                  }}
                  placeholder="/root"
                  className="flex-1 h-8 px-2.5 text-xs font-mono bg-[#111419] text-[#E6E9EF] border border-white/[0.1] rounded focus:outline-none focus:border-[#E5A93C] min-w-0"
                />
                <button
                  type="button"
                  disabled={!isConnected || fsLoading}
                  onClick={() => navigateExplorer(explorerInput)}
                  className="h-8 px-2.5 flex items-center gap-1 text-[11px] font-medium text-[#0B0D10] bg-[#E5A93C] hover:bg-[#F0B94D] disabled:opacity-45 rounded transition-colors shrink-0"
                >
                  <RefreshCw
                    className={`w-3 h-3 ${fsLoading ? 'animate-spin' : ''}`}
                    aria-hidden="true"
                  />
                  <span>Listele</span>
                </button>
              </div>

              <div className="flex flex-wrap gap-1">
                {['/', '/etc', '/root', '/tmp', '/opt'].map((dir) => (
                  <button
                    key={dir}
                    type="button"
                    disabled={!isConnected || fsLoading}
                    onClick={() => navigateExplorer(dir)}
                    className="px-2 py-0.5 text-[11px] font-mono text-neutral-300 hover:text-white bg-[#171B22] hover:bg-[#1E242E] border border-white/[0.06] disabled:opacity-45 rounded transition-colors"
                  >
                    {dir}
                  </button>
                ))}
              </div>

              {fsError && (
                <div
                  role="alert"
                  className="p-2 text-[11px] text-red-200 bg-red-950/35 border border-red-500/30 rounded"
                >
                  {fsError}
                </div>
              )}

              <div className="max-h-44 overflow-y-auto divide-y divide-white/[0.05] border border-white/[0.06] rounded bg-[#111419]">
                {fsEntries.length === 0 ? (
                  <div className="p-3 text-[11px] text-neutral-500 text-center">
                    {isConnected
                      ? 'Dizin içeriğini görmek için Listele veya üstten bir yol seçin.'
                      : 'Dosya gezgini için önce canlı bir PTY hostuna bağlanın.'}
                  </div>
                ) : (
                  fsEntries.map((entry) => (
                    <div
                      key={entry.path}
                      className="flex items-center justify-between gap-2 px-2.5 py-1.5 hover:bg-white/[0.03]"
                    >
                      <button
                        type="button"
                        onClick={() => {
                          if (entry.kind === 'dir' || entry.kind === 'link') {
                            navigateExplorer(entry.path);
                          } else {
                            setIngestPath(entry.path);
                          }
                        }}
                        className="flex items-center gap-2 min-w-0 flex-1 text-left"
                      >
                        {entry.kind === 'dir' || entry.kind === 'link' ? (
                          <Folder
                            className="w-3.5 h-3.5 text-[#E5A93C] shrink-0"
                            aria-hidden="true"
                          />
                        ) : (
                          <FileText
                            className="w-3.5 h-3.5 text-neutral-400 shrink-0"
                            aria-hidden="true"
                          />
                        )}
                        <span className="text-xs font-mono text-neutral-200 truncate">
                          {entry.name}
                        </span>
                      </button>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <span className="text-[10px] font-mono tabular-nums text-neutral-500">
                          {entry.kind === 'dir' ? 'dir' : formatBytes(entry.size)}
                        </span>
                        <button
                          type="button"
                          onClick={() => setIngestPath(entry.path)}
                          className="px-1.5 py-0.5 text-[10px] font-medium text-[#E5A93C] hover:text-white bg-[#171B22] border border-white/[0.08] rounded"
                        >
                          Seç
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>

            <div className="p-3 bg-[#0B0D10] border border-white/[0.08] rounded-md space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[#F3F4F6]">
                  Özyinelemeli Dizin Ingest
                </span>
                <span className="text-[10px] font-mono text-neutral-500 truncate max-w-[140px]">
                  {embedModel}
                </span>
              </div>

              <div>
                <label
                  htmlFor="ingest-route-namespace"
                  className="block text-[11px] text-neutral-400 mb-1"
                >
                  Hedef Rota / Namespace
                </label>
                <select
                  id="ingest-route-namespace"
                  value={ingestRoute}
                  onChange={(e) => setIngestRoute(e.target.value)}
                  className="w-full h-8 px-2 text-xs font-mono bg-[#111419] text-[#E5A93C] border border-white/[0.1] rounded focus:outline-none focus:border-[#E5A93C]"
                >
                  {availableRouteOptions.map((ns) => (
                    <option key={ns} value={ns}>
                      {ns}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="ingest-root-path"
                  className="block text-[11px] text-neutral-400 mb-1"
                >
                  Hedef Dizin / Dosya Yolu (Recursive Path)
                </label>
                <div className="flex gap-1.5">
                  <input
                    id="ingest-root-path"
                    type="text"
                    value={ingestPath}
                    onChange={(e) => setIngestPath(e.target.value)}
                    placeholder="/root"
                    className="flex-1 h-8 px-2.5 text-xs font-mono bg-[#111419] text-[#E6E9EF] border border-white/[0.1] rounded focus:outline-none focus:border-[#E5A93C] min-w-0"
                  />
                  <button
                    type="button"
                    onClick={() => setIngestPath(explorerInput)}
                    className="h-8 px-2 text-[11px] text-neutral-300 hover:text-white bg-[#171B22] border border-white/[0.08] rounded whitespace-nowrap shrink-0"
                  >
                    Gezginden Al
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label
                    htmlFor="ingest-depth"
                    className="block text-[10px] text-neutral-400 mb-1"
                  >
                    Derinlik (1-32)
                  </label>
                  <input
                    id="ingest-depth"
                    type="number"
                    min={1}
                    max={32}
                    value={maxDepth}
                    onChange={(e) => setMaxDepth(Number(e.target.value) || 4)}
                    className="w-full h-8 px-2 text-xs font-mono tabular-nums bg-[#111419] text-neutral-200 border border-white/[0.1] rounded focus:outline-none focus:border-[#E5A93C]"
                  />
                </div>
                <div>
                  <label
                    htmlFor="ingest-max-files"
                    className="block text-[10px] text-neutral-400 mb-1"
                  >
                    Maks Dosya
                  </label>
                  <input
                    id="ingest-max-files"
                    type="number"
                    min={1}
                    max={1000}
                    value={maxFiles}
                    onChange={(e) => setMaxFiles(Number(e.target.value) || 50)}
                    className="w-full h-8 px-2 text-xs font-mono tabular-nums bg-[#111419] text-neutral-200 border border-white/[0.1] rounded focus:outline-none focus:border-[#E5A93C]"
                  />
                </div>
                <div>
                  <label
                    htmlFor="ingest-max-kb"
                    className="block text-[10px] text-neutral-400 mb-1"
                  >
                    Maks KB/Dosya
                  </label>
                  <input
                    id="ingest-max-kb"
                    type="number"
                    min={1}
                    max={2048}
                    value={maxFileKb}
                    onChange={(e) => setMaxFileKb(Number(e.target.value) || 64)}
                    className="w-full h-8 px-2 text-xs font-mono tabular-nums bg-[#111419] text-neutral-200 border border-white/[0.1] rounded focus:outline-none focus:border-[#E5A93C]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label
                    htmlFor="ingest-chunk-size"
                    className="block text-[10px] text-neutral-400 mb-1"
                  >
                    Parça (Char)
                  </label>
                  <input
                    id="ingest-chunk-size"
                    type="number"
                    min={120}
                    max={4000}
                    step={100}
                    value={chunkSize}
                    onChange={(e) => setChunkSize(Number(e.target.value) || 800)}
                    className="w-full h-8 px-2 text-xs font-mono tabular-nums bg-[#111419] text-neutral-200 border border-white/[0.1] rounded focus:outline-none focus:border-[#E5A93C]"
                  />
                </div>
                <div>
                  <label
                    htmlFor="ingest-overlap"
                    className="block text-[10px] text-neutral-400 mb-1"
                  >
                    Örtüşme
                  </label>
                  <input
                    id="ingest-overlap"
                    type="number"
                    min={0}
                    max={1000}
                    step={20}
                    value={chunkOverlap}
                    onChange={(e) => setChunkOverlap(Number(e.target.value) || 0)}
                    className="w-full h-8 px-2 text-xs font-mono tabular-nums bg-[#111419] text-neutral-200 border border-white/[0.1] rounded focus:outline-none focus:border-[#E5A93C]"
                  />
                </div>
                <div>
                  <label
                    htmlFor="ingest-mode"
                    className="block text-[10px] text-neutral-400 mb-1"
                  >
                    İndeks Modu
                  </label>
                  <select
                    id="ingest-mode"
                    value={ingestMode}
                    onChange={(e) =>
                      setIngestMode(
                        e.target.value === 'append' ? 'append' : 'replace'
                      )
                    }
                    className="w-full h-8 px-1.5 text-[11px] bg-[#111419] text-neutral-200 border border-white/[0.1] rounded focus:outline-none focus:border-[#E5A93C]"
                  >
                    <option value="replace">Sıfırla</option>
                    <option value="append">Ekle</option>
                  </select>
                </div>
              </div>

              <div>
                <label
                  htmlFor="ingest-extensions"
                  className="block text-[10px] text-neutral-400 mb-1"
                >
                  Uzantı Filtreleri (boş bırakılırsa tüm metin dosyaları)
                </label>
                <input
                  id="ingest-extensions"
                  type="text"
                  value={extensions}
                  onChange={(e) => setExtensions(e.target.value)}
                  placeholder="*.py,*.ts,*.sh,*.json,*.md"
                  className="w-full h-8 px-2.5 text-xs font-mono bg-[#111419] text-neutral-200 border border-white/[0.1] rounded focus:outline-none focus:border-[#E5A93C]"
                />
              </div>

              <div>
                <label
                  htmlFor="ingest-excludes"
                  className="block text-[10px] text-neutral-400 mb-1"
                >
                  Hariç Tutulan Dizinler (Exclude)
                </label>
                <input
                  id="ingest-excludes"
                  type="text"
                  value={excludeDirs}
                  onChange={(e) => setExcludeDirs(e.target.value)}
                  placeholder="node_modules,.git,__pycache__,proc,sys,dev"
                  className="w-full h-8 px-2.5 text-xs font-mono bg-[#111419] text-neutral-200 border border-white/[0.1] rounded focus:outline-none focus:border-[#E5A93C]"
                />
              </div>

              <button
                type="button"
                disabled={isIngesting}
                onClick={handleStartRecursiveIngest}
                className="w-full h-9 px-3 flex items-center justify-center gap-1.5 text-xs font-semibold text-[#0B0D10] bg-[#E5A93C] hover:bg-[#F0B94D] disabled:opacity-45 rounded-md transition-colors"
              >
                <FolderSearch className="w-3.5 h-3.5" aria-hidden="true" />
                <span>
                  {isIngesting
                    ? 'Özyinelemeli Ingest Sürüyor...'
                    : 'Özyinelemeli Ingest Başlat'}
                </span>
              </button>

              {ingestMessage && (
                <div
                  className={`p-2.5 text-[11px] rounded border leading-snug ${
                    ingestStage === 'error'
                      ? 'bg-red-950/35 border-red-500/30 text-red-200'
                      : ingestStage === 'done'
                        ? 'bg-emerald-950/30 border-emerald-500/30 text-emerald-200'
                        : 'bg-[#171B22] border-white/[0.08] text-neutral-300'
                  }`}
                >
                  {ingestMessage}
                </div>
              )}

              <div className="pt-2 border-t border-white/[0.06] flex items-center justify-between gap-2">
                <div className="text-[11px] text-neutral-400 min-w-0">
                  {indexStats.chunkCount > 0 ? (
                    <span className="truncate block font-mono">
                      {indexStats.fileCount} dosya · {indexStats.chunkCount} vektör (
                      {indexStats.dimensions}d)
                    </span>
                  ) : (
                    <span>Vektör indeksi boş</span>
                  )}
                </div>
                {indexStats.chunkCount > 0 && (
                  <button
                    type="button"
                    onClick={onClearIndex}
                    className="h-7 px-2 flex items-center gap-1 text-[11px] text-neutral-300 hover:text-red-300 bg-[#171B22] border border-white/[0.08] rounded shrink-0"
                  >
                    <Trash2 className="w-3 h-3" aria-hidden="true" />
                    <span>Temizle</span>
                  </button>
                )}
              </div>
            </div>

            <div className="p-3 bg-[#0B0D10] border border-white/[0.08] rounded-md space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[#F3F4F6]">
                  Doğrudan Metin / Not Ekle (HTTP RAG)
                </span>
                <span className="text-[10px] font-mono text-[#E5A93C]">
                  {ingestRoute}
                </span>
              </div>
              <input
                type="text"
                aria-label="Not sanal dosya yolu"
                value={notePath}
                onChange={(e) => setNotePath(e.target.value)}
                placeholder="/notes/a8-runbook.md"
                className="w-full h-8 px-2.5 text-xs font-mono bg-[#111419] text-neutral-200 border border-white/[0.1] rounded focus:outline-none focus:border-[#E5A93C]"
              />
              <textarea
                rows={3}
                aria-label="Doğrudan indekslenecek içerik"
                value={noteContent}
                onChange={(e) => setNoteContent(e.target.value)}
                placeholder="SSH bağlantısı olmadan doğrudan RAG DB'ye eklenecek not, log veya doküman..."
                className="w-full px-2.5 py-2 text-xs bg-[#111419] text-neutral-200 placeholder:text-neutral-600 border border-white/[0.1] rounded resize-none focus:outline-none focus:border-[#E5A93C]"
              />
              <button
                type="button"
                disabled={noteIngesting}
                onClick={handleDirectNoteIngest}
                className="w-full h-8 px-3 flex items-center justify-center gap-1.5 text-[11px] font-medium text-neutral-200 bg-[#171B22] hover:bg-[#222834] border border-white/[0.1] disabled:opacity-45 rounded-md transition-colors"
              >
                <Upload className="w-3.5 h-3.5" aria-hidden="true" />
                <span>
                  {noteIngesting ? 'Vektörleştiriliyor...' : 'RAG DB’ye Ekle'}
                </span>
              </button>
              {noteFeedback && (
                <p className="text-[11px] text-neutral-300 leading-snug">
                  {noteFeedback}
                </p>
              )}
            </div>
          </div>
        )}

        {subTab === 'options' && (
          <div className="space-y-4">
            <div className="space-y-1.5">
              <label
                htmlFor="opt-endpoint-url"
                className="block text-xs font-medium text-neutral-300"
              >
                Embedding Endpoint URL (NIM / FastAPI / OpenAI Uyumlu)
              </label>
              <input
                id="opt-endpoint-url"
                type="url"
                value={endpointUrl}
                onChange={(e) => setEndpointUrl(e.target.value)}
                placeholder="https://integrate.api.nvidia.com/v1/embeddings"
                className="w-full h-8 px-2.5 text-xs font-mono bg-[#0B0D10] text-neutral-200 border border-white/[0.1] rounded-md focus:outline-none focus:border-[#E5A93C]"
              />
              <p className="text-[11px] text-neutral-500">
                Boş bırakılırsa NVIDIA NIM kullanılır; ZVM/A8 üzerinde çalışan özel FastAPI{' '}
                <code className="font-mono text-neutral-300">/v1/embeddings</code> sunucusu bağlayabilirsiniz.
              </p>
            </div>

            <div className="space-y-2">
              <div className="text-xs font-medium text-neutral-300">
                NVIDIA Embedding Modeli
              </div>
              <div className="space-y-1.5">
                {NVIDIA_EMBED_MODELS.map((m) => {
                  const selected = m.id === embedModel;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setEmbedModel(m.id)}
                      className={`w-full text-left p-2.5 rounded-md border transition-colors ${
                        selected
                          ? 'bg-[#171B22] border-[#E5A93C]/50'
                          : 'bg-[#0B0D10] border-white/[0.08] hover:border-white/[0.16]'
                      }`}
                    >
                      <div className="flex items-center gap-2">
                        <Cpu
                          className={`w-3.5 h-3.5 shrink-0 ${
                            selected ? 'text-[#E5A93C]' : 'text-neutral-500'
                          }`}
                          aria-hidden="true"
                        />
                        <span className="text-xs font-mono text-[#F3F4F6] truncate">
                          {m.label}
                        </span>
                      </div>
                      <p className="text-[11px] text-neutral-500 mt-1">
                        {m.summary}
                      </p>
                    </button>
                  );
                })}
              </div>
              <div>
                <label
                  htmlFor="opt-custom-model"
                  className="block text-[11px] text-neutral-400 mb-1"
                >
                  Özel Model Kimliği (Kısıtlamasız NIM / OpenAI uyumlu ID)
                </label>
                <input
                  id="opt-custom-model"
                  type="text"
                  value={embedModel}
                  onChange={(e) => setEmbedModel(e.target.value)}
                  placeholder="nvidia/nemotron-3.5-embed-1b"
                  className="w-full h-8 px-2.5 text-xs font-mono bg-[#0B0D10] text-neutral-200 border border-white/[0.1] rounded-md focus:outline-none focus:border-[#E5A93C]"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="text-xs font-medium text-neutral-300">
                Girdi Tipi (input_type)
              </div>
              <div className="grid grid-cols-2 gap-1 p-1 bg-[#0B0D10] rounded-md border border-white/[0.06]">
                <button
                  type="button"
                  onClick={() => setEmbedInputType('query')}
                  className={`h-7 text-[11px] font-mono rounded transition-colors ${
                    embedInputType === 'query'
                      ? 'bg-[#1D222C] text-[#F3F4F6]'
                      : 'text-neutral-400 hover:text-neutral-200'
                  }`}
                >
                  query (Sorgu)
                </button>
                <button
                  type="button"
                  onClick={() => setEmbedInputType('passage')}
                  className={`h-7 text-[11px] font-mono rounded transition-colors ${
                    embedInputType === 'passage'
                      ? 'bg-[#1D222C] text-[#F3F4F6]'
                      : 'text-neutral-400 hover:text-neutral-200'
                  }`}
                >
                  passage (Belge)
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <label
                  htmlFor="opt-encoding-format"
                  className="block text-xs font-medium text-neutral-300"
                >
                  encoding_format
                </label>
                <select
                  id="opt-encoding-format"
                  value={encodingFormat}
                  onChange={(e) =>
                    setEncodingFormat(
                      e.target.value === 'base64' ? 'base64' : 'float'
                    )
                  }
                  className="w-full h-9 px-2.5 text-xs font-mono bg-[#0B0D10] text-neutral-200 border border-white/[0.1] rounded-md focus:outline-none focus:border-[#E5A93C]"
                >
                  <option value="float">float</option>
                  <option value="base64">base64</option>
                </select>
              </div>

              <div className="space-y-1">
                <label
                  htmlFor="opt-truncate"
                  className="block text-xs font-medium text-neutral-300"
                >
                  truncate
                </label>
                <select
                  id="opt-truncate"
                  value={truncateMode}
                  onChange={(e) => {
                    const v = e.target.value;
                    setTruncateMode(
                      v === 'START' || v === 'NONE' ? v : 'END'
                    );
                  }}
                  className="w-full h-9 px-2.5 text-xs font-mono bg-[#0B0D10] text-neutral-200 border border-white/[0.1] rounded-md focus:outline-none focus:border-[#E5A93C]"
                >
                  <option value="END">END</option>
                  <option value="START">START</option>
                  <option value="NONE">NONE</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <label
                  htmlFor="opt-batch-size"
                  className="block text-[11px] font-medium text-neutral-300"
                >
                  Batch (1-64)
                </label>
                <input
                  id="opt-batch-size"
                  type="number"
                  min={1}
                  max={64}
                  value={batchSize}
                  onChange={(e) => setBatchSize(Number(e.target.value) || 16)}
                  className="w-full h-9 px-2.5 text-xs font-mono tabular-nums bg-[#0B0D10] text-neutral-200 border border-white/[0.1] rounded-md focus:outline-none focus:border-[#E5A93C]"
                />
              </div>

              <div className="space-y-1">
                <label
                  htmlFor="opt-top-k"
                  className="block text-[11px] font-medium text-neutral-300"
                >
                  Top-K
                </label>
                <input
                  id="opt-top-k"
                  type="number"
                  min={1}
                  max={100}
                  value={topK}
                  onChange={(e) => setTopK(Number(e.target.value) || 5)}
                  className="w-full h-9 px-2.5 text-xs font-mono tabular-nums bg-[#0B0D10] text-neutral-200 border border-white/[0.1] rounded-md focus:outline-none focus:border-[#E5A93C]"
                />
              </div>

              <div className="space-y-1">
                <label
                  htmlFor="opt-min-score"
                  className="block text-[11px] font-medium text-neutral-300"
                >
                  Min Skor
                </label>
                <input
                  id="opt-min-score"
                  type="number"
                  min={0}
                  max={1}
                  step={0.05}
                  value={minScore}
                  onChange={(e) => setMinScore(Number(e.target.value) || 0)}
                  className="w-full h-9 px-2.5 text-xs font-mono tabular-nums bg-[#0B0D10] text-neutral-200 border border-white/[0.1] rounded-md focus:outline-none focus:border-[#E5A93C]"
                />
              </div>

              <div className="space-y-1">
                <label
                  htmlFor="opt-hybrid-weight"
                  className="block text-[11px] font-medium text-neutral-300"
                >
                  Vektör / BM25 Ağırlığı
                </label>
                <input
                  id="opt-hybrid-weight"
                  type="number"
                  min={0}
                  max={1}
                  step={0.05}
                  value={hybridWeight}
                  onChange={(e) => {
                    const num = Number(e.target.value);
                    setHybridWeight(
                      Number.isFinite(num) ? Math.max(0, Math.min(1, num)) : 0.72
                    );
                  }}
                  className="w-full h-9 px-2.5 text-xs font-mono tabular-nums bg-[#0B0D10] text-neutral-200 border border-white/[0.1] rounded-md focus:outline-none focus:border-[#E5A93C]"
                />
              </div>
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}

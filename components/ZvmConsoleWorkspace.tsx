'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Cpu, Server, Terminal } from 'lucide-react';
import { BUILTIN_HOSTS } from '@/lib/presets';
import type {
  ConnectionState,
  FsEntry,
  HostProfile,
  IngestOptions,
  PtyProtocol,
  RelayServerEvent,
  VectorIndexStats,
} from '@/lib/types';
import TopHeader from './TopHeader';
import HostSidebar from './HostSidebar';
import TerminalPane, { type TerminalPaneHandle } from './TerminalPane';
import AiCopilotPanel from './AiCopilotPanel';
import AuthModal from './AuthModal';

const STORAGE_KEY_HOSTS = 'zvm_konsol_hosts_v2';
const STORAGE_KEY_ACTIVE = 'zvm_konsol_active_host_v1';
const STORAGE_KEY_AUTOCONNECT = 'zvm_konsol_autoconnect_v1';

type MobileTab = 'terminal' | 'copilot' | 'hosts';

export default function ZvmConsoleWorkspace() {
  const [hosts, setHosts] = useState<HostProfile[]>(BUILTIN_HOSTS);
  const [activeHostId, setActiveHostId] = useState<string>(BUILTIN_HOSTS[0].id);
  const [urlInput, setUrlInput] = useState<string>(BUILTIN_HOSTS[0].url);
  const [secretsByHost, setSecretsByHost] = useState<Record<string, string>>({});
  const [autoReconnect, setAutoReconnect] = useState<boolean>(true);

  const [connectionState, setConnectionState] =
    useState<ConnectionState>('disconnected');
  const [statusMessage, setStatusMessage] = useState<string>('');
  const [terminalTitle, setTerminalTitle] = useState<string>('');
  const [dimensions, setDimensions] = useState<{ cols: number; rows: number }>({
    cols: 100,
    rows: 30,
  });

  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authModalMode, setAuthModalMode] = useState<'edit' | 'create'>('edit');

  const [nvidiaKeyReady, setNvidiaKeyReady] = useState(false);
  const [nvidiaKeySource, setNvidiaKeySource] = useState<
    'env' | 'ramdisk' | 'none'
  >('none');
  const [nvidiaKeyProbing, setNvidiaKeyProbing] = useState(false);
  const [nvidiaKeyMessage, setNvidiaKeyMessage] = useState('');

  const [fsPath, setFsPath] = useState('/');
  const [fsEntries, setFsEntries] = useState<FsEntry[]>([]);
  const [fsLoading, setFsLoading] = useState(false);
  const [fsError, setFsError] = useState('');

  const [ingestStage, setIngestStage] = useState<
    'idle' | 'reading' | 'embedding' | 'done' | 'error'
  >('idle');
  const [ingestMessage, setIngestMessage] = useState('');
  const [indexStats, setIndexStats] = useState<VectorIndexStats>({
    rootPaths: [],
    fileCount: 0,
    chunkCount: 0,
    model: null,
    dimensions: 0,
    updatedAt: null,
  });

  const [mobileTab, setMobileTab] = useState<MobileTab>('terminal');

  const terminalRef = useRef<TerminalPaneHandle | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const dimensionsRef = useRef(dimensions);
  const manualDisconnectRef = useRef(false);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reconnectAttemptsRef = useRef(0);
  const autoReconnectRef = useRef(autoReconnect);
  const connectToHostRef = useRef<
    ((targetHost: HostProfile, targetUrl: string, overrideSecret?: string) => void) | null
  >(null);

  const activeHost =
    hosts.find((h) => h.id === activeHostId) ?? hosts[0];

  const persistAllHosts = useCallback((nextHosts: HostProfile[]) => {
    try {
      localStorage.setItem(STORAGE_KEY_HOSTS, JSON.stringify(nextHosts));
    } catch {
      // ignore storage errors
    }
  }, []);

  const clearReconnectTimer = useCallback(() => {
    if (reconnectTimerRef.current) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
  }, []);

  const closeBridgeSocket = useCallback(() => {
    clearReconnectTimer();
    const current = wsRef.current;
    wsRef.current = null;
    if (current) {
      try {
        current.send(JSON.stringify({ kind: 'disconnect' }));
      } catch {
        // ignore send errors
      }
      try {
        current.close();
      } catch {
        // ignore close errors
      }
    }
  }, [clearReconnectTimer]);

  const connectToHost = useCallback(
    (targetHost: HostProfile, targetUrl: string, overrideSecret?: string) => {
      closeBridgeSocket();
      manualDisconnectRef.current = false;
      setConnectionState('connecting');
      setStatusMessage(`${targetHost.name} bağlantısı kuruluyor...`);
      setTerminalTitle('');

      const protocolPrefix =
        window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const bridgeUrl = `${protocolPrefix}//${window.location.host}/api/pty-ws`;

      const ws = new WebSocket(bridgeUrl);
      wsRef.current = ws;

      const secret = overrideSecret ?? secretsByHost[targetHost.id] ?? '';

      const scheduleReconnect = () => {
        if (
          wsRef.current !== ws ||
          manualDisconnectRef.current ||
          !autoReconnectRef.current ||
          reconnectTimerRef.current !== null ||
          reconnectAttemptsRef.current >= 5
        ) {
          return;
        }
        reconnectAttemptsRef.current += 1;
        const attempt = reconnectAttemptsRef.current;
        const delayMs = Math.min(10000, 1500 * Math.pow(2, attempt - 1));
        setStatusMessage(
          `Bağlantı düştü; ${Math.round(delayMs / 1000)} sn içinde yeniden bağlanılıyor (${attempt}/5)...`
        );
        clearReconnectTimer();
        reconnectTimerRef.current = setTimeout(() => {
          reconnectTimerRef.current = null;
          if (wsRef.current !== ws || manualDisconnectRef.current) return;
          connectToHostRef.current?.(targetHost, targetUrl, secret);
        }, delayMs);
      };

      ws.addEventListener('open', () => {
        if (wsRef.current !== ws) return;
        const fitted = terminalRef.current?.fit();
        const cols = fitted?.cols ?? dimensionsRef.current.cols;
        const rows = fitted?.rows ?? dimensionsRef.current.rows;

        ws.send(
          JSON.stringify({
            kind: 'connect',
            url: targetUrl,
            protocol: targetHost.protocol,
            authMode: targetHost.authMode,
            username: targetHost.username,
            secret,
            skipNgrokWarning: targetHost.skipNgrokWarning,
            cols,
            rows,
          })
        );
      });

      ws.addEventListener('message', (event) => {
        if (wsRef.current !== ws) return;
        let payload: RelayServerEvent;
        try {
          payload = JSON.parse(String(event.data)) as RelayServerEvent;
        } catch {
          return;
        }

        if (payload.kind === 'output') {
          terminalRef.current?.write(payload.data);
          return;
        }

        if (payload.kind === 'meta') {
          if (payload.title) setTerminalTitle(payload.title);
          return;
        }

        if (payload.kind === 'error') {
          terminalRef.current?.write(
            `\r\n\x1b[31m[HATA]\x1b[0m ${payload.message}\r\n`
          );
          setStatusMessage(payload.message);
          return;
        }

        if (payload.kind === 'nvidia-key-status') {
          setNvidiaKeyProbing(false);
          setNvidiaKeyReady(payload.ready);
          setNvidiaKeySource(payload.source);
          setNvidiaKeyMessage(payload.message ?? '');
          return;
        }

        if (payload.kind === 'fs-list') {
          setFsLoading(false);
          setFsPath(payload.path);
          setFsEntries(payload.entries);
          setFsError(payload.error ?? '');
          return;
        }

        if (payload.kind === 'ingest-progress') {
          setIngestStage(payload.stage);
          setIngestMessage(payload.message);
          if (payload.stats) {
            setIndexStats(payload.stats);
          }
          return;
        }

        if (payload.kind === 'status') {
          setConnectionState(payload.state);
          setStatusMessage(payload.message);
          if (payload.title) setTerminalTitle(payload.title);

          if (payload.state === 'connected') {
            reconnectAttemptsRef.current = 0;
            terminalRef.current?.clear();
            terminalRef.current?.focus();
          } else if (payload.state === 'error') {
            terminalRef.current?.write(
              `\r\n\x1b[31m[BAĞLANTI HATASI]\x1b[0m ${payload.message}\r\n`
            );
            // Don't infinite-retry auth failures (401/403)
            if (!payload.message.includes('401') && !payload.message.includes('403')) {
              scheduleReconnect();
            }
          } else if (payload.state === 'disconnected') {
            terminalRef.current?.write(
              `\r\n\x1b[90m[${payload.message}]\x1b[0m\r\n`
            );
            scheduleReconnect();
          }
        }
      });

      ws.addEventListener('error', () => {
        if (wsRef.current !== ws) return;
        setConnectionState('error');
        setStatusMessage('Yerel WebSocket PTY köprüsüne ulaşılamadı.');
      });

      ws.addEventListener('close', () => {
        if (wsRef.current !== ws) return;
        setConnectionState((prev) =>
          prev === 'error' ? 'error' : 'disconnected'
        );
        scheduleReconnect();
      });
    },
    [clearReconnectTimer, closeBridgeSocket, secretsByHost]
  );

  useEffect(() => {
    connectToHostRef.current = connectToHost;
  }, [connectToHost]);

  useEffect(() => {
    autoReconnectRef.current = autoReconnect;
  }, [autoReconnect]);

  // Client-side 15s keepalive ping so Cloud Run / ngrok doesn't close idle WS
  useEffect(() => {
    if (connectionState !== 'connected') return undefined;
    const pingTimer = setInterval(() => {
      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ kind: 'ping' }));
      }
    }, 15000);
    return () => clearInterval(pingTimer);
  }, [connectionState]);

  // Hydrate saved hosts, active host, autoReconnect, and auto-connect on mount
  useEffect(() => {
    const timer = setTimeout(() => {
      let resolvedHosts = BUILTIN_HOSTS;
      try {
        const rawHosts = localStorage.getItem(STORAGE_KEY_HOSTS);
        if (rawHosts) {
          const parsed = JSON.parse(rawHosts) as HostProfile[];
          if (Array.isArray(parsed) && parsed.length > 0) {
            const byId = new Map(parsed.map((h) => [h.id, h]));
            const mergedBuiltins = BUILTIN_HOSTS.map((b) => byId.get(b.id) ?? b);
            const customOnly = parsed.filter(
              (h) => !h.isBuiltin && (h.protocol as string) !== 'demo-sandbox'
            );
            resolvedHosts = [...mergedBuiltins, ...customOnly];
            setHosts(resolvedHosts);
          }
        }
      } catch {
        // ignore invalid localStorage
      }

      let shouldAuto = true;
      try {
        const savedAuto = localStorage.getItem(STORAGE_KEY_AUTOCONNECT);
        if (savedAuto !== null) {
          shouldAuto = savedAuto === 'true';
          setAutoReconnect(shouldAuto);
          autoReconnectRef.current = shouldAuto;
        }
      } catch {
        // ignore
      }

      let targetHost = resolvedHosts[0];
      try {
        const savedActive = localStorage.getItem(STORAGE_KEY_ACTIVE);
        const found = resolvedHosts.find((h) => h.id === savedActive);
        if (found) targetHost = found;
      } catch {
        // ignore
      }

      setActiveHostId(targetHost.id);
      setUrlInput(targetHost.url);

      // Auto-connect immediately when host doesn't require an unentered secret
      if (shouldAuto && targetHost.authMode === 'none') {
        connectToHostRef.current?.(targetHost, targetHost.url, '');
      }
    }, 150);

    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/nvidia/status')
      .then((res) => res.json())
      .then((data: { ready?: boolean; source?: 'env' | 'ramdisk' | 'none' }) => {
        if (cancelled) return;
        setNvidiaKeyReady(Boolean(data.ready));
        setNvidiaKeySource(data.source ?? 'none');
      })
      .catch(() => {
        // ignore initial status fetch error
      });
    fetch('/api/nvidia/index')
      .then((res) => res.json())
      .then((data: { stats?: VectorIndexStats }) => {
        if (cancelled || !data.stats) return;
        setIndexStats(data.stats);
      })
      .catch(() => {
        // ignore index fetch error
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    return () => {
      manualDisconnectRef.current = true;
      closeBridgeSocket();
    };
  }, [closeBridgeSocket]);

  const handleDisconnect = () => {
    manualDisconnectRef.current = true;
    reconnectAttemptsRef.current = 0;
    closeBridgeSocket();
    setConnectionState('disconnected');
    setStatusMessage('Bağlantı kesildi.');
  };

  const handleSelectHost = (host: HostProfile) => {
    manualDisconnectRef.current = true;
    reconnectAttemptsRef.current = 0;
    closeBridgeSocket();
    setConnectionState('disconnected');
    setActiveHostId(host.id);
    setUrlInput(host.url);
    setMobileTab('terminal');
    try {
      localStorage.setItem(STORAGE_KEY_ACTIVE, host.id);
    } catch {
      // ignore
    }

    const hasSecret = Boolean(secretsByHost[host.id]);
    if (host.authMode === 'none' || hasSecret) {
      connectToHost(host, host.url, secretsByHost[host.id] ?? '');
    } else {
      setStatusMessage(`${host.name} için Jeton / Parola girin.`);
      setAuthModalMode('edit');
      setAuthModalOpen(true);
    }
  };

  const handleProtocolChange = (protocol: PtyProtocol) => {
    const updatedHosts = hosts.map((h) =>
      h.id === activeHost.id ? { ...h, protocol } : h
    );
    setHosts(updatedHosts);
    persistAllHosts(updatedHosts);
  };

  const handleTerminalInput = useCallback((data: string) => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ kind: 'input', data }));
    }
  }, []);

  const handleTerminalResize = useCallback((cols: number, rows: number) => {
    const next = { cols, rows };
    dimensionsRef.current = next;
    setDimensions(next);
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ kind: 'resize', cols, rows }));
    }
  }, []);

  const handleInjectCommand = useCallback(
    (command: string, execute = false) => {
      const payload = execute ? `${command}\r` : command;
      handleTerminalInput(payload);
      terminalRef.current?.focus();
      setMobileTab('terminal');
    },
    [handleTerminalInput]
  );

  const handleProbeNvidiaKey = useCallback(() => {
    if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
      setNvidiaKeyMessage(
        "Ramdisk'ten okumak için önce A8 Konsol veya ZVM PTY hostuna bağlanın."
      );
      return;
    }
    setNvidiaKeyProbing(true);
    setNvidiaKeyMessage("Bağlı hostun ramdisk'i taranıyor...");
    wsRef.current.send(JSON.stringify({ kind: 'probe-nvidia-key' }));
  }, []);

  const handleSetManualNvidiaKey = useCallback(async (key: string) => {
    try {
      const res = await fetch('/api/nvidia/status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ apiKey: key }),
      });
      const data = (await res.json()) as {
        ready?: boolean;
        source?: 'env' | 'ramdisk' | 'none';
        error?: string;
      };
      if (res.ok && data.ready) {
        setNvidiaKeyReady(true);
        setNvidiaKeySource(data.source ?? 'ramdisk');
        setNvidiaKeyMessage('NVIDIA API anahtarı manuel olarak kaydedildi.');
      } else {
        setNvidiaKeyMessage(data.error ?? 'API anahtarı kaydedilemedi.');
      }
    } catch {
      setNvidiaKeyMessage('Anahtar kaydedilirken hata oluştu.');
    }
  }, []);

  const handleListDir = useCallback((targetPath: string) => {
    if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
      setFsError('Dosya gezgini için önce canlı bir PTY hostuna bağlanın.');
      return;
    }
    setFsError('');
    setFsLoading(true);
    wsRef.current.send(JSON.stringify({ kind: 'list-dir', path: targetPath }));
  }, []);

  const handleIngestDir = useCallback((options: IngestOptions) => {
    if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
      setIngestStage('error');
      setIngestMessage(
        'Özyinelemeli dizin indeksleme için önce canlı bir PTY hostuna bağlanın.'
      );
      return;
    }
    setIngestStage('reading');
    setIngestMessage(`${options.rootPath} taranıyor...`);
    wsRef.current.send(JSON.stringify({ kind: 'ingest-dir', options }));
  }, []);

  const handleClearIndex = useCallback(async () => {
    try {
      const res = await fetch('/api/nvidia/index', { method: 'DELETE' });
      const data = (await res.json()) as { stats?: VectorIndexStats };
      if (data.stats) setIndexStats(data.stats);
      setIngestStage('idle');
      setIngestMessage('Vektör indeksi temizlendi.');
    } catch {
      setIngestStage('error');
      setIngestMessage('İndeks temizlenirken hata oluştu.');
    }
  }, []);

  const handleSaveHostModal = (
    savedHost: HostProfile,
    secret: string,
    shouldConnect: boolean
  ) => {
    let nextHosts: HostProfile[];
    if (authModalMode === 'create') {
      nextHosts = [...hosts, savedHost];
    } else {
      nextHosts = hosts.map((h) => (h.id === savedHost.id ? savedHost : h));
    }
    setHosts(nextHosts);
    persistAllHosts(nextHosts);
    setActiveHostId(savedHost.id);
    setUrlInput(savedHost.url);
    try {
      localStorage.setItem(STORAGE_KEY_ACTIVE, savedHost.id);
    } catch {
      // ignore
    }
    setSecretsByHost((prev) => ({ ...prev, [savedHost.id]: secret }));
    setAuthModalOpen(false);

    if (shouldConnect) {
      connectToHost(savedHost, savedHost.url, secret);
    }
  };

  const handleDeleteHost = (hostId: string) => {
    const nextHosts = hosts.filter((h) => h.id !== hostId);
    setHosts(nextHosts);
    persistAllHosts(nextHosts);
    if (activeHostId === hostId && nextHosts.length > 0) {
      setActiveHostId(nextHosts[0].id);
      setUrlInput(nextHosts[0].url);
    }
  };

  return (
    <div
      className="flex flex-col h-dvh w-full bg-[#0B0D10] overflow-hidden"
      data-connection-state={connectionState}
    >
      <TopHeader
        activeHost={activeHost}
        urlInput={urlInput}
        onUrlInputChange={setUrlInput}
        onProtocolChange={handleProtocolChange}
        connectionState={connectionState}
        onConnect={() => connectToHost(activeHost, urlInput)}
        onDisconnect={handleDisconnect}
        onOpenAuthModal={() => {
          setAuthModalMode('edit');
          setAuthModalOpen(true);
        }}
      />

      {/* Mobile Tab Switcher (hidden on desktop) */}
      <nav
        aria-label="Mobil görünüm sekmeleri"
        className="grid grid-cols-3 lg:hidden border-b border-white/[0.08] bg-[#111419] shrink-0"
      >
        <button
          type="button"
          onClick={() => setMobileTab('terminal')}
          className={`h-9 flex items-center justify-center gap-1.5 text-xs font-medium border-b-2 transition-colors ${
            mobileTab === 'terminal'
              ? 'border-[#E5A93C] text-white'
              : 'border-transparent text-neutral-400'
          }`}
        >
          <Terminal className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Terminal</span>
        </button>
        <button
          type="button"
          onClick={() => setMobileTab('copilot')}
          className={`h-9 flex items-center justify-center gap-1.5 text-xs font-medium border-b-2 transition-colors ${
            mobileTab === 'copilot'
              ? 'border-[#E5A93C] text-white'
              : 'border-transparent text-neutral-400'
          }`}
        >
          <Cpu className="w-3.5 h-3.5" aria-hidden="true" />
          <span>NVIDIA</span>
        </button>
        <button
          type="button"
          onClick={() => setMobileTab('hosts')}
          className={`h-9 flex items-center justify-center gap-1.5 text-xs font-medium border-b-2 transition-colors ${
            mobileTab === 'hosts'
              ? 'border-[#E5A93C] text-white'
              : 'border-transparent text-neutral-400'
          }`}
        >
          <Server className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Düğümler</span>
        </button>
      </nav>

      {/* Main 3-Pane Desktop / Tabbed Mobile Workspace */}
      <main className="flex-1 flex min-h-0 overflow-hidden">
        <div
          className={`${
            mobileTab === 'hosts' ? 'flex w-full' : 'hidden'
          } lg:flex lg:w-[224px] lg:shrink-0 min-h-0`}
        >
          <div className="w-full h-full">
            <HostSidebar
              hosts={hosts}
              activeHostId={activeHost.id}
              connectionState={connectionState}
              cols={dimensions.cols}
              rows={dimensions.rows}
              terminalTitle={terminalTitle}
              autoReconnect={autoReconnect}
              onToggleAutoReconnect={(val) => {
                setAutoReconnect(val);
                try {
                  localStorage.setItem(STORAGE_KEY_AUTOCONNECT, String(val));
                } catch {
                  // ignore
                }
              }}
              onSelectHost={handleSelectHost}
              onAddHost={() => {
                setAuthModalMode('create');
                setAuthModalOpen(true);
              }}
              onDeleteHost={handleDeleteHost}
              onInjectCommand={handleInjectCommand}
            />
          </div>
        </div>

        <div
          className={`${
            mobileTab === 'terminal' ? 'flex' : 'hidden'
          } lg:flex flex-1 min-w-0 min-h-0`}
        >
          <TerminalPane
            ref={terminalRef}
            activeHost={activeHost}
            connectionState={connectionState}
            statusMessage={statusMessage}
            onTerminalInput={handleTerminalInput}
            onTerminalResize={handleTerminalResize}
            onConnectActive={() => connectToHost(activeHost, urlInput)}
          />
        </div>

        <div
          className={`${
            mobileTab === 'copilot' ? 'flex w-full' : 'hidden'
          } lg:flex lg:w-[404px] lg:shrink-0 min-h-0`}
        >
          <div className="w-full h-full">
            <AiCopilotPanel
              isConnected={connectionState === 'connected'}
              onGetTerminalTail={() =>
                terminalRef.current?.getBufferTail(65) ?? ''
              }
              onInjectCommand={handleInjectCommand}
              nvidiaKeyReady={nvidiaKeyReady}
              nvidiaKeySource={nvidiaKeySource}
              nvidiaKeyProbing={nvidiaKeyProbing}
              nvidiaKeyMessage={nvidiaKeyMessage}
              onProbeNvidiaKey={handleProbeNvidiaKey}
              fsPath={fsPath}
              fsEntries={fsEntries}
              fsLoading={fsLoading}
              fsError={fsError}
              onListDir={handleListDir}
              ingestStage={ingestStage}
              ingestMessage={ingestMessage}
              indexStats={indexStats}
              onIngestDir={handleIngestDir}
              onClearIndex={handleClearIndex}
              onIndexStatsUpdated={setIndexStats}
            />
          </div>
        </div>
      </main>

      {authModalOpen && (
        <AuthModal
          key={`${authModalMode}-${activeHost.id}`}
          isOpen={authModalOpen}
          mode={authModalMode}
          initialHost={{ ...activeHost, url: urlInput }}
          initialSecret={secretsByHost[activeHost.id] ?? ''}
          onClose={() => setAuthModalOpen(false)}
          onSave={handleSaveHostModal}
        />
      )}
    </div>
  );
}

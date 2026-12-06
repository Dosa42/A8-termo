'use client';

import { Plus, Server, Trash2 } from 'lucide-react';
import type { ConnectionState, HostProfile } from '@/lib/types';

interface HostSidebarProps {
  hosts: HostProfile[];
  activeHostId: string;
  connectionState: ConnectionState;
  cols: number;
  rows: number;
  terminalTitle: string;
  autoReconnect: boolean;
  onToggleAutoReconnect: (val: boolean) => void;
  onSelectHost: (host: HostProfile) => void;
  onAddHost: () => void;
  onDeleteHost: (hostId: string) => void;
  onInjectCommand: (cmd: string, execute?: boolean) => void;
}

const SNIPPETS = [
  {
    id: 'snip-ramdisk-mounts',
    label: 'Ramdisk & Mountlar',
    command: "mount | grep -E 'rootfs|tmpfs|ramfs|zram' || mount",
  },
  {
    id: 'snip-ramdisk-ai',
    label: 'Ramdisk AI / ZVM Tara',
    command:
      "find / -maxdepth 3 \\( -iname '*ai*' -o -iname '*zvm*' -o -iname '*llm*' -o -iname '*agent*' \\) 2>/dev/null | head -n 40",
  },
  {
    id: 'snip-ps',
    label: 'Süreçler (ps)',
    command: 'ps -ef 2>/dev/null || ps',
  },
  {
    id: 'snip-uname',
    label: 'Çekirdek & Sistem',
    command: 'uname -a && cat /etc/alpine-release 2>/dev/null || true',
  },
  {
    id: 'snip-ws-probe',
    label: 'Açık Soketleri Tara',
    command: 'netstat -lnt 2>/dev/null || ss -lnt',
  },
];

const PROTOCOL_LABELS: Record<HostProfile['protocol'], string> = {
  'zvm-json': 'ZVM JSON',
  ttyd: 'ttyd 7681',
  'raw-ws': 'Raw WS',
};

const STATUS_LABELS: Record<ConnectionState, string> = {
  connected: 'Bağlı',
  connecting: 'Bağlanıyor',
  disconnected: 'Hazır',
  error: 'Hata',
};

export default function HostSidebar({
  hosts,
  activeHostId,
  connectionState,
  cols,
  rows,
  terminalTitle,
  autoReconnect,
  onToggleAutoReconnect,
  onSelectHost,
  onAddHost,
  onDeleteHost,
  onInjectCommand,
}: HostSidebarProps) {
  const activeHost = hosts.find((h) => h.id === activeHostId) ?? hosts[0];

  return (
    <aside
      aria-label="ZVM düğümleri ve oturum bilgisi"
      className="flex flex-col h-full bg-[#111419] border-r border-white/[0.08] overflow-y-auto"
    >
      {/* Hosts section */}
      <div className="p-4 border-b border-white/[0.08]">
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-xs font-semibold text-neutral-300 tracking-wide">
            Düğümler
          </h2>
          <button
            type="button"
            onClick={onAddHost}
            aria-label="Yeni host ekle"
            className="h-7 px-2 flex items-center gap-1 text-xs font-medium text-neutral-300 hover:text-white bg-white/[0.04] hover:bg-white/[0.09] border border-white/[0.08] rounded transition-colors"
          >
            <Plus className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Ekle</span>
          </button>
        </div>

        <div className="space-y-1.5">
          {hosts.map((host) => {
            const isSelected = host.id === activeHostId;
            return (
              <div
                key={host.id}
                className={`group flex items-start justify-between gap-2 p-2.5 rounded-md border transition-colors ${
                  isSelected
                    ? 'bg-[#171B22] border-[#E5A93C]/50'
                    : 'bg-transparent border-transparent hover:bg-white/[0.03] hover:border-white/[0.06]'
                }`}
              >
                <button
                  type="button"
                  onClick={() => onSelectHost(host)}
                  className="flex-1 text-left min-w-0 focus-visible:outline-2 focus-visible:outline-[#E5A93C] rounded"
                >
                  <div className="flex items-center gap-2">
                    <Server
                      className={`w-3.5 h-3.5 shrink-0 ${
                        isSelected ? 'text-[#E5A93C]' : 'text-neutral-500'
                      }`}
                      aria-hidden="true"
                    />
                    <span className="text-xs font-medium text-[#F3F4F6] truncate">
                      {host.name}
                    </span>
                  </div>
                  <div className="mt-1 flex items-center gap-1.5 text-[11px] text-neutral-500 font-mono truncate">
                    <span>{PROTOCOL_LABELS[host.protocol]}</span>
                    <span aria-hidden="true">·</span>
                    <span className="truncate">{host.username || 'anonim'}</span>
                  </div>
                </button>

                {!host.isBuiltin && (
                  <button
                    type="button"
                    onClick={() => onDeleteHost(host.id)}
                    aria-label={`${host.name} düğümünü sil`}
                    className="p-1 text-neutral-500 hover:text-red-400 rounded transition-colors shrink-0"
                  >
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Active Session Telemetry */}
      <div className="p-4 border-b border-white/[0.08]">
        <h2 className="text-xs font-semibold text-neutral-300 tracking-wide mb-3">
          Oturum Özeti
        </h2>
        <dl className="space-y-2 text-xs">
          <div className="flex items-center justify-between gap-2">
            <dt className="text-neutral-500">Durum</dt>
            <dd
              className={`font-mono tabular-nums ${
                connectionState === 'connected'
                  ? 'text-emerald-400'
                  : connectionState === 'error'
                    ? 'text-red-400'
                    : connectionState === 'connecting'
                      ? 'text-[#E5A93C]'
                      : 'text-neutral-400'
              }`}
            >
              {STATUS_LABELS[connectionState]}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-2">
            <dt className="text-neutral-500">Protokol</dt>
            <dd className="font-mono text-neutral-200">
              {PROTOCOL_LABELS[activeHost.protocol]}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-2">
            <dt className="text-neutral-500">PTY Boyutu</dt>
            <dd
              data-testid="pty-dimensions"
              className="font-mono tabular-nums text-neutral-200"
            >
              {cols}×{rows}
            </dd>
          </div>
          {terminalTitle && (
            <div className="flex items-center justify-between gap-2">
              <dt className="text-neutral-500">Başlık</dt>
              <dd className="font-mono text-neutral-300 truncate max-w-[140px]">
                {terminalTitle}
              </dd>
            </div>
          )}
        </dl>
        <label className="mt-3 pt-3 border-t border-white/[0.06] flex items-center justify-between gap-2 text-xs text-neutral-300 cursor-pointer select-none">
          <span>Oto-Bağlan &amp; Koru</span>
          <input
            type="checkbox"
            checked={autoReconnect}
            onChange={(e) => onToggleAutoReconnect(e.target.checked)}
            className="w-3.5 h-3.5 rounded border-white/20 bg-[#0B0D10] accent-[#E5A93C]"
          />
        </label>
      </div>

      {/* Snippets */}
      <div className="p-4">
        <h2 className="text-xs font-semibold text-neutral-300 tracking-wide mb-2.5">
          Kısayol Makroları
        </h2>
        <div className="space-y-1.5">
          {SNIPPETS.map((snip) => (
            <button
              key={snip.id}
              type="button"
              disabled={connectionState !== 'connected'}
              onClick={() => onInjectCommand(snip.command, true)}
              className="w-full text-left px-2.5 py-2 text-xs text-neutral-300 hover:text-white bg-white/[0.03] hover:bg-white/[0.07] disabled:opacity-40 disabled:pointer-events-none border border-white/[0.06] rounded-md transition-colors"
            >
              <div className="font-medium">{snip.label}</div>
              <div className="text-[11px] font-mono text-neutral-500 truncate mt-0.5">
                {snip.command}
              </div>
            </button>
          ))}
        </div>
      </div>
    </aside>
  );
}

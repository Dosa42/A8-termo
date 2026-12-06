'use client';

import { KeyRound, Plug, PowerOff, Terminal } from 'lucide-react';
import type { ConnectionState, HostProfile, PtyProtocol } from '@/lib/types';

interface TopHeaderProps {
  activeHost: HostProfile;
  urlInput: string;
  onUrlInputChange: (val: string) => void;
  onProtocolChange: (protocol: PtyProtocol) => void;
  connectionState: ConnectionState;
  onConnect: () => void;
  onDisconnect: () => void;
  onOpenAuthModal: () => void;
}

export default function TopHeader({
  activeHost,
  urlInput,
  onUrlInputChange,
  onProtocolChange,
  connectionState,
  onConnect,
  onDisconnect,
  onOpenAuthModal,
}: TopHeaderProps) {
  const isConnected = connectionState === 'connected';
  const isConnecting = connectionState === 'connecting';

  return (
    <header className="flex flex-wrap lg:flex-nowrap items-center justify-between gap-2.5 lg:gap-8 px-3 sm:px-5 py-2 bg-[#111419] border-b border-white/[0.08] shrink-0">
      {/* Zone 1: Single-line Brand wordmark */}
      <div className="flex items-center gap-2.5 shrink-0">
        <Terminal className="w-4 h-4 text-[#E5A93C] shrink-0" aria-hidden="true" />
        <span className="text-sm sm:text-base font-semibold tracking-tight text-[#F3F4F6] whitespace-nowrap shrink-0">
          ZVM Konsol
        </span>
      </div>

      {/* Zone 2: Host URL & protocol bar */}
      <form
        className="order-3 lg:order-2 flex items-center gap-2 w-full lg:w-auto lg:flex-1 max-w-2xl"
        onSubmit={(e) => {
          e.preventDefault();
          if (isConnected) {
            onDisconnect();
          } else {
            onConnect();
          }
        }}
      >
        <label htmlFor="host-protocol-select" className="sr-only">
          PTY Protokolü
        </label>
        <select
          id="host-protocol-select"
          value={activeHost.protocol}
          onChange={(e) => onProtocolChange(e.target.value as PtyProtocol)}
          className="h-8 lg:h-9 px-2 text-xs font-mono bg-[#0B0D10] text-neutral-200 border border-white/[0.1] rounded-md focus:outline-none focus:border-[#E5A93C] shrink-0"
        >
          <option value="zvm-json">ZVM JSON WS</option>
          <option value="ttyd">ttyd 7681</option>
          <option value="raw-ws">Raw WS</option>
        </select>

        <label htmlFor="host-url-input" className="sr-only">
          Host WebSocket veya HTTPS adresi
        </label>
        <input
          id="host-url-input"
          type="text"
          value={urlInput}
          onChange={(e) => onUrlInputChange(e.target.value)}
          placeholder="wss://host.ngrok-free.dev/ws"
          spellCheck={false}
          className="w-full h-8 lg:h-9 px-2.5 text-xs font-mono bg-[#0B0D10] text-[#E6E9EF] placeholder:text-neutral-600 border border-white/[0.1] rounded-md focus:outline-none focus:border-[#E5A93C] transition-colors"
        />
      </form>

      {/* Zone 3: Connection status + Jeton + Primary Connect/Disconnect action */}
      <div className="order-2 lg:order-3 flex items-center gap-2 shrink-0">
        {isConnected && (
          <div
            className="hidden md:flex items-center gap-1.5 text-xs font-mono text-emerald-400 whitespace-nowrap shrink-0 pr-1"
            aria-live="polite"
          >
            <span className="w-2 h-2 rounded-full bg-emerald-400" aria-hidden="true" />
            <span>canlı</span>
          </div>
        )}

        <button
          type="button"
          onClick={onOpenAuthModal}
          className="h-8 lg:h-9 px-3 flex items-center gap-1.5 text-xs font-medium text-neutral-200 bg-[#181C24] hover:bg-[#202631] border border-white/[0.1] rounded-md transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-[#E5A93C]"
        >
          <KeyRound className="w-3.5 h-3.5 text-neutral-400" aria-hidden="true" />
          <span>Jeton</span>
        </button>

        {isConnected || isConnecting ? (
          <button
            type="button"
            onClick={onDisconnect}
            className="h-8 lg:h-9 px-3.5 flex items-center gap-1.5 text-xs font-semibold text-[#0B0D10] bg-[#E5A93C] hover:bg-[#F0B94D] rounded-md transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-white"
          >
            <PowerOff className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{isConnecting ? 'İptal' : 'Kes'}</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={onConnect}
            className="h-8 lg:h-9 px-3.5 flex items-center gap-1.5 text-xs font-semibold text-[#0B0D10] bg-[#E5A93C] hover:bg-[#F0B94D] rounded-md transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-white"
          >
            <Plug className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Bağlan</span>
          </button>
        )}
      </div>
    </header>
  );
}

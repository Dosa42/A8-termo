'use client';

import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
} from 'react';
import type { Terminal as XTermType } from '@xterm/xterm';
import type { FitAddon as FitAddonType } from '@xterm/addon-fit';
import { QUICK_ACTIONS } from '@/lib/presets';
import type { ConnectionState, HostProfile } from '@/lib/types';

export interface TerminalPaneHandle {
  write: (data: string) => void;
  clear: () => void;
  focus: () => void;
  fit: () => { cols: number; rows: number } | null;
  getBufferTail: (lines?: number) => string;
}

interface TerminalPaneProps {
  activeHost: HostProfile;
  connectionState: ConnectionState;
  statusMessage: string;
  onTerminalInput: (data: string) => void;
  onTerminalResize: (cols: number, rows: number) => void;
  onConnectActive: () => void;
}

const TerminalPane = forwardRef<TerminalPaneHandle, TerminalPaneProps>(
  function TerminalPane(
    {
      activeHost,
      connectionState,
      statusMessage,
      onTerminalInput,
      onTerminalResize,
      onConnectActive,
    },
    ref
  ) {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const termRef = useRef<XTermType | null>(null);
    const fitRef = useRef<FitAddonType | null>(null);
    const transcriptRef = useRef<string>('');
    const onInputRef = useRef(onTerminalInput);
    const onResizeRef = useRef(onTerminalResize);

    useEffect(() => {
      onInputRef.current = onTerminalInput;
      onResizeRef.current = onTerminalResize;
    }, [onTerminalInput, onTerminalResize]);

    useEffect(() => {
      let disposed = false;
      let resizeObserver: ResizeObserver | null = null;

      async function mountTerminal() {
        const [{ Terminal }, { FitAddon }, { WebLinksAddon }] =
          await Promise.all([
            import('@xterm/xterm'),
            import('@xterm/addon-fit'),
            import('@xterm/addon-web-links'),
          ]);

        if (disposed || !containerRef.current) return;

        const term = new Terminal({
          cursorBlink: true,
          cursorStyle: 'block',
          fontFamily:
            'var(--font-jetbrains), "JetBrains Mono", ui-monospace, monospace',
          fontSize: 13,
          lineHeight: 1.35,
          scrollback: 3000,
          theme: {
            background: '#080A0D',
            foreground: '#E6E9EF',
            cursor: '#E5A93C',
            cursorAccent: '#080A0D',
            selectionBackground: 'rgba(229, 169, 60, 0.25)',
            black: '#111419',
            red: '#EF4444',
            green: '#22C55E',
            yellow: '#E5A93C',
            blue: '#60A5FA',
            magenta: '#C084FC',
            cyan: '#2DD4BF',
            white: '#E6E9EF',
            brightBlack: '#6B7280',
            brightRed: '#F87171',
            brightGreen: '#4ADE80',
            brightYellow: '#FBBF24',
            brightBlue: '#93C5FD',
            brightMagenta: '#D8B4FE',
            brightCyan: '#5EEAD4',
            brightWhite: '#FFFFFF',
          },
        });

        const fitAddon = new FitAddon();
        const webLinksAddon = new WebLinksAddon();
        term.loadAddon(fitAddon);
        term.loadAddon(webLinksAddon);

        term.open(containerRef.current);
        fitAddon.fit();

        term.writeln(
          '\x1b[38;5;214mZVM Konsol\x1b[0m \x1b[90m·\x1b[0m TUI PTY Çalışma Alanı hazır.'
        );
        term.writeln(
          '\x1b[90mSoldan ZVM PTY Host veya A8 Konsol ttyd düğümünü seçip bağlanın.\x1b[0m'
        );
        term.writeln('');

        term.onData((data) => {
          onInputRef.current(data);
        });

        term.onResize(({ cols, rows }) => {
          onResizeRef.current(cols, rows);
        });

        termRef.current = term;
        fitRef.current = fitAddon;

        resizeObserver = new ResizeObserver(() => {
          if (!fitRef.current || !termRef.current) return;
          try {
            fitRef.current.fit();
          } catch {
            // ignore fit during layout transitions
          }
        });
        resizeObserver.observe(containerRef.current);
        onResizeRef.current(term.cols, term.rows);
      }

      mountTerminal();

      return () => {
        disposed = true;
        if (resizeObserver) resizeObserver.disconnect();
        if (termRef.current) {
          termRef.current.dispose();
          termRef.current = null;
        }
        fitRef.current = null;
      };
    }, []);

    useImperativeHandle(ref, () => ({
      write(data: string) {
        transcriptRef.current = (transcriptRef.current + data).slice(-32000);
        termRef.current?.write(data);
      },
      clear() {
        transcriptRef.current = '';
        termRef.current?.clear();
      },
      focus() {
        termRef.current?.focus();
      },
      fit() {
        if (!fitRef.current || !termRef.current) return null;
        fitRef.current.fit();
        return { cols: termRef.current.cols, rows: termRef.current.rows };
      },
      getBufferTail(lines = 60) {
        if (termRef.current) {
          const buf = termRef.current.buffer.active;
          const total = buf.length;
          const start = Math.max(0, total - lines);
          const out: string[] = [];
          for (let i = start; i < total; i++) {
            const line = buf.getLine(i);
            if (line) out.push(line.translateToString(true));
          }
          const joined = out.join('\n').trim();
          if (joined) return joined;
        }
        return transcriptRef.current;
      },
    }));

    const handleQuickAction = (actionId: string) => {
      const action = QUICK_ACTIONS.find((a) => a.id === actionId);
      if (!action) return;
      if (action.rawBytes) {
        onTerminalInput(action.rawBytes);
      } else if (action.command) {
        onTerminalInput(action.command + '\r');
      }
      termRef.current?.focus();
    };

    const isConnected = connectionState === 'connected';

    return (
      <section
        aria-label="PTY Terminal Alanı"
        className="flex flex-col flex-1 min-w-0 min-h-0 bg-[#080A0D]"
      >
        {/* Subtle Status Strip when connecting, error, or disconnected */}
        {!isConnected && (
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 bg-[#111419] border-b border-white/[0.08]">
            <div className="text-xs text-neutral-300 min-w-0">
              <span
                className={
                  connectionState === 'error'
                    ? 'text-red-400 font-medium'
                    : connectionState === 'connecting'
                      ? 'text-[#E5A93C] font-medium'
                      : 'text-neutral-400'
                }
              >
                {statusMessage ||
                  `${activeHost.name} seçili — bağlantı bekleniyor.`}
              </span>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={onConnectActive}
                disabled={connectionState === 'connecting'}
                className="h-7 px-3 text-xs font-medium text-neutral-100 bg-[#181C24] hover:bg-[#222834] disabled:opacity-50 border border-white/[0.12] rounded transition-colors whitespace-nowrap"
              >
                {connectionState === 'connecting'
                  ? 'Bağlanıyor...'
                  : 'Şimdi Bağlan'}
              </button>
            </div>
          </div>
        )}

        {/* xterm.js viewport */}
        <div
          ref={containerRef}
          data-testid="terminal-viewport"
          onClick={() => termRef.current?.focus()}
          className="flex-1 min-h-0 w-full overflow-hidden"
        />

        {/* Bottom Quick-Keys & Diagnostic Strip matching screenshot */}
        <div
          aria-label="Hızlı terminal tuşları ve komutları"
          className="flex items-center gap-1.5 px-3 py-2 bg-[#111419] border-t border-white/[0.08] overflow-x-auto shrink-0"
        >
          {QUICK_ACTIONS.map((action) => (
            <button
              key={action.id}
              type="button"
              onClick={() => handleQuickAction(action.id)}
              disabled={!isConnected}
              title={action.command || action.label}
              className={`h-8 px-2.5 text-xs font-mono rounded border transition-colors whitespace-nowrap shrink-0 disabled:opacity-40 disabled:pointer-events-none ${
                action.category === 'control'
                  ? 'bg-[#181C24] text-[#F3F4F6] border-white/[0.12] hover:bg-[#222834]'
                  : 'bg-[#0B0D10] text-neutral-300 border-white/[0.08] hover:border-[#E5A93C]/50 hover:text-white'
              }`}
            >
              {action.label}
            </button>
          ))}
        </div>
      </section>
    );
  }
);

export default TerminalPane;

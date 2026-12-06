import { createServer } from 'node:http';
import { parse } from 'node:url';
import next from 'next';
import WebSocket, { WebSocketServer } from 'ws';
import {
  buildUpstreamHeaders,
  decodeTtydFrame,
  decodeZvmMessage,
  encodeTtydHandshake,
  encodeTtydInput,
  encodeTtydResize,
  encodeZvmInput,
  encodeZvmResize,
  parseUpstreamUrl,
} from './lib/pty-protocol.ts';
import {
  getEffectiveNvidiaKey,
  parseNvidiaKeyProbeBuffer,
  RAMDISK_NVIDIA_KEY_PROBE_CMD,
  redactNvidiaSecretOutput,
  setRuntimeNvidiaKey,
} from './lib/nvidia-key-store.ts';
import {
  callNvidiaEmbeddingsApi,
  endpointRequiresApiKey,
  normalizeEmbedEndpointUrl,
  resolveActiveNvidiaModel,
} from './lib/embeddings.ts';
import {
  buildListDirCommand,
  buildRecursiveIngestCommand,
  chunkTextWithOverlap,
  parseIngestProbeBuffer,
  parseLsProbeBuffer,
  sanitizeBoundedInt,
  sanitizePosixPath,
} from './lib/ingest-protocol.ts';
import {
  normalizeRouteName,
  updateVectorIndex,
  type IndexedChunk,
} from './lib/vector-index.ts';
import type {
  IngestOptions,
  PtyProtocol,
  RelayClientHello,
  RelayServerEvent,
} from './lib/types.ts';

const dev = process.env.NODE_ENV !== 'production';
const hostname = '0.0.0.0';
const port = Number(process.env.PORT ?? 3000);

const app = next({ dev, hostname, port });
const handle = app.getRequestHandler();

function sendEvent(ws: WebSocket, event: RelayServerEvent): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(event));
  }
}

type ActiveProbe =
  | { kind: 'nvidia-key'; reason: 'auto' | 'manual' }
  | { kind: 'list-dir'; path: string }
  | { kind: 'ingest-dir'; options: IngestOptions };

app.prepare().then(() => {
  const server = createServer((req, res) => {
    const parsedUrl = parse(req.url ?? '/', true);
    handle(req, res, parsedUrl);
  });

  const upgradeHandler = app.getUpgradeHandler();
  const wss = new WebSocketServer({ noServer: true });

  wss.on('connection', (clientWs) => {
    let upstreamWs: WebSocket | null = null;
    let activeProtocol: PtyProtocol = 'zvm-json';
    let activeProbe: ActiveProbe | null = null;
    let probeBuffer = '';
    let probeTimeout: ReturnType<typeof setTimeout> | null = null;
    let autoProbeTimer: ReturnType<typeof setTimeout> | null = null;

    const clearProbeTimers = () => {
      if (probeTimeout) {
        clearTimeout(probeTimeout);
        probeTimeout = null;
      }
      if (autoProbeTimer) {
        clearTimeout(autoProbeTimer);
        autoProbeTimer = null;
      }
      activeProbe = null;
      probeBuffer = '';
    };

    const sendRawUpstreamInput = (data: string) => {
      if (!upstreamWs || upstreamWs.readyState !== WebSocket.OPEN) return;
      if (activeProtocol === 'ttyd') {
        upstreamWs.send(encodeTtydInput(data));
      } else if (activeProtocol === 'raw-ws') {
        upstreamWs.send(data);
      } else {
        upstreamWs.send(encodeZvmInput(data));
      }
    };

    const triggerNvidiaProbe = (reason: 'auto' | 'manual') => {
      const current = getEffectiveNvidiaKey();
      if (current.apiKey && reason === 'auto') {
        sendEvent(clientWs, {
          kind: 'nvidia-key-status',
          ready: true,
          source: current.source,
        });
        return;
      }

      if (!upstreamWs || upstreamWs.readyState !== WebSocket.OPEN) {
        if (reason === 'manual') {
          sendEvent(clientWs, {
            kind: 'nvidia-key-status',
            ready: false,
            source: 'none',
            message: 'Önce canlı bir PTY hostuna bağlanın.',
          });
        }
        return;
      }

      if (activeProbe) return;

      activeProbe = { kind: 'nvidia-key', reason };
      probeBuffer = '';
      if (probeTimeout) clearTimeout(probeTimeout);
      probeTimeout = setTimeout(() => {
        if (activeProbe?.kind !== 'nvidia-key') return;
        const origReason = activeProbe.reason;
        activeProbe = null;
        probeBuffer = '';
        if (origReason === 'manual') {
          sendEvent(clientWs, {
            kind: 'nvidia-key-status',
            ready: false,
            source: 'none',
            message:
              'Ramdisk taraması zaman aşımına uğradı; kabuk isteminin (bash/sh) aktif olduğundan emin olun.',
          });
        }
      }, 4500);

      sendRawUpstreamInput(RAMDISK_NVIDIA_KEY_PROBE_CMD);
    };

    const triggerListDir = (rawPath: string) => {
      const targetPath = sanitizePosixPath(rawPath);
      if (!upstreamWs || upstreamWs.readyState !== WebSocket.OPEN) {
        sendEvent(clientWs, {
          kind: 'fs-list',
          path: targetPath,
          entries: [],
          error: 'Dosya gezgini için önce canlı bir PTY hostuna bağlanın.',
        });
        return;
      }
      if (activeProbe) {
        sendEvent(clientWs, {
          kind: 'fs-list',
          path: targetPath,
          entries: [],
          error: 'Devam eden başka bir tarama var, birkaç saniye bekleyin.',
        });
        return;
      }

      activeProbe = { kind: 'list-dir', path: targetPath };
      probeBuffer = '';
      if (probeTimeout) clearTimeout(probeTimeout);
      probeTimeout = setTimeout(() => {
        if (activeProbe?.kind !== 'list-dir') return;
        const p = activeProbe.path;
        activeProbe = null;
        probeBuffer = '';
        sendEvent(clientWs, {
          kind: 'fs-list',
          path: p,
          entries: [],
          error: 'Dizin listeleme zaman aşımına uğradı.',
        });
      }, 6000);

      sendRawUpstreamInput(buildListDirCommand(targetPath));
    };

    const runBatchEmbeddingForIngest = async (
      options: IngestOptions,
      files: Array<{ path: string; content: string }>,
      skippedBinary: number
    ) => {
      const endpointUrl = normalizeEmbedEndpointUrl(options.endpointUrl);
      const targetRoute = normalizeRouteName(options.route);
      const { apiKey } = getEffectiveNvidiaKey();
      if (endpointRequiresApiKey(endpointUrl) && !apiKey) {
        sendEvent(clientWs, {
          kind: 'ingest-progress',
          stage: 'error',
          message:
            "Dosyalar okundu ancak NVIDIA API anahtarı bulunamadı. Önce Ramdisk'ten Oku ile anahtarı yükleyin veya özel /v1/embeddings adresi kullanın.",
        });
        return;
      }

      const pendingChunks: Array<{
        path: string;
        chunkIndex: number;
        text: string;
      }> = [];

      for (const f of files) {
        const parts = chunkTextWithOverlap(
          f.content,
          options.chunkSize,
          options.chunkOverlap
        );
        parts.forEach((part, idx) => {
          pendingChunks.push({
            path: f.path,
            chunkIndex: idx,
            text: `Dosya: ${f.path}\n${part}`,
          });
        });
      }

      if (pendingChunks.length === 0) {
        sendEvent(clientWs, {
          kind: 'ingest-progress',
          stage: 'error',
          filesFound: files.length,
          message:
            'Belirtilen yol ve filtrelerle metin parçası çıkarılabilecek dosya bulunamadı.',
        });
        return;
      }

      sendEvent(clientWs, {
        kind: 'ingest-progress',
        stage: 'embedding',
        filesFound: files.length,
        chunksEmbedded: 0,
        message: `${files.length} dosya (${pendingChunks.length} parça) okundu; NVIDIA ${options.model} ile vektörleştiriliyor...`,
      });

      const batchSize = sanitizeBoundedInt(options.batchSize, 1, 64, 16);
      const indexedChunks: IndexedChunk[] = [];
      let actualModel = options.model;
      let skippedByNvidiaApi = 0;
      let lastNvidiaError = '';

      try {
        for (let i = 0; i < pendingChunks.length; i += batchSize) {
          const slice = pendingChunks.slice(i, i + batchSize);
          try {
            const { vectors, usedModel } = await callNvidiaEmbeddingsApi({
              apiKey,
              endpointUrl,
              model: actualModel,
              inputs: slice.map((c) => c.text),
              inputType: 'passage',
              encodingFormat: 'float',
              truncate: options.truncate,
            });
            actualModel = usedModel;

            slice.forEach((item, idx) => {
              indexedChunks.push({
                id: `${targetRoute}:${item.path}#${item.chunkIndex}`,
                path: item.path,
                chunkIndex: item.chunkIndex,
                text: item.text,
                vector: vectors[idx] ?? [],
                route: targetRoute,
              });
            });
          } catch (batchErr) {
            const batchMsg =
              batchErr instanceof Error ? batchErr.message : 'Batch hatası';
            lastNvidiaError = batchMsg;
            if (slice.length <= 1) {
              skippedByNvidiaApi += 1;
            } else {
              // Isolate offending chunk(s) so NVIDIA cloud screening on 1 file does not abort the whole directory
              for (const item of slice) {
                try {
                  const { vectors, usedModel } = await callNvidiaEmbeddingsApi({
                    apiKey,
                    endpointUrl,
                    model: actualModel,
                    inputs: [item.text],
                    inputType: 'passage',
                    encodingFormat: 'float',
                    truncate: options.truncate,
                  });
                  actualModel = usedModel;
                  indexedChunks.push({
                    id: `${targetRoute}:${item.path}#${item.chunkIndex}`,
                    path: item.path,
                    chunkIndex: item.chunkIndex,
                    text: item.text,
                    vector: vectors[0] ?? [],
                    route: targetRoute,
                  });
                } catch (singleErr) {
                  skippedByNvidiaApi += 1;
                  lastNvidiaError =
                    singleErr instanceof Error ? singleErr.message : batchMsg;
                }
              }
            }
          }

          sendEvent(clientWs, {
            kind: 'ingest-progress',
            stage: 'embedding',
            filesFound: files.length,
            chunksEmbedded: indexedChunks.length,
            message: `Vektörleştiriliyor (${actualModel}): ${indexedChunks.length} / ${pendingChunks.length} parça...`,
          });
        }

        if (indexedChunks.length === 0) {
          sendEvent(clientWs, {
            kind: 'ingest-progress',
            stage: 'error',
            message: `NVIDIA API tüm parçaları reddetti: ${lastNvidiaError || 'Bilinmeyen hata.'}`,
          });
          return;
        }

        const stats = updateVectorIndex({
          chunks: indexedChunks,
          mode: options.mode,
          rootPath: sanitizePosixPath(options.rootPath),
          model: actualModel,
          route: targetRoute,
          endpointUrl,
        });

        const notes: string[] = [];
        if (skippedBinary > 0) notes.push(`${skippedBinary} ikili dosya atlandı`);
        if (skippedByNvidiaApi > 0) {
          notes.push(`${skippedByNvidiaApi} parça API sunucusunca reddedildi`);
        }

        sendEvent(clientWs, {
          kind: 'ingest-progress',
          stage: 'done',
          filesFound: files.length,
          chunksEmbedded: indexedChunks.length,
          stats,
          message:
            notes.length > 0
              ? `Tamamlandı (${actualModel} · rota: ${targetRoute}): ${files.length} dosya (${indexedChunks.length} vektör) indekslendi · ${notes.join(', ')}.`
              : `Tamamlandı (${actualModel} · rota: ${targetRoute}): ${files.length} dosya (${indexedChunks.length} vektör) indekslendi.`,
        });
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : 'Vektörleştirme hatası.';
        sendEvent(clientWs, {
          kind: 'ingest-progress',
          stage: 'error',
          message: `RAG Ingest hatası: ${msg}`,
        });
      }
    };

    const triggerIngestDir = (rawOpts: Partial<IngestOptions>) => {
      const rootPath = sanitizePosixPath(rawOpts.rootPath ?? '/');
      const endpointUrl = normalizeEmbedEndpointUrl(rawOpts.endpointUrl);
      if (!upstreamWs || upstreamWs.readyState !== WebSocket.OPEN) {
        sendEvent(clientWs, {
          kind: 'ingest-progress',
          stage: 'error',
          message:
            'Özyinelemeli dizin indeksleme için önce canlı bir PTY hostuna bağlanın.',
        });
        return;
      }
      if (endpointRequiresApiKey(endpointUrl) && !getEffectiveNvidiaKey().apiKey) {
        sendEvent(clientWs, {
          kind: 'ingest-progress',
          stage: 'error',
          message:
            "NVIDIA API anahtarı yüklü değil. Önce Ramdisk'ten Oku ile anahtarı yükleyin veya özel /v1/embeddings adresi kullanın.",
        });
        return;
      }
      if (activeProbe) {
        sendEvent(clientWs, {
          kind: 'ingest-progress',
          stage: 'error',
          message: 'Devam eden başka bir tarama işlemi var.',
        });
        return;
      }

      const model = resolveActiveNvidiaModel(rawOpts.model ?? '');

      const options: IngestOptions = {
        rootPath,
        maxDepth: sanitizeBoundedInt(rawOpts.maxDepth, 1, 32, 4),
        extensions:
          typeof rawOpts.extensions === 'string'
            ? rawOpts.extensions
            : '*.py,*.ts,*.js,*.sh,*.json,*.md,*.conf,*.txt',
        excludeDirs:
          typeof rawOpts.excludeDirs === 'string'
            ? rawOpts.excludeDirs
            : 'node_modules,.git,__pycache__,proc,sys,dev',
        chunkSize: sanitizeBoundedInt(rawOpts.chunkSize, 120, 4000, 800),
        chunkOverlap: sanitizeBoundedInt(rawOpts.chunkOverlap, 0, 1000, 120),
        maxFileKb: sanitizeBoundedInt(rawOpts.maxFileKb, 1, 2048, 64),
        maxFiles: sanitizeBoundedInt(rawOpts.maxFiles, 1, 1000, 50),
        mode: rawOpts.mode === 'append' ? 'append' : 'replace',
        model,
        endpointUrl,
        route: normalizeRouteName(rawOpts.route),
        truncate:
          rawOpts.truncate === 'START' || rawOpts.truncate === 'NONE'
            ? rawOpts.truncate
            : 'END',
        batchSize: sanitizeBoundedInt(rawOpts.batchSize, 1, 64, 16),
      };

      activeProbe = { kind: 'ingest-dir', options };
      probeBuffer = '';
      sendEvent(clientWs, {
        kind: 'ingest-progress',
        stage: 'reading',
        message: `${options.rootPath} (derinlik ${options.maxDepth}) taranıyor...`,
      });

      if (probeTimeout) clearTimeout(probeTimeout);
      probeTimeout = setTimeout(() => {
        if (activeProbe?.kind !== 'ingest-dir') return;
        activeProbe = null;
        probeBuffer = '';
        sendEvent(clientWs, {
          kind: 'ingest-progress',
          stage: 'error',
          message:
            'Dizin taraması zaman aşımına uğradı; derinliği veya maksimum dosya sayısını azaltıp tekrar deneyin.',
        });
      }, 30000);

      sendRawUpstreamInput(buildRecursiveIngestCommand(options));
    };

    const handleUpstreamTerminalText = (rawText: string) => {
      if (!activeProbe) {
        sendEvent(clientWs, { kind: 'output', data: rawText });
        return;
      }

      if (activeProbe.kind === 'nvidia-key') {
        probeBuffer = (probeBuffer + rawText).slice(-8192);
        const parsedProbe = parseNvidiaKeyProbeBuffer(probeBuffer);

        if (parsedProbe.done) {
          if (probeTimeout) {
            clearTimeout(probeTimeout);
            probeTimeout = null;
          }
          activeProbe = null;
          const endMarker = '__NVK_' + 'E__';
          const markerPos = probeBuffer.lastIndexOf(endMarker);
          const rawTail =
            markerPos !== -1
              ? probeBuffer.slice(markerPos + endMarker.length).replace(/^[\r\n]+/, '')
              : '';
          probeBuffer = '';

          const safeTail = redactNvidiaSecretOutput(rawTail);
          if (safeTail) {
            sendEvent(clientWs, { kind: 'output', data: `\r\n${safeTail}` });
          }

          if (parsedProbe.key && setRuntimeNvidiaKey(parsedProbe.key)) {
            sendEvent(clientWs, {
              kind: 'nvidia-key-status',
              ready: true,
              source: 'ramdisk',
              message: "NVIDIA API anahtarı bağlı hostun ramdisk'inden okundu.",
            });
          } else {
            sendEvent(clientWs, {
              kind: 'nvidia-key-status',
              ready: false,
              source: 'none',
              message:
                "Bağlı hostun ramdisk'inde nvapi-* veya NVIDIA_API_KEY bulunamadı.",
            });
          }
        }
        return;
      }

      if (activeProbe.kind === 'list-dir') {
        probeBuffer = (probeBuffer + rawText).slice(-128000);
        const parsedLs = parseLsProbeBuffer(probeBuffer, activeProbe.path);
        if (parsedLs.done) {
          const targetPath = activeProbe.path;
          if (probeTimeout) {
            clearTimeout(probeTimeout);
            probeTimeout = null;
          }
          activeProbe = null;
          const endMarker = '__ZVM_LS_' + 'E__';
          const markerPos = probeBuffer.lastIndexOf(endMarker);
          const rawTail =
            markerPos !== -1
              ? probeBuffer.slice(markerPos + endMarker.length).replace(/^[\r\n]+/, '')
              : '';
          probeBuffer = '';
          if (rawTail) {
            sendEvent(clientWs, { kind: 'output', data: `\r\n${rawTail}` });
          }
          sendEvent(clientWs, {
            kind: 'fs-list',
            path: targetPath,
            entries: parsedLs.entries,
          });
        }
        return;
      }

      if (activeProbe.kind === 'ingest-dir') {
        probeBuffer = (probeBuffer + rawText).slice(-3 * 1024 * 1024);
        const parsedIngest = parseIngestProbeBuffer(probeBuffer);
        if (parsedIngest.done) {
          const ingestOptions = activeProbe.options;
          if (probeTimeout) {
            clearTimeout(probeTimeout);
            probeTimeout = null;
          }
          activeProbe = null;
          const endMarker = '__ZVM_ING_' + 'E__';
          const markerPos = probeBuffer.lastIndexOf(endMarker);
          const rawTail =
            markerPos !== -1
              ? probeBuffer.slice(markerPos + endMarker.length).replace(/^[\r\n]+/, '')
              : '';
          probeBuffer = '';
          if (rawTail) {
            sendEvent(clientWs, { kind: 'output', data: `\r\n${rawTail}` });
          }
          void runBatchEmbeddingForIngest(
            ingestOptions,
            parsedIngest.files,
            parsedIngest.skippedBinary
          );
        }
      }
    };

    const heartbeatTimer = setInterval(() => {
      if (clientWs.readyState === WebSocket.OPEN) {
        try {
          clientWs.ping();
        } catch {
          // ignore ping error
        }
      }
      if (upstreamWs && upstreamWs.readyState === WebSocket.OPEN) {
        try {
          upstreamWs.ping();
        } catch {
          // ignore upstream ping error
        }
      }
    }, 15000);

    const cleanupUpstream = () => {
      clearProbeTimers();
      if (upstreamWs) {
        try {
          upstreamWs.removeAllListeners();
          upstreamWs.close();
        } catch {
          // ignore close errors
        }
        upstreamWs = null;
      }
    };

    clientWs.on('message', (raw) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(raw.toString('utf8')) as Record<string, unknown>;
      } catch {
        return;
      }

      if (msg.kind === 'ping') {
        return;
      }

      if (msg.kind === 'probe-nvidia-key') {
        triggerNvidiaProbe('manual');
        return;
      }

      if (msg.kind === 'list-dir') {
        triggerListDir(typeof msg.path === 'string' ? msg.path : '/');
        return;
      }

      if (msg.kind === 'ingest-dir') {
        triggerIngestDir(
          (msg.options as Partial<IngestOptions> | undefined) ?? {}
        );
        return;
      }

      if (msg.kind === 'connect') {
        cleanupUpstream();
        const hello = msg as unknown as RelayClientHello;
        activeProtocol = hello.protocol ?? 'zvm-json';
        const cols = Number(hello.cols) || 100;
        const rows = Number(hello.rows) || 30;

        const parsed = parseUpstreamUrl(hello.url ?? '', activeProtocol);
        if (!parsed.ok || !parsed.url) {
          sendEvent(clientWs, {
            kind: 'status',
            state: 'error',
            message: parsed.error ?? 'Geçersiz hedef adres.',
          });
          return;
        }

        sendEvent(clientWs, {
          kind: 'status',
          state: 'connecting',
          message: `Uzak düğüme bağlanılıyor: ${parsed.url}`,
        });

        const headers = buildUpstreamHeaders(
          hello.authMode ?? 'none',
          hello.username,
          hello.secret,
          Boolean(hello.skipNgrokWarning)
        );

        const subprotocols = activeProtocol === 'ttyd' ? ['tty'] : undefined;

        try {
          upstreamWs = new WebSocket(parsed.url, subprotocols, {
            headers,
            handshakeTimeout: 10000,
          });
        } catch (err) {
          const message = err instanceof Error ? err.message : 'WebSocket başlatılamadı.';
          sendEvent(clientWs, { kind: 'status', state: 'error', message });
          return;
        }

        upstreamWs.on('open', () => {
          if (activeProtocol === 'ttyd' && upstreamWs) {
            upstreamWs.send(encodeTtydHandshake(hello.secret, cols, rows));
          } else if (activeProtocol === 'zvm-json' && upstreamWs) {
            upstreamWs.send(encodeZvmResize(cols, rows));
          }
          sendEvent(clientWs, {
            kind: 'status',
            state: 'connected',
            message: 'Canlı PTY köprüsü kuruldu.',
          });

          // Automatically inspect Alpine/ttyd ramdisk once after prompt settles if no NVIDIA key is loaded yet
          if (activeProtocol === 'ttyd' && !getEffectiveNvidiaKey().apiKey) {
            autoProbeTimer = setTimeout(() => {
              triggerNvidiaProbe('auto');
            }, 900);
          }
        });

        upstreamWs.on('message', (data, isBinary) => {
          if (activeProtocol === 'ttyd') {
            const buf = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
            const decoded = decodeTtydFrame(buf);
            if (decoded.kind === 'output') {
              handleUpstreamTerminalText(decoded.text);
            } else if (decoded.kind === 'title') {
              sendEvent(clientWs, { kind: 'meta', title: decoded.text });
            }
            return;
          }

          const text = isBinary
            ? Buffer.from(data as ArrayBuffer).toString('utf8')
            : data.toString();

          if (activeProtocol === 'raw-ws') {
            handleUpstreamTerminalText(text);
            return;
          }

          const decoded = decodeZvmMessage(text);
          if (decoded.kind === 'output') {
            handleUpstreamTerminalText(decoded.text);
          } else if (decoded.kind === 'error') {
            sendEvent(clientWs, { kind: 'error', message: decoded.text });
          } else {
            sendEvent(clientWs, { kind: 'meta', info: decoded.text });
          }
        });

        upstreamWs.on('unexpected-response', (_req, res) => {
          const status = res.statusCode ?? 0;
          const hint =
            status === 401 || status === 403
              ? 'Kimlik doğrulama reddedildi (401/403). Jeton veya kullanıcı adı/parolayı kontrol edin.'
              : status === 404 || status === 502 || status === 503
                ? `Uzak tünel çevrimdışı veya yol bulunamadı (HTTP ${status}).`
                : `Sunucu beklenmeyen HTTP ${status} yanıtı döndürdü.`;
          sendEvent(clientWs, { kind: 'status', state: 'error', message: hint });
          cleanupUpstream();
        });

        upstreamWs.on('error', (err) => {
          sendEvent(clientWs, {
            kind: 'status',
            state: 'error',
            message: `Bağlantı hatası: ${err.message}`,
          });
        });

        upstreamWs.on('close', (code, reasonBuf) => {
          clearProbeTimers();
          const reason = reasonBuf?.toString('utf8').trim();
          sendEvent(clientWs, {
            kind: 'status',
            state: 'disconnected',
            message: reason
              ? `Uzak oturum kapandı (kod: ${code} · ${reason}).`
              : `Uzak oturum kapandı (kod: ${code}).`,
          });
          upstreamWs = null;
        });
        return;
      }

      if (msg.kind === 'input' && typeof msg.data === 'string') {
        sendRawUpstreamInput(msg.data);
        return;
      }

      if (msg.kind === 'resize') {
        const cols = Number(msg.cols) || 100;
        const rows = Number(msg.rows) || 30;
        if (upstreamWs && upstreamWs.readyState === WebSocket.OPEN) {
          if (activeProtocol === 'ttyd') {
            upstreamWs.send(encodeTtydResize(cols, rows));
          } else if (activeProtocol === 'zvm-json') {
            upstreamWs.send(encodeZvmResize(cols, rows));
          }
        }
        return;
      }

      if (msg.kind === 'disconnect') {
        cleanupUpstream();
        sendEvent(clientWs, {
          kind: 'status',
          state: 'disconnected',
          message: 'Bağlantı kullanıcı tarafından kesildi.',
        });
      }
    });

    clientWs.on('close', () => {
      clearInterval(heartbeatTimer);
      cleanupUpstream();
    });
  });

  server.on('upgrade', (req, socket, head) => {
    const parsed = parse(req.url ?? '/', true);
    if (parsed.pathname === '/api/pty-ws') {
      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit('connection', ws, req);
      });
    } else {
      upgradeHandler(req, socket, head);
    }
  });

  server.listen(port, hostname, () => {
    console.log(`> ZVM Konsol server ready on http://${hostname}:${port}`);
  });

  const ragGatewayPort = Number(process.env.RAG_GATEWAY_PORT ?? 0);
  if (
    Number.isInteger(ragGatewayPort) &&
    ragGatewayPort > 0 &&
    ragGatewayPort !== port
  ) {
    const gatewayMap: Record<string, string> = {
      '/v1/route': '/api/rag/router',
      '/v1/rerank': '/api/rag/rerank',
      '/v1/ingest': '/api/rag/ingest',
      '/v1/index': '/api/nvidia/index',
      '/v1/embeddings': '/api/nvidia/embed',
    };

    const gatewayServer = createServer(async (req, res) => {
      const parsed = parse(req.url ?? '/', false);
      const pathname = parsed.pathname ?? '/';
      const search = parsed.search ?? '';

      if (pathname === '/health' || pathname === '/') {
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify({
            ok: true,
            gatewayPort: ragGatewayPort,
            appPort: port,
            routes: gatewayMap,
          })
        );
        return;
      }

      const targetPath = gatewayMap[pathname] ?? (pathname.startsWith('/api/') ? pathname : null);
      if (!targetPath) {
        res.statusCode = 404;
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify({
            error: `Bilinmeyen gateway yolu: ${pathname}`,
            routes: ['/health', ...Object.keys(gatewayMap)],
          })
        );
        return;
      }

      try {
        const chunks: Buffer[] = [];
        for await (const chunk of req) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        }
        const bodyBuf = chunks.length > 0 ? Buffer.concat(chunks) : undefined;
        const headers: Record<string, string> = {};
        if (typeof req.headers['content-type'] === 'string') {
          headers['content-type'] = req.headers['content-type'];
        }
        if (typeof req.headers['authorization'] === 'string') {
          headers['authorization'] = req.headers['authorization'];
        }

        const method = req.method ?? 'GET';
        const upstream = await fetch(
          `http://127.0.0.1:${port}${targetPath}${search}`,
          {
            method,
            headers,
            body:
              method === 'GET' || method === 'HEAD' ? undefined : bodyBuf,
          }
        );

        res.statusCode = upstream.status;
        const ct = upstream.headers.get('content-type');
        if (ct) res.setHeader('Content-Type', ct);
        const text = await upstream.text();
        res.end(text);
      } catch (err) {
        res.statusCode = 502;
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify({
            error:
              err instanceof Error
                ? err.message
                : 'Gateway upstream hatası',
          })
        );
      }
    });

    gatewayServer.listen(ragGatewayPort, hostname, () => {
      console.log(
        `> RAG/Router HTTP Gateway ready on http://${hostname}:${ragGatewayPort}`
      );
    });
  }
});

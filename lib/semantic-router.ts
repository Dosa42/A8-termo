import fs from 'node:fs';
import path from 'node:path';
import {
  callNvidiaEmbeddingsApi,
  cosineSimilarity,
  DEFAULT_NVIDIA_EMBED_MODEL,
  normalizeEmbedEndpointUrl,
  resolveActiveNvidiaModel,
} from './embeddings.ts';
import {
  computeContentHash,
  computeKeywordScore,
  normalizeRouteName,
} from './vector-index.ts';
import type {
  BlocklistConfig,
  EnforcerConfig,
  NvidiaEmbedMatch,
  RerankerConfig,
  RouterPipelineConfig,
  RouteScore,
  SemanticRoute,
} from './types.ts';

interface CachedExemplarEntry {
  model: string;
  endpointUrl: string;
  hash: string;
  vectors: number[][];
  updatedAt: string;
}

interface PersistedRoutesPayload {
  version: number;
  routes: SemanticRoute[];
  exemplarCache: Record<string, CachedExemplarEntry>;
  pipelineConfig?: RouterPipelineConfig;
}

interface GlobalRouterStore {
  __zvmSemanticRoutes?: SemanticRoute[];
  __zvmExemplarCache?: Record<string, CachedExemplarEntry>;
  __zvmPipelineConfig?: RouterPipelineConfig;
  __zvmRoutesLoaded?: boolean;
  __zvmRoutesMtimeMs?: number;
  __zvmRoutesDbPathOverride?: string | null;
}

const store = globalThis as unknown as GlobalRouterStore;

export function defaultPipelineConfig(): RouterPipelineConfig {
  return {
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
}

export const DEFAULT_SEMANTIC_ROUTES: SemanticRoute[] = [
  {
    id: 'a8_ui',
    name: 'A8 Arayüz & Nav',
    namespace: 'a8_ui',
    description:
      'a8-nav, a8-show, tmux oturum durumu, ext4 kalıcılık ve /run/a8-navigation menü akışı',
    exemplars: [
      'a8-nav header saat wifi durumu ve menü yeniden çizimi',
      'a8-show tanı ekranı renkleri ve satır düzeni',
      '/run/a8-navigation tmux oturum durumu ve reboot sonrası kalıcılık',
      'SM-A530F jackpotlte ses tuşu menü yenileme ve ext4 script düzenleme',
    ],
    keywords: [
      'a8-nav',
      'a8-show',
      'a8-navigation',
      'jackpotlte',
      'tmux',
      'menu',
      'redraw',
      'header',
      'volume',
    ],
    threshold: 0.36,
    macroCommand:
      'sh -n /usr/local/sbin/a8-nav && head -n 45 /usr/local/sbin/a8-nav',
  },
  {
    id: 'network_mesh',
    name: 'Ağ & Mesh (wlan0/bat0)',
    namespace: 'network_mesh',
    description:
      'wlan0, bat0 batman-adv mesh, ttyd 7681 dinleyen portlar, ngrok tünelleri ve yönlendirme',
    exemplars: [
      'bat0 batman-adv mesh komşuları ve yönlendirme tablosu',
      'wlan0 wifi bağlantısı ip adresi ve dhcp durumu',
      'ttyd port 7681 açık soketler netstat ve ngrok tünel bağlantısı',
      'ip route arp komşular dns resolv.conf ağ tanılama',
    ],
    keywords: [
      'wlan0',
      'bat0',
      'batman',
      'mesh',
      'wifi',
      'netstat',
      '7681',
      'ttyd',
      'ngrok',
      'route',
      'socket',
      'ip',
    ],
    threshold: 0.36,
    macroCommand: 'ip -br addr && netstat -lnt 2>/dev/null || ss -lnt',
  },
  {
    id: 'system_ops',
    name: 'Alpine Sistem & Ramdisk',
    namespace: 'system_ops',
    description:
      'Alpine apk paketleri, ramdisk/tmpfs mount noktaları, bellek, disk ve çalışan süreçler',
    exemplars: [
      'apk update upgrade paket kurulumu ve ext4 root bölümü',
      'df disk kullanımı free -m bellek ve ramdisk /run /tmp mountları',
      'ps çalışan servisler ve dmesg çekirdek logları',
      'codex-cli sürümü node versiyonu ve ortam değişkenleri',
    ],
    keywords: [
      'apk',
      'alpine',
      'ramdisk',
      'tmpfs',
      'rootfs',
      'mount',
      'df',
      'free',
      'ps',
      'dmesg',
      'codex',
      'reboot',
      'ext4',
    ],
    threshold: 0.36,
    macroCommand: 'uname -a && free -m && df -h / /run && ps -ef | head -n 25',
  },
  {
    id: 'codebase_rag',
    name: 'Kod Tabanı & RAG/Router',
    namespace: 'codebase_rag',
    description:
      'FastAPI, Python, TypeScript, Next.js API rotaları, embedding indeksi ve semantic router kodu',
    exemplars: [
      'semantic router route classification embedding threshold cosine similarity',
      'fastapi standalone micro-server v1 embeddings endpoint rag database',
      'typescript nextjs api route handler websocket pty ingest vector index',
      'chunk overlap hybrid search bm25 retrieval context block',
    ],
    keywords: [
      'fastapi',
      'rag',
      'router',
      'semantic',
      'embedding',
      'vector',
      'chunk',
      'route.ts',
      'server.ts',
      'python',
      'typescript',
      'cosine',
    ],
    threshold: 0.35,
    macroCommand:
      "find . -maxdepth 3 -not -path '*/node_modules*' -not -path '*/.git*'",
  },
];

export function getRoutesDbFilePath(): string {
  if (store.__zvmRoutesDbPathOverride) {
    return store.__zvmRoutesDbPathOverride;
  }
  const envPath = process.env.ZVM_ROUTES_DB_PATH?.trim();
  if (envPath) {
    return path.resolve(envPath);
  }
  return path.resolve(process.cwd(), '.data', 'zvm-routes-db.json');
}

export function setRoutesDbPathForTest(customPath: string | null): void {
  store.__zvmRoutesDbPathOverride = customPath;
  store.__zvmRoutesLoaded = false;
  store.__zvmRoutesMtimeMs = 0;
  delete store.__zvmSemanticRoutes;
  delete store.__zvmExemplarCache;
  delete store.__zvmPipelineConfig;
}

function cloneDefaultRoutes(): SemanticRoute[] {
  return DEFAULT_SEMANTIC_ROUTES.map((r) => ({
    ...r,
    exemplars: [...r.exemplars],
    keywords: r.keywords ? [...r.keywords] : [],
  }));
}

function mergePipelineConfig(
  raw?: Partial<RouterPipelineConfig>
): RouterPipelineConfig {
  const def = defaultPipelineConfig();
  return {
    blocklist: {
      enabled: Boolean(raw?.blocklist?.enabled ?? def.blocklist.enabled),
      patterns: Array.isArray(raw?.blocklist?.patterns)
        ? raw.blocklist.patterns.map((p) => String(p).trim()).filter(Boolean)
        : def.blocklist.patterns,
      semanticExemplars: Array.isArray(raw?.blocklist?.semanticExemplars)
        ? raw.blocklist.semanticExemplars
            .map((e) => String(e).trim())
            .filter(Boolean)
        : def.blocklist.semanticExemplars,
      threshold:
        typeof raw?.blocklist?.threshold === 'number' &&
        Number.isFinite(raw.blocklist.threshold)
          ? Math.max(0.05, Math.min(0.99, raw.blocklist.threshold))
          : def.blocklist.threshold,
      externalEndpointUrl: String(
        raw?.blocklist?.externalEndpointUrl ?? def.blocklist.externalEndpointUrl
      ).trim(),
    },
    enforcer: {
      enabled: raw?.enforcer?.enabled ?? def.enforcer.enabled,
      strictNamespace: Boolean(
        raw?.enforcer?.strictNamespace ?? def.enforcer.strictNamespace
      ),
      commandPolicy:
        raw?.enforcer?.commandPolicy === 'deny' ||
        raw?.enforcer?.commandPolicy === 'confirm'
          ? raw.enforcer.commandPolicy
          : 'allow',
      maxContextChars:
        typeof raw?.enforcer?.maxContextChars === 'number' &&
        Number.isFinite(raw.enforcer.maxContextChars)
          ? Math.max(0, Math.round(raw.enforcer.maxContextChars))
          : def.enforcer.maxContextChars,
      forceRouteRules: Array.isArray(raw?.enforcer?.forceRouteRules)
        ? raw.enforcer.forceRouteRules
            .map((r) => ({
              pattern: String(r?.pattern ?? '').trim(),
              route: normalizeRouteName(r?.route),
            }))
            .filter((r) => r.pattern.length > 0)
        : def.enforcer.forceRouteRules,
      externalEndpointUrl: String(
        raw?.enforcer?.externalEndpointUrl ?? def.enforcer.externalEndpointUrl
      ).trim(),
    },
    reranker: {
      enabled: raw?.reranker?.enabled ?? def.reranker.enabled,
      mode:
        raw?.reranker?.mode === 'http-rerank' ? 'http-rerank' : 'local-rrf',
      endpointUrl: String(
        raw?.reranker?.endpointUrl ?? def.reranker.endpointUrl
      ).trim(),
      model:
        String(raw?.reranker?.model ?? def.reranker.model).trim() ||
        def.reranker.model,
      topN:
        typeof raw?.reranker?.topN === 'number' &&
        Number.isFinite(raw.reranker.topN)
          ? Math.max(1, Math.round(raw.reranker.topN))
          : def.reranker.topN,
    },
  };
}

function hydrateRoutesFromDiskIfNeeded(): void {
  const dbPath = getRoutesDbFilePath();
  try {
    if (!fs.existsSync(dbPath)) {
      if (!store.__zvmRoutesLoaded) {
        store.__zvmSemanticRoutes = cloneDefaultRoutes();
        store.__zvmExemplarCache = {};
        store.__zvmPipelineConfig = defaultPipelineConfig();
        store.__zvmRoutesLoaded = true;
        store.__zvmRoutesMtimeMs = 0;
      }
      return;
    }

    const stat = fs.statSync(dbPath);
    if (store.__zvmRoutesLoaded && store.__zvmRoutesMtimeMs === stat.mtimeMs) {
      return;
    }

    const raw = fs.readFileSync(dbPath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<PersistedRoutesPayload>;
    const routes =
      Array.isArray(parsed.routes) && parsed.routes.length > 0
        ? parsed.routes
        : cloneDefaultRoutes();
    const cache =
      parsed.exemplarCache && typeof parsed.exemplarCache === 'object'
        ? parsed.exemplarCache
        : {};

    store.__zvmSemanticRoutes = routes;
    store.__zvmExemplarCache = cache;
    store.__zvmPipelineConfig = mergePipelineConfig(parsed.pipelineConfig);
    store.__zvmRoutesLoaded = true;
    store.__zvmRoutesMtimeMs = stat.mtimeMs;
  } catch {
    if (!store.__zvmRoutesLoaded) {
      store.__zvmSemanticRoutes = cloneDefaultRoutes();
      store.__zvmExemplarCache = {};
      store.__zvmPipelineConfig = defaultPipelineConfig();
      store.__zvmRoutesLoaded = true;
      store.__zvmRoutesMtimeMs = 0;
    }
  }
}

function persistRoutesToDisk(): void {
  const dbPath = getRoutesDbFilePath();
  try {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    const tmpPath = `${dbPath}.${process.pid}.tmp`;
    const payload: PersistedRoutesPayload = {
      version: 2,
      routes: store.__zvmSemanticRoutes ?? cloneDefaultRoutes(),
      exemplarCache: store.__zvmExemplarCache ?? {},
      pipelineConfig: store.__zvmPipelineConfig ?? defaultPipelineConfig(),
    };
    fs.writeFileSync(tmpPath, JSON.stringify(payload), 'utf8');
    fs.renameSync(tmpPath, dbPath);
    const stat = fs.statSync(dbPath);
    store.__zvmRoutesMtimeMs = stat.mtimeMs;
    store.__zvmRoutesLoaded = true;
  } catch {
    // keep in-memory state if write fails
  }
}

export function getPipelineConfig(): RouterPipelineConfig {
  hydrateRoutesFromDiskIfNeeded();
  return mergePipelineConfig(store.__zvmPipelineConfig);
}

export function updatePipelineConfig(
  patch: Partial<{
    blocklist: Partial<BlocklistConfig>;
    enforcer: Partial<EnforcerConfig>;
    reranker: Partial<RerankerConfig>;
  }>
): RouterPipelineConfig {
  hydrateRoutesFromDiskIfNeeded();
  const current = getPipelineConfig();
  const next = mergePipelineConfig({
    blocklist: { ...current.blocklist, ...(patch.blocklist ?? {}) },
    enforcer: { ...current.enforcer, ...(patch.enforcer ?? {}) },
    reranker: { ...current.reranker, ...(patch.reranker ?? {}) },
  });
  store.__zvmPipelineConfig = next;
  persistRoutesToDisk();
  return next;
}

export function matchPatternRule(input: string, rawPattern: string): boolean {
  const pattern = rawPattern.trim();
  if (!pattern) return false;

  // Support /regex/flags syntax
  if (pattern.startsWith('/') && pattern.lastIndexOf('/') > 0) {
    const lastSlash = pattern.lastIndexOf('/');
    const body = pattern.slice(1, lastSlash);
    const flags = pattern.slice(lastSlash + 1) || 'i';
    try {
      const re = new RegExp(body, flags.includes('i') ? flags : `${flags}i`);
      return re.test(input);
    } catch {
      // fall back to literal substring if invalid regex
    }
  }

  return input.toLowerCase().includes(pattern.toLowerCase());
}

export async function evaluateBlocklist(params: {
  query: string;
  queryVector?: number[];
  model?: string;
  endpointUrl?: string;
  apiKey?: string | null;
  config: BlocklistConfig;
}): Promise<{
  blocked: boolean;
  reason?: string;
  matchedRule?: string;
}> {
  const { query, config } = params;
  if (!config.enabled) {
    return { blocked: false };
  }

  // 1. Pattern / Regex rules
  for (const rule of config.patterns) {
    if (matchPatternRule(query, rule)) {
      return {
        blocked: true,
        matchedRule: rule,
        reason: `Blocklist kuralı eşleşti: "${rule}"`,
      };
    }
  }

  // 2. Semantic block exemplars (keyword + vector when available)
  if (config.semanticExemplars.length > 0) {
    const kwScore = computeKeywordScore(
      query,
      config.semanticExemplars.join(' '),
      'blocklist'
    );

    let vecScore = 0;
    if (params.queryVector && params.queryVector.length > 0) {
      const model = resolveActiveNvidiaModel(
        params.model ?? DEFAULT_NVIDIA_EMBED_MODEL
      );
      const endpointUrl = normalizeEmbedEndpointUrl(params.endpointUrl);
      const cache = { ...(store.__zvmExemplarCache ?? {}) };
      const bKey = `__blocklist__::${model}::${endpointUrl}`;
      const hash = exemplarsHash(config.semanticExemplars);
      let vectors =
        cache[bKey]?.hash === hash ? cache[bKey].vectors : undefined;

      if (!vectors) {
        try {
          const res = await callNvidiaEmbeddingsApi({
            apiKey: params.apiKey,
            endpointUrl,
            model,
            inputs: config.semanticExemplars,
            inputType: 'passage',
            encodingFormat: 'float',
            truncate: 'END',
          });
          vectors = res.vectors;
          cache[bKey] = {
            model: res.usedModel,
            endpointUrl,
            hash,
            vectors,
            updatedAt: new Date().toISOString(),
          };
          store.__zvmExemplarCache = cache;
          persistRoutesToDisk();
        } catch {
          vectors = undefined;
        }
      }

      if (vectors && vectors.length > 0) {
        for (const v of vectors) {
          vecScore = Math.max(
            vecScore,
            cosineSimilarity(params.queryVector, v)
          );
        }
      }
    }

    const blockScore = vecScore > 0 ? 0.78 * vecScore + 0.22 * kwScore : kwScore;
    if (blockScore >= config.threshold) {
      return {
        blocked: true,
        matchedRule: `semantic:${(blockScore * 100).toFixed(1)}%`,
        reason: `Semantic Blocklist eşiği aşıldı (${(blockScore * 100).toFixed(1)}% >= ${(config.threshold * 100).toFixed(0)}%)`,
      };
    }
  }

  // 3. Optional external Blocklist HTTP service/port check
  if (config.externalEndpointUrl.trim()) {
    try {
      const res = await fetch(config.externalEndpointUrl.trim(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query }),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          blocked?: boolean;
          allow?: boolean;
          reason?: string;
          rule?: string;
        };
        if (data.blocked === true || data.allow === false) {
          return {
            blocked: true,
            matchedRule: data.rule || config.externalEndpointUrl.trim(),
            reason:
              data.reason ||
              `Harici Blocklist servisi tarafından engellendi (${config.externalEndpointUrl.trim()})`,
          };
        }
      }
    } catch {
      // Do not crash routing if optional external blocklist port is unreachable
    }
  }

  return { blocked: false };
}

export async function evaluateEnforcerPreRoute(params: {
  query: string;
  config: EnforcerConfig;
}): Promise<{
  forcedRoute?: string;
  forcedByRule?: string;
  externalDecision?: string;
}> {
  const { query, config } = params;
  if (!config.enabled) return {};

  for (const rule of config.forceRouteRules) {
    if (matchPatternRule(query, rule.pattern)) {
      return {
        forcedRoute: normalizeRouteName(rule.route),
        forcedByRule: rule.pattern,
      };
    }
  }

  if (config.externalEndpointUrl.trim()) {
    try {
      const res = await fetch(config.externalEndpointUrl.trim(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query }),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          route?: string;
          decision?: string;
        };
        if (data.route) {
          return {
            forcedRoute: normalizeRouteName(data.route),
            forcedByRule: `external:${config.externalEndpointUrl.trim()}`,
            externalDecision: data.decision ?? 'force-route',
          };
        }
        if (data.decision) {
          return { externalDecision: data.decision };
        }
      }
    } catch {
      // optional external enforcer unreachable -> continue
    }
  }

  return {};
}

function cacheKey(routeId: string, model: string, endpointUrl: string): string {
  return `${routeId}::${model}::${endpointUrl}`;
}

function exemplarsHash(exemplars: string[]): string {
  return computeContentHash(exemplars.join('\n---\n'));
}

export function getSemanticRoutes(): SemanticRoute[] {
  hydrateRoutesFromDiskIfNeeded();
  return (store.__zvmSemanticRoutes ?? cloneDefaultRoutes()).map((r) => ({
    ...r,
    exemplars: [...r.exemplars],
    keywords: r.keywords ? [...r.keywords] : [],
  }));
}

export function getRouteSyncStatus(params?: {
  model?: string;
  endpointUrl?: string;
}): {
  model: string;
  endpointUrl: string;
  syncedRouteIds: string[];
  totalRoutes: number;
} {
  hydrateRoutesFromDiskIfNeeded();
  const model = resolveActiveNvidiaModel(
    params?.model ?? DEFAULT_NVIDIA_EMBED_MODEL
  );
  const endpointUrl = normalizeEmbedEndpointUrl(params?.endpointUrl);
  const routes = store.__zvmSemanticRoutes ?? [];
  const cache = store.__zvmExemplarCache ?? {};
  const syncedRouteIds: string[] = [];

  for (const route of routes) {
    const entry = cache[cacheKey(route.id, model, endpointUrl)];
    if (
      entry &&
      entry.hash === exemplarsHash(route.exemplars) &&
      entry.vectors.length === route.exemplars.length
    ) {
      syncedRouteIds.push(route.id);
    }
  }

  return {
    model,
    endpointUrl,
    syncedRouteIds,
    totalRoutes: routes.length,
  };
}

export function upsertSemanticRoute(input: {
  id?: string;
  name: string;
  namespace?: string;
  description?: string;
  exemplars: string[];
  threshold?: number;
  macroCommand?: string;
  keywords?: string[];
}): SemanticRoute {
  hydrateRoutesFromDiskIfNeeded();
  const routes = [...(store.__zvmSemanticRoutes ?? cloneDefaultRoutes())];
  const cleanId = normalizeRouteName(input.id || input.namespace || input.name);
  const cleanNamespace = normalizeRouteName(input.namespace || cleanId);
  const cleanExemplars = input.exemplars
    .map((e) => e.trim())
    .filter((e) => e.length > 0);
  const cleanKeywords = (input.keywords ?? [])
    .map((k) => k.trim().toLowerCase())
    .filter((k) => k.length > 0);

  const thresholdNum = Number(input.threshold);
  const threshold = Number.isFinite(thresholdNum)
    ? Math.max(0.01, Math.min(0.99, thresholdNum))
    : 0.36;

  const nextRoute: SemanticRoute = {
    id: cleanId,
    name: input.name.trim() || cleanId,
    namespace: cleanNamespace,
    description: (input.description ?? '').trim(),
    exemplars:
      cleanExemplars.length > 0
        ? cleanExemplars
        : [input.name.trim() || cleanId],
    threshold,
    macroCommand: input.macroCommand?.trim() || undefined,
    keywords: cleanKeywords,
    updatedAt: new Date().toISOString(),
  };

  const existingIdx = routes.findIndex((r) => r.id === cleanId);
  if (existingIdx >= 0) {
    routes[existingIdx] = nextRoute;
  } else {
    routes.push(nextRoute);
  }

  store.__zvmSemanticRoutes = routes;
  persistRoutesToDisk();
  return nextRoute;
}

export function deleteSemanticRoute(routeId: string): SemanticRoute[] {
  hydrateRoutesFromDiskIfNeeded();
  const cleanId = normalizeRouteName(routeId);
  const routes = (store.__zvmSemanticRoutes ?? []).filter(
    (r) => r.id !== cleanId
  );
  store.__zvmSemanticRoutes =
    routes.length > 0 ? routes : cloneDefaultRoutes();
  persistRoutesToDisk();
  return getSemanticRoutes();
}

export function resetDefaultSemanticRoutes(): SemanticRoute[] {
  store.__zvmSemanticRoutes = cloneDefaultRoutes();
  store.__zvmExemplarCache = {};
  store.__zvmPipelineConfig = defaultPipelineConfig();
  persistRoutesToDisk();
  return getSemanticRoutes();
}

export function setRouteExemplarVectorsForTest(params: {
  routeId: string;
  model: string;
  endpointUrl?: string;
  vectors: number[][];
}): void {
  hydrateRoutesFromDiskIfNeeded();
  const routes = store.__zvmSemanticRoutes ?? [];
  const route = routes.find((r) => r.id === params.routeId);
  if (!route) return;
  const endpointUrl = normalizeEmbedEndpointUrl(params.endpointUrl);
  const cache = { ...(store.__zvmExemplarCache ?? {}) };
  cache[cacheKey(route.id, params.model, endpointUrl)] = {
    model: params.model,
    endpointUrl,
    hash: exemplarsHash(route.exemplars),
    vectors: params.vectors,
    updatedAt: new Date().toISOString(),
  };
  store.__zvmExemplarCache = cache;
  persistRoutesToDisk();
}

export async function syncRouteEmbeddings(params: {
  apiKey?: string | null;
  model?: string;
  endpointUrl?: string;
}): Promise<{
  syncedCount: number;
  cachedCount: number;
  totalTokens: number;
  model: string;
  endpointUrl: string;
}> {
  hydrateRoutesFromDiskIfNeeded();
  const routes = store.__zvmSemanticRoutes ?? [];
  const cache = { ...(store.__zvmExemplarCache ?? {}) };
  const model = resolveActiveNvidiaModel(
    params.model ?? DEFAULT_NVIDIA_EMBED_MODEL
  );
  const endpointUrl = normalizeEmbedEndpointUrl(params.endpointUrl);

  let syncedCount = 0;
  let cachedCount = 0;
  let totalTokens = 0;

  for (const route of routes) {
    if (route.exemplars.length === 0) continue;
    const key = cacheKey(route.id, model, endpointUrl);
    const currentHash = exemplarsHash(route.exemplars);
    const existing = cache[key];
    if (
      existing &&
      existing.hash === currentHash &&
      existing.vectors.length === route.exemplars.length
    ) {
      cachedCount += 1;
      continue;
    }

    const res = await callNvidiaEmbeddingsApi({
      apiKey: params.apiKey,
      endpointUrl,
      model,
      inputs: route.exemplars,
      inputType: 'passage',
      encodingFormat: 'float',
      truncate: 'END',
    });

    totalTokens += res.totalTokens ?? 0;
    cache[key] = {
      model: res.usedModel,
      endpointUrl,
      hash: currentHash,
      vectors: res.vectors,
      updatedAt: new Date().toISOString(),
    };
    syncedCount += 1;
  }

  store.__zvmExemplarCache = cache;
  persistRoutesToDisk();

  return {
    syncedCount,
    cachedCount,
    totalTokens,
    model,
    endpointUrl,
  };
}

function averageVectors(vectors: number[][]): number[] {
  if (vectors.length === 0) return [];
  const dims = vectors[0]?.length ?? 0;
  if (dims === 0) return [];
  const acc = new Array<number>(dims).fill(0);
  let validCount = 0;
  for (const vec of vectors) {
    if (vec.length !== dims) continue;
    validCount += 1;
    for (let i = 0; i < dims; i++) {
      acc[i] += vec[i];
    }
  }
  if (validCount === 0) return [];
  return acc.map((v) => v / validCount);
}

export function classifyQueryRoute(params: {
  query: string;
  queryVector?: number[];
  model?: string;
  endpointUrl?: string;
  thresholdOverride?: number;
}): {
  selectedRoute: string;
  selectedRouteName: string;
  routeScore: number;
  thresholdUsed: number;
  fallbackUsed: boolean;
  macroCommand?: string;
  allRouteScores: RouteScore[];
} {
  hydrateRoutesFromDiskIfNeeded();
  const routes = store.__zvmSemanticRoutes ?? cloneDefaultRoutes();
  const cache = store.__zvmExemplarCache ?? {};
  const model = resolveActiveNvidiaModel(
    params.model ?? DEFAULT_NVIDIA_EMBED_MODEL
  );
  const endpointUrl = normalizeEmbedEndpointUrl(params.endpointUrl);
  const queryVec = params.queryVector ?? [];
  const hasQueryVec = queryVec.length > 0;
  const queryLower = params.query.trim().toLowerCase();

  const scores: RouteScore[] = routes.map((route) => {
    const key = cacheKey(route.id, model, endpointUrl);
    const entry = cache[key];
    const validVectors =
      entry && entry.hash === exemplarsHash(route.exemplars)
        ? entry.vectors
        : [];

    let maxSim = 0;
    let bestIdx = -1;
    if (hasQueryVec && validVectors.length > 0) {
      validVectors.forEach((vec, idx) => {
        const sim = Math.max(0, cosineSimilarity(queryVec, vec));
        if (sim > maxSim) {
          maxSim = sim;
          bestIdx = idx;
        }
      });
    }

    const centroid =
      hasQueryVec && validVectors.length > 0
        ? averageVectors(validVectors)
        : [];
    const centroidSim =
      centroid.length > 0
        ? Math.max(0, cosineSimilarity(queryVec, centroid))
        : 0;
    const vectorScore =
      validVectors.length > 0 && hasQueryVec
        ? 0.78 * maxSim + 0.22 * centroidSim
        : 0;

    const keywordCorpus = [
      route.name,
      route.description,
      ...(route.keywords ?? []),
      ...route.exemplars,
    ].join(' ');
    let keywordScore = computeKeywordScore(
      queryLower,
      keywordCorpus,
      route.namespace
    );

    const exactKeywords = (route.keywords ?? []).filter(
      (kw) => kw.length >= 2 && queryLower.includes(kw.toLowerCase())
    );
    if (exactKeywords.length > 0) {
      keywordScore = Math.min(
        1,
        Math.max(keywordScore, 0.55 + exactKeywords.length * 0.15)
      );
    }

    const combined =
      vectorScore > 0
        ? 0.72 * vectorScore + 0.28 * keywordScore
        : keywordScore;

    const threshold =
      typeof params.thresholdOverride === 'number' &&
      Number.isFinite(params.thresholdOverride)
        ? Math.max(0.01, Math.min(0.99, params.thresholdOverride))
        : route.threshold;

    const scoreRounded = Number(combined.toFixed(4));

    return {
      routeId: route.id,
      name: route.name,
      namespace: route.namespace,
      score: scoreRounded,
      vectorScore: Number(vectorScore.toFixed(4)),
      keywordScore: Number(keywordScore.toFixed(4)),
      threshold,
      matched: scoreRounded >= threshold,
      bestExemplar: bestIdx >= 0 ? route.exemplars[bestIdx] : undefined,
      macroCommand: route.macroCommand,
    };
  });

  scores.sort((a, b) => b.score - a.score);
  const top = scores[0];

  if (!top || top.score < top.threshold) {
    return {
      selectedRoute: 'general',
      selectedRouteName: 'Genel / Tüm İndeks',
      routeScore: top?.score ?? 0,
      thresholdUsed: top?.threshold ?? 0.35,
      fallbackUsed: true,
      allRouteScores: scores,
    };
  }

  return {
    selectedRoute: top.namespace,
    selectedRouteName: top.name,
    routeScore: top.score,
    thresholdUsed: top.threshold,
    fallbackUsed: false,
    macroCommand: top.macroCommand,
    allRouteScores: scores,
  };
}

export function buildRagContextBlock(
  matches: NvidiaEmbedMatch[],
  selectedRoute: string,
  maxContextChars = 0
): { contextBlock: string; truncated: boolean } {
  if (matches.length === 0) return { contextBlock: '', truncated: false };
  const header = `[Semantic Route: ${selectedRoute} · ${matches.length} eşleşme]`;
  const sections = matches.map((m, i) => {
    const loc = m.path ? `${m.path} (#${m.index + 1})` : `Blok #${m.index + 1}`;
    const scorePct = `${(m.score * 100).toFixed(1)}%`;
    return `--- [${i + 1}] ${loc} [${m.route ?? selectedRoute} · ${scorePct}] ---\n${m.text}`;
  });
  const full = `${header}\n${sections.join('\n\n')}`;
  if (maxContextChars > 0 && full.length > maxContextChars) {
    return {
      contextBlock: `${full.slice(0, maxContextChars)}\n...[enforcer maxContextChars=${maxContextChars}]`,
      truncated: true,
    };
  }
  return { contextBlock: full, truncated: false };
}

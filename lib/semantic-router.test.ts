import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  clearVectorIndex,
  getVectorChunks,
  getVectorIndexStats,
  searchVectorIndex,
  setVectorDbPathForTest,
  updateVectorIndex,
} from './vector-index.ts';
import {
  buildRagContextBlock,
  classifyQueryRoute,
  deleteSemanticRoute,
  evaluateBlocklist,
  evaluateEnforcerPreRoute,
  getPipelineConfig,
  getSemanticRoutes,
  resetDefaultSemanticRoutes,
  setRouteExemplarVectorsForTest,
  setRoutesDbPathForTest,
  updatePipelineConfig,
  upsertSemanticRoute,
} from './semantic-router.ts';
import { localRrfRerank } from './reranker.ts';

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'zvm-rag-test-'));
}

test('vector index persists chunks to disk, reloads across cache reset, and supports hybrid route-scoped search', () => {
  const tmpDir = makeTempDir();
  const dbPath = path.join(tmpDir, 'rag-db.json');
  try {
    setVectorDbPathForTest(dbPath);
    clearVectorIndex();

    const stats = updateVectorIndex({
      mode: 'replace',
      rootPath: '/etc/network',
      model: 'nvidia/nemotron-3.5-embed-1b',
      route: 'network_mesh',
      chunks: [
        {
          id: 'n1',
          path: '/etc/network/bat0.conf',
          chunkIndex: 0,
          text: 'bat0 batman-adv mesh interface mtu 1532 gw_mode client',
          vector: [0.9, 0.1, 0],
        },
        {
          id: 'n2',
          path: '/etc/network/wlan0.conf',
          chunkIndex: 0,
          text: 'wlan0 wpa_supplicant dhcp client channel 36',
          vector: [0.2, 0.9, 0],
        },
      ],
    });

    assert.equal(stats.chunkCount, 2);
    assert.equal(stats.routes?.network_mesh, 2);

    updateVectorIndex({
      mode: 'append',
      rootPath: '/usr/local/sbin',
      model: 'nvidia/nemotron-3.5-embed-1b',
      route: 'a8_ui',
      chunks: [
        {
          id: 'a1',
          path: '/usr/local/sbin/a8-nav',
          chunkIndex: 0,
          text: 'a8-nav header wifi status and clock redraw on volume press',
          vector: [0, 0.1, 0.95],
        },
      ],
    });

    setVectorDbPathForTest(dbPath);
    const reloadedStats = getVectorIndexStats();
    assert.equal(reloadedStats.chunkCount, 3);
    assert.equal(reloadedStats.routes?.network_mesh, 2);
    assert.equal(reloadedStats.routes?.a8_ui, 1);

    const meshHits = searchVectorIndex({
      queryVector: [0.85, 0.15, 0],
      queryText: 'bat0 batman mesh mtu',
      route: 'network_mesh',
      topK: 5,
    });
    assert.equal(meshHits.length, 2);
    assert.equal(meshHits[0].path, '/etc/network/bat0.conf');
    assert.equal(meshHits[0].route, 'network_mesh');
    assert.equal(meshHits[0].matchType, 'hybrid');

    const keywordHits = searchVectorIndex({
      queryText: 'a8-nav volume clock',
      route: 'a8_ui',
      topK: 0,
    });
    assert.equal(keywordHits.length, 1);
    assert.equal(keywordHits[0].matchType, 'keyword');
    assert.equal(getVectorChunks('a8_ui').length, 1);
  } finally {
    setVectorDbPathForTest(null);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('semantic router classifies queries using exemplar vectors and keyword boosts with threshold fallback', () => {
  const tmpDir = makeTempDir();
  const routesPath = path.join(tmpDir, 'routes-db.json');
  try {
    setRoutesDbPathForTest(routesPath);
    const defaults = resetDefaultSemanticRoutes();
    assert.equal(defaults.length >= 4, true);

    setRouteExemplarVectorsForTest({
      routeId: 'a8_ui',
      model: 'nvidia/nemotron-3.5-embed-1b',
      vectors: [
        [1, 0, 0, 0],
        [0.95, 0.05, 0, 0],
        [0.9, 0.1, 0, 0],
        [0.92, 0, 0.08, 0],
      ],
    });
    setRouteExemplarVectorsForTest({
      routeId: 'network_mesh',
      model: 'nvidia/nemotron-3.5-embed-1b',
      vectors: [
        [0, 1, 0, 0],
        [0.05, 0.95, 0, 0],
        [0, 0.9, 0.1, 0],
        [0.1, 0.9, 0, 0],
      ],
    });

    const a8Match = classifyQueryRoute({
      query: 'a8-nav header wifi saat durumunu güncelle',
      queryVector: [0.96, 0.04, 0, 0],
      model: 'nvidia/nemotron-3.5-embed-1b',
    });
    assert.equal(a8Match.selectedRoute, 'a8_ui');
    assert.equal(a8Match.fallbackUsed, false);
    assert.equal(Boolean(a8Match.macroCommand), true);

    const meshMatch = classifyQueryRoute({
      query: 'bat0 batman-adv komşuları neden düşüyor',
      queryVector: [0.02, 0.98, 0, 0],
      model: 'nvidia/nemotron-3.5-embed-1b',
    });
    assert.equal(meshMatch.selectedRoute, 'network_mesh');
    assert.equal(meshMatch.fallbackUsed, false);

    const fallbackMatch = classifyQueryRoute({
      query: 'unrelated random topic about cooking pasta',
      queryVector: [0, 0, 0, 1],
      model: 'nvidia/nemotron-3.5-embed-1b',
      thresholdOverride: 0.9,
    });
    assert.equal(fallbackMatch.selectedRoute, 'general');
    assert.equal(fallbackMatch.fallbackUsed, true);

    const saved = upsertSemanticRoute({
      name: 'FastAPI Micro',
      namespace: 'fastapi_micro',
      description: 'Standalone Python FastAPI RAG service',
      exemplars: ['uvicorn fastapi v1 embeddings endpoint'],
      keywords: ['uvicorn', 'fastapi'],
      threshold: 0.35,
      macroCommand: 'ps -ef | grep uvicorn',
    });
    assert.equal(saved.id, 'fastapi_micro');

    setRoutesDbPathForTest(routesPath);
    const reloadedRoutes = getSemanticRoutes();
    assert.equal(
      reloadedRoutes.some((r) => r.namespace === 'fastapi_micro'),
      true
    );

    const afterDelete = deleteSemanticRoute('fastapi_micro');
    assert.equal(
      afterDelete.some((r) => r.namespace === 'fastapi_micro'),
      false
    );

    const ctx = buildRagContextBlock(
      [
        {
          index: 0,
          path: '/etc/bat0',
          route: 'network_mesh',
          text: 'bat0 gw_mode client',
          score: 0.88,
        },
      ],
      'network_mesh'
    );
    assert.equal(ctx.truncated, false);
    assert.equal(ctx.contextBlock.includes('Semantic Route: network_mesh'), true);
    assert.equal(ctx.contextBlock.includes('/etc/bat0'), true);

    const truncatedCtx = buildRagContextBlock(
      [
        {
          index: 0,
          path: '/etc/bat0',
          route: 'network_mesh',
          text: 'bat0 gw_mode client '.repeat(20),
          score: 0.88,
        },
      ],
      'network_mesh',
      45
    );
    assert.equal(truncatedCtx.truncated, true);
    assert.equal(truncatedCtx.contextBlock.includes('maxContextChars=45'), true);
  } finally {
    setRoutesDbPathForTest(null);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('pipeline config persists and blocklist, enforcer, and local RRF reranker behave as configured', async () => {
  const tmpDir = makeTempDir();
  const routesPath = path.join(tmpDir, 'pipeline-db.json');
  try {
    setRoutesDbPathForTest(routesPath);
    resetDefaultSemanticRoutes();

    const initial = getPipelineConfig();
    assert.equal(initial.blocklist.enabled, false);
    assert.equal(initial.enforcer.commandPolicy, 'allow');
    assert.equal(initial.reranker.mode, 'local-rrf');

    const updated = updatePipelineConfig({
      blocklist: {
        enabled: true,
        patterns: ['/rm\\s+-rf/i', 'drop table'],
      },
      enforcer: {
        enabled: true,
        strictNamespace: true,
        commandPolicy: 'confirm',
        maxContextChars: 1200,
        forceRouteRules: [{ pattern: '/bat0|wlan0/i', route: 'network_mesh' }],
      },
      reranker: {
        enabled: true,
        mode: 'local-rrf',
        topN: 12,
      },
    });

    assert.equal(updated.blocklist.enabled, true);
    assert.equal(updated.enforcer.strictNamespace, true);
    assert.equal(updated.enforcer.commandPolicy, 'confirm');

    setRoutesDbPathForTest(routesPath);
    const reloaded = getPipelineConfig();
    assert.equal(reloaded.blocklist.patterns.length, 2);
    assert.equal(reloaded.enforcer.maxContextChars, 1200);
    assert.equal(reloaded.reranker.topN, 12);

    const blockedRes = await evaluateBlocklist({
      query: 'please run rm -rf /tmp/test',
      config: reloaded.blocklist,
    });
    assert.equal(blockedRes.blocked, true);

    const allowedRes = await evaluateBlocklist({
      query: 'check bat0 neighbor status',
      config: reloaded.blocklist,
    });
    assert.equal(allowedRes.blocked, false);

    const forced = await evaluateEnforcerPreRoute({
      query: 'inspect wlan0 dhcp lease',
      config: reloaded.enforcer,
    });
    assert.equal(forced.forcedRoute, 'network_mesh');

    const reranked = localRrfRerank(
      'bat0 gw_mode client',
      [
        {
          index: 0,
          path: '/etc/wlan0',
          text: 'wlan0 dhcp lease renewal',
          score: 0.72,
          keywordScore: 0.1,
        },
        {
          index: 1,
          path: '/etc/bat0',
          text: 'bat0 gw_mode client mtu 1532',
          score: 0.65,
          keywordScore: 0.9,
        },
      ],
      2
    );
    assert.equal(reranked[0].path, '/etc/bat0');
    assert.equal(typeof reranked[0].rerankScore, 'number');
  } finally {
    setRoutesDbPathForTest(null);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

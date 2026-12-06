import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildNvidiaEmbedPayload,
  chunkTerminalLines,
  cosineSimilarity,
  isAllowedNvidiaModel,
  resolveActiveNvidiaModel,
  vectorNorm,
} from './embeddings';

test('isAllowedNvidiaModel accepts custom model IDs without restrictions and resolveActiveNvidiaModel upgrades EOL IDs', () => {
  assert.equal(isAllowedNvidiaModel('nvidia/nemotron-3.5-embed-1b'), true);
  assert.equal(isAllowedNvidiaModel('nvidia/nemotron-3.5-embed-8b'), true);
  assert.equal(isAllowedNvidiaModel('custom/my-embed-model'), true);
  assert.equal(isAllowedNvidiaModel(''), false);
  assert.equal(
    resolveActiveNvidiaModel('nvidia/llama-3.2-nv-embedqa-1b-v2'),
    'nvidia/nemotron-3.5-embed-1b'
  );
  assert.equal(
    resolveActiveNvidiaModel('baai/bge-m3'),
    'nvidia/nemotron-3.5-embed-1b'
  );
});

test('buildNvidiaEmbedPayload includes input_type only for asymmetric retrieval models', () => {
  const bge = buildNvidiaEmbedPayload({
    model: 'baai/bge-m3',
    inputs: ['wlan0 status'],
    inputType: 'query',
  });
  assert.equal('input_type' in bge, false);
  assert.equal(bge.model, 'baai/bge-m3');

  const nv = buildNvidiaEmbedPayload({
    model: 'nvidia/nemotron-3.5-embed-1b',
    inputs: ['wlan0 status'],
    inputType: 'passage',
  });
  assert.equal(nv.input_type, 'passage');
  assert.equal(nv.model, 'nvidia/nemotron-3.5-embed-1b');
});

test('cosineSimilarity and vectorNorm compute accurate metrics', () => {
  assert.equal(Math.round(cosineSimilarity([1, 0], [1, 0]) * 1000), 1000);
  assert.equal(Math.round(cosineSimilarity([1, 0], [0, 1]) * 1000), 0);
  assert.equal(vectorNorm([3, 4]), 5);
});

import {
  clearRuntimeNvidiaKey,
  getEffectiveNvidiaKey,
  parseNvidiaKeyProbeBuffer,
  redactNvidiaSecretOutput,
  setRuntimeNvidiaKey,
} from './nvidia-key-store';

test('chunkTerminalLines groups non-empty lines cleanly', () => {
  const chunks = chunkTerminalLines('a\n\nb\nc\nd\ne', 2);
  assert.deepEqual(chunks, ['a\nb', 'c\nd', 'e']);
});

test('parseNvidiaKeyProbeBuffer ignores echoed %s and extracts ramdisk key', () => {
  const echoed =
    "printf '\\r\\n__NVK_B__%s__NVK_E__\\r\\n' \"$__k\"\r\n\x1b[32m__NVK_B__nvapi-TestAbCdEfGhIjKlMnOpQrStUvWxYz1234__NVK_E__\x1b[0m\r\njackpotlte:/# ";
  const parsed = parseNvidiaKeyProbeBuffer(echoed);
  assert.equal(parsed.done, true);
  assert.equal(parsed.key, 'nvapi-TestAbCdEfGhIjKlMnOpQrStUvWxYz1234');

  const emptyOut =
    "printf '\\r\\n__NVK_B__%s__NVK_E__\\r\\n' \"$__k\"\r\n__NVK_B____NVK_E__\r\n";
  const emptyParsed = parseNvidiaKeyProbeBuffer(emptyOut);
  assert.equal(emptyParsed.done, true);
  assert.equal(emptyParsed.key, null);
});

test('redactNvidiaSecretOutput masks nvapi tokens and markers', () => {
  const safe = redactNvidiaSecretOutput(
    '__NVK_B__nvapi-1234567890abcdef1234__NVK_E__ ok nvapi-1234567890abcdef1234'
  );
  assert.equal(safe.includes('nvapi-1234567890'), false);
});

test('runtime NVIDIA key store saves and clears key cleanly', () => {
  clearRuntimeNvidiaKey();
  assert.equal(setRuntimeNvidiaKey('nvapi-validKeyToken_12345678'), true);
  assert.equal(getEffectiveNvidiaKey().source, 'ramdisk');
  assert.equal(
    getEffectiveNvidiaKey().apiKey,
    'nvapi-validKeyToken_12345678'
  );
  clearRuntimeNvidiaKey();
});

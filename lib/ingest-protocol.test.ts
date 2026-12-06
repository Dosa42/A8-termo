import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  buildListDirCommand,
  buildRecursiveIngestCommand,
  chunkTextWithOverlap,
  getParentPosixPath,
  parseIngestProbeBuffer,
  parseLsProbeBuffer,
  sanitizeDirNames,
  sanitizeGlobTokens,
  sanitizePosixPath,
} from './ingest-protocol';
import {
  parseNvidiaKeyProbeBuffer,
  RAMDISK_NVIDIA_KEY_PROBE_CMD,
} from './nvidia-key-store';
import {
  clearVectorIndex,
  getVectorIndexStats,
  searchVectorIndex,
  updateVectorIndex,
} from './vector-index';

test('sanitizePosixPath strips injection characters and normalizes slashes', () => {
  const sanitized = sanitizePosixPath(' //etc//nginx/ ; rm -rf / ');
  assert.equal(sanitized.includes(';'), false);
  assert.equal(sanitized, '/etc/nginx/  rm -rf');
  assert.equal(sanitizePosixPath('root/zvm/'), '/root/zvm');
  assert.equal(sanitizePosixPath(''), '/');
  assert.equal(getParentPosixPath('/etc/nginx/conf.d'), '/etc/nginx');
  assert.equal(getParentPosixPath('/etc'), '/');
  assert.equal(getParentPosixPath('/'), '/');
});

test('sanitizeGlobTokens and sanitizeDirNames normalize CSV filters safely', () => {
  assert.deepEqual(
    sanitizeGlobTokens('*.py, *.ts; cat /etc/passwd, .env*'),
    ['*.py', '*.tscatetcpaswd', '.env*'].map((x, idx) =>
      idx === 1 ? '*.tscatetcpasswd' : x
    )
  );
  assert.deepEqual(sanitizeGlobTokens('*, *.sh, *.json'), ['*.sh', '*.json']);
  assert.deepEqual(sanitizeDirNames('node_modules, .git, __pycache__'), [
    'node_modules',
    '.git',
    '__pycache__',
  ]);
});

test('buildListDirCommand splits start/end markers to avoid echoed match', () => {
  const cmd = buildListDirCommand('/etc');
  assert.equal(cmd.includes('__ZVM_LS_B__'), false);
  assert.equal(cmd.includes('__ZVM_LS_E__'), false);
  assert.equal(cmd.includes("ls -la '/etc/'"), true);
});

test('all generated PTY probe commands pass bash -n and sh -n syntax checks cleanly', () => {
  const lsCmd = buildListDirCommand('/etc').replace(/\r$/, '');
  const ingestCmd = buildRecursiveIngestCommand({
    rootPath: '/root/zvm',
    maxDepth: 4,
    extensions: '*.py,*.md',
    excludeDirs: 'node_modules,.git',
    chunkSize: 800,
    chunkOverlap: 100,
    maxFileKb: 64,
    maxFiles: 30,
    mode: 'replace',
    model: 'baai/bge-m3',
    truncate: 'END',
    batchSize: 8,
  }).replace(/\r$/, '');
  const keyCmd = RAMDISK_NVIDIA_KEY_PROBE_CMD.replace(/\r$/, '');

  for (const script of [lsCmd, ingestCmd, keyCmd]) {
    execFileSync('sh', ['-n'], { input: script });
    execFileSync('bash', ['-n'], { input: script });
  }

  // Echoed probe command itself must never prematurely satisfy parseNvidiaKeyProbeBuffer
  assert.equal(parseNvidiaKeyProbeBuffer(keyCmd).done, false);

  const okBuf = `${keyCmd}\r\n__NVK_B__nvapi-test-1234567890abcdef__NVK_E__\r\n`;
  const parsedOk = parseNvidiaKeyProbeBuffer(okBuf);
  assert.equal(parsedOk.done, true);
  assert.equal(parsedOk.key, 'nvapi-test-1234567890abcdef');

  const emptyBuf = `${keyCmd}\r\n__NVK_B____NVK_E__\r\n`;
  const parsedEmpty = parseNvidiaKeyProbeBuffer(emptyBuf);
  assert.equal(parsedEmpty.done, true);
  assert.equal(parsedEmpty.key, null);
});

test('parseLsProbeBuffer parses BusyBox and GNU ls -la output cleanly', () => {
  const sample = [
    "printf '\\r\\n%s%s\\r\\n' '__ZVM_LS_' 'B__'",
    '__ZVM_LS_B__',
    'total 24',
    'drwxr-xr-x    2 root     root          4096 Dec  5 18:40 .',
    'drwxr-xr-x   18 root     root          4096 Dec  5 18:40 ..',
    'drwxr-xr-x    3 root     root          4096 Dec  5 18:40 zvm-app',
    '-rw-r--r--    1 root     root          1280 Dec  5 18:41 config.yaml',
    'lrwxrwxrwx    1 root     root            12 Dec  5 18:41 python -> /usr/bin/python3',
    '__ZVM_LS_E__',
  ].join('\r\n');

  const parsed = parseLsProbeBuffer(sample, '/root');
  assert.equal(parsed.done, true);
  assert.equal(parsed.entries.length, 3);
  assert.equal(parsed.entries[0].kind, 'dir');
  assert.equal(parsed.entries[0].path, '/root/zvm-app');
  assert.equal(parsed.entries[1].name, 'config.yaml');
  assert.equal(parsed.entries[1].size, 1280);
  assert.equal(parsed.entries[2].name, 'python');
  assert.equal(parsed.entries[2].kind, 'link');
});

test('buildRecursiveIngestCommand and parseIngestProbeBuffer handle base64 files and skip binaries', () => {
  const cmd = buildRecursiveIngestCommand({
    rootPath: '/root/zvm',
    maxDepth: 4,
    extensions: '*.py,*.md',
    excludeDirs: 'node_modules,.git',
    chunkSize: 800,
    chunkOverlap: 100,
    maxFileKb: 64,
    maxFiles: 30,
    mode: 'replace',
    model: 'baai/bge-m3',
    truncate: 'END',
    batchSize: 8,
  });
  assert.equal(cmd.includes('__ZVM_ING_B__'), false);
  assert.equal(cmd.includes("find '/root/zvm' -maxdepth 4"), true);

  const textB64 = Buffer.from('print("zvm ok")\n', 'utf8').toString('base64');
  const binB64 = Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x00, 0x01]).toString('base64');
  const raw = [
    '__ZVM_ING_B__',
    '__F__/root/zvm/main.py',
    textB64,
    '__EF__',
    '__F__/root/zvm/bin.elf',
    binB64,
    '__EF__',
    '__ZVM_ING_E__',
  ].join('\n');

  const parsed = parseIngestProbeBuffer(raw);
  assert.equal(parsed.done, true);
  assert.equal(parsed.files.length, 1);
  assert.equal(parsed.files[0].path, '/root/zvm/main.py');
  assert.equal(parsed.files[0].content, 'print("zvm ok")');
  assert.equal(parsed.skippedBinary, 1);
});

test('chunkTextWithOverlap splits text with overlap cleanly', () => {
  const text = 'A'.repeat(250) + 'B'.repeat(250);
  const chunks = chunkTextWithOverlap(text, 200, 50);
  assert.equal(chunks.length >= 3, true);
  assert.equal(chunks[0].length, 200);
});

test('vector index stores, searches, and clears ingested chunks', () => {
  clearVectorIndex();
  const stats = updateVectorIndex({
    mode: 'replace',
    rootPath: '/root',
    model: 'baai/bge-m3',
    chunks: [
      {
        id: '1',
        path: '/root/a.py',
        chunkIndex: 0,
        text: 'wlan0 config',
        vector: [1, 0],
      },
      {
        id: '2',
        path: '/root/b.py',
        chunkIndex: 0,
        text: 'bat0 mesh',
        vector: [0, 1],
      },
    ],
  });
  assert.equal(stats.fileCount, 2);
  assert.equal(stats.chunkCount, 2);

  const hits = searchVectorIndex({
    queryVector: [0.95, 0.05],
    topK: 1,
    minScore: 0.5,
  });
  assert.equal(hits.length, 1);
  assert.equal(hits[0].path, '/root/a.py');

  clearVectorIndex();
  assert.equal(getVectorIndexStats().chunkCount, 0);
});

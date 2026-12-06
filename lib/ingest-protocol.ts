import { stripAnsiAndTail } from './pty-protocol.ts';
import type { FsEntry, IngestOptions } from './types.ts';

export function sanitizePosixPath(rawPath: string): string {
  const stripped = rawPath
    .trim()
    .replace(/[\x00-\x1f\x7f'"`$;&|<>()*?!\\]/g, '')
    .replace(/\/+/g, '/')
    .trim();
  if (!stripped || stripped === '.') return '/';
  const withoutTrailing =
    stripped.length > 1 && stripped.endsWith('/')
      ? stripped.slice(0, -1).trim()
      : stripped;
  if (!withoutTrailing) return '/';
  return withoutTrailing.startsWith('/')
    ? withoutTrailing
    : `/${withoutTrailing}`;
}

export function getParentPosixPath(rawPath: string): string {
  const safe = sanitizePosixPath(rawPath);
  if (safe === '/') return '/';
  const idx = safe.lastIndexOf('/');
  if (idx <= 0) return '/';
  return safe.slice(0, idx);
}

export function sanitizeBoundedInt(
  value: unknown,
  min: number,
  max: number,
  fallback: number
): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.round(num)));
}

export function sanitizeGlobTokens(csv: string): string[] {
  return csv
    .split(',')
    .map((item) => item.trim().replace(/[^A-Za-z0-9._*-]/g, ''))
    .filter((item) => item.length > 0 && item !== '*');
}

export function sanitizeDirNames(csv: string): string[] {
  return csv
    .split(',')
    .map((item) => item.trim().replace(/[^A-Za-z0-9._-]/g, ''))
    .filter((item) => item.length > 0);
}

function shellSingleQuote(val: string): string {
  return `'${val.replace(/'/g, "'\\''")}'`;
}

export function buildListDirCommand(rawPath: string): string {
  const safePath = sanitizePosixPath(rawPath);
  const targetWithSlash = safePath === '/' ? '/' : `${safePath}/`;
  return (
    `printf '\\r\\n%s%s\\r\\n' '__ZVM_LS_' 'B__'; ` +
    `ls -la ${shellSingleQuote(targetWithSlash)} 2>/dev/null || ls -la ${shellSingleQuote(safePath)} 2>/dev/null; ` +
    `printf '\\r\\n%s%s\\r\\n' '__ZVM_LS_' 'E__'\r`
  );
}

export function parseLsProbeBuffer(
  rawBuffer: string,
  basePath: string
): { done: boolean; entries: FsEntry[] } {
  const clean = stripAnsiAndTail(rawBuffer, 500);
  const startMarker = '__ZVM_LS_' + 'B__';
  const endMarker = '__ZVM_LS_' + 'E__';
  const startIdx = clean.lastIndexOf(startMarker);
  if (startIdx === -1) return { done: false, entries: [] };
  const endIdx = clean.indexOf(endMarker, startIdx + startMarker.length);
  if (endIdx === -1) return { done: false, entries: [] };

  const body = clean.slice(startIdx + startMarker.length, endIdx);
  const safeBase = sanitizePosixPath(basePath);
  const lines = body.split('\n');
  const entries: FsEntry[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('total ')) continue;

    // Matches BusyBox / GNU `ls -la` rows (numeric or named user/group, MMM DD HH:MM/YYYY or ISO date)
    const match = trimmed.match(
      /^([dlcbps-][rwxstST-]{9}[.+@]?)\s+\d+\s+\S+\s+\S+\s+(\d+)\s+(?:\S+\s+\S+\s+\S+|\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2})\s+(.+)$/
    );
    if (!match) continue;

    const permissions = match[1];
    const size = Number(match[2]) || 0;
    let rawName = match[3].trim();
    if (permissions.startsWith('l') && rawName.includes(' -> ')) {
      rawName = rawName.split(' -> ')[0].trim();
    }
    if (!rawName || rawName === '.' || rawName === '..') continue;

    const kind: FsEntry['kind'] = permissions.startsWith('d')
      ? 'dir'
      : permissions.startsWith('l')
        ? 'link'
        : 'file';

    const fullPath =
      safeBase === '/' ? `/${rawName}` : `${safeBase}/${rawName}`;

    entries.push({
      name: rawName,
      path: fullPath,
      kind,
      size,
      permissions,
    });
  }

  entries.sort((a, b) => {
    if (a.kind === 'dir' && b.kind !== 'dir') return -1;
    if (a.kind !== 'dir' && b.kind === 'dir') return 1;
    return a.name.localeCompare(b.name);
  });

  return { done: true, entries };
}

export function buildRecursiveIngestCommand(opts: IngestOptions): string {
  const safePath = sanitizePosixPath(opts.rootPath);
  const maxDepth = sanitizeBoundedInt(opts.maxDepth, 1, 100, 4);
  const maxKb = sanitizeBoundedInt(opts.maxFileKb, 1, 65536, 64);
  const maxFiles = sanitizeBoundedInt(opts.maxFiles, 1, 50000, 50);

  const globs = sanitizeGlobTokens(opts.extensions);
  const excludes = sanitizeDirNames(opts.excludeDirs);

  const pruneExpr =
    excludes.length > 0
      ? `\\( ${excludes.map((dir) => `-path '*/${dir}' -o -path '/${dir}'`).join(' -o ')} \\) -prune -o `
      : '';

  const nameExpr =
    globs.length > 0
      ? `\\( ${globs.map((g) => `-name ${shellSingleQuote(g)}`).join(' -o ')} \\)`
      : '';

  return (
    `printf '\\r\\n%s%s\\r\\n' '__ZVM_ING_' 'B__'; ` +
    `find ${shellSingleQuote(safePath)} -maxdepth ${maxDepth} ${pruneExpr}` +
    `-type f -size -${maxKb}k ${nameExpr} -print 2>/dev/null | head -n ${maxFiles} | ` +
    `while IFS= read -r __f; do ` +
    `printf '%s%s\\n' '__F_' "_$__f"; ` +
    `base64 < "$__f" 2>/dev/null | tr -d '\\r\\n'; ` +
    `printf '\\n%s%s\\n' '__E' 'F__'; ` +
    `done; ` +
    `printf '\\r\\n%s%s\\r\\n' '__ZVM_ING_' 'E__'\r`
  );
}

export interface IngestedHostFile {
  path: string;
  content: string;
}

export function parseIngestProbeBuffer(rawBuffer: string): {
  done: boolean;
  files: IngestedHostFile[];
  skippedBinary: number;
} {
  const clean = stripAnsiAndTail(rawBuffer, 40000);
  const startMarker = '__ZVM_ING_' + 'B__';
  const endMarker = '__ZVM_ING_' + 'E__';
  const startIdx = clean.lastIndexOf(startMarker);
  if (startIdx === -1) return { done: false, files: [], skippedBinary: 0 };
  const endIdx = clean.indexOf(endMarker, startIdx + startMarker.length);
  if (endIdx === -1) return { done: false, files: [], skippedBinary: 0 };

  const body = clean.slice(startIdx + startMarker.length, endIdx);
  const files: IngestedHostFile[] = [];
  let skippedBinary = 0;

  const blockRegex = /__F__([^\n]+)\n([\s\S]*?)\n__EF__/g;
  let match: RegExpExecArray | null;
  while ((match = blockRegex.exec(body)) !== null) {
    const filePath = match[1].trim();
    const b64 = match[2].replace(/\s+/g, '');
    if (!filePath || !b64) continue;

    try {
      const buf = Buffer.from(b64, 'base64');
      if (buf.includes(0)) {
        skippedBinary += 1;
        continue;
      }
      const decoded = buf.toString('utf8').trim();
      if (decoded.length > 0) {
        files.push({ path: filePath, content: decoded });
      }
    } catch {
      skippedBinary += 1;
    }
  }

  return { done: true, files, skippedBinary };
}

export function chunkTextWithOverlap(
  text: string,
  chunkSize = 800,
  overlap = 120
): string[] {
  const normalized = text.replace(/\r\n/g, '\n').trim();
  if (!normalized) return [];

  const size = sanitizeBoundedInt(chunkSize, 32, 32768, 800);
  const ov = Math.min(size - 16, sanitizeBoundedInt(overlap, 0, 16384, 120));
  const step = Math.max(16, size - ov);

  const chunks: string[] = [];
  for (let i = 0; i < normalized.length; i += step) {
    const slice = normalized.slice(i, i + size).trim();
    if (slice) chunks.push(slice);
    if (i + size >= normalized.length) break;
  }
  return chunks;
}

export function buildPtyLocalCurlEmbedCommand(
  endpointUrl: string,
  payload: Record<string, unknown>,
  apiKey?: string | null
): string {
  const b64Payload = Buffer.from(JSON.stringify(payload), 'utf8').toString(
    'base64'
  );
  const safeUrl = shellSingleQuote(endpointUrl.trim() || 'http://127.0.0.1:11434/v1/embeddings');
  const authArg = apiKey?.trim()
    ? `-H ${shellSingleQuote(`Authorization: Bearer ${apiKey.trim()}`)}`
    : '';
  return (
    `printf '\\r\\n%s%s\\r\\n' '__ZVM_EMB_' 'B__'; ` +
    `printf '%s' ${shellSingleQuote(b64Payload)} | base64 -d 2>/dev/null | ` +
    `curl -sS -X POST -H 'Content-Type: application/json' ${authArg} -d @- ${safeUrl} 2>&1 | ` +
    `base64 | tr -d '\\r\\n'; ` +
    `printf '\\r\\n%s%s\\r\\n' '__ZVM_EMB_' 'E__'\r`
  );
}

export function parsePtyEmbedProbeBuffer(rawBuffer: string): {
  done: boolean;
  bodyText: string | null;
} {
  const clean = stripAnsiAndTail(rawBuffer, 8000);
  const startMarker = '__ZVM_EMB_' + 'B__';
  const endMarker = '__ZVM_EMB_' + 'E__';
  const startIdx = clean.lastIndexOf(startMarker);
  if (startIdx === -1) return { done: false, bodyText: null };
  const endIdx = clean.indexOf(endMarker, startIdx + startMarker.length);
  if (endIdx === -1) return { done: false, bodyText: null };

  const b64 = clean
    .slice(startIdx + startMarker.length, endIdx)
    .replace(/\s+/g, '');
  if (!b64) return { done: true, bodyText: '' };

  try {
    return { done: true, bodyText: Buffer.from(b64, 'base64').toString('utf8') };
  } catch {
    return { done: true, bodyText: null };
  }
}

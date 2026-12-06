import type { AuthMode, PtyProtocol } from './types.ts';

export interface ParsedUpstreamResult {
  ok: boolean;
  url?: string;
  error?: string;
}

const PRIVATE_IP_PATTERNS = [
  /^127\./,
  /^10\./,
  /^192\.168\./,
  /^169\.254\./,
  /^0\.0\.0\.0$/,
  /^172\.(1[6-9]|2\d|3[0-1])\./,
  /^::1$/,
  /^fc00:/i,
  /^fe80:/i,
];

function isBlockedHostname(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!normalized) return true;
  if (
    normalized === 'localhost' ||
    normalized.endsWith('.localhost') ||
    normalized.endsWith('.local') ||
    normalized === 'metadata.google.internal'
  ) {
    return true;
  }
  return PRIVATE_IP_PATTERNS.some((pattern) => pattern.test(normalized));
}

export function parseUpstreamUrl(
  rawUrl: string,
  protocol: PtyProtocol
): ParsedUpstreamResult {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { ok: false, error: 'Host URL boş olamaz.' };
  }

  let normalized = trimmed;
  if (normalized.startsWith('https://')) {
    normalized = 'wss://' + normalized.slice('https://'.length);
  } else if (normalized.startsWith('http://')) {
    normalized = 'ws://' + normalized.slice('http://'.length);
  } else if (!normalized.startsWith('ws://') && !normalized.startsWith('wss://')) {
    normalized = 'wss://' + normalized;
  }

  let parsed: URL;
  try {
    parsed = new URL(normalized);
  } catch {
    return { ok: false, error: 'Geçersiz WebSocket/URL formatı.' };
  }

  if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
    return { ok: false, error: 'Yalnızca ws://, wss:// veya https:// desteklenir.' };
  }

  if (isBlockedHostname(parsed.hostname)) {
    return {
      ok: false,
      error: 'Güvenlik politikası gereği yerel ağ ve loopback adreslerine proxy bağlantısı engellendi.',
    };
  }

  if (protocol === 'ttyd' && (parsed.pathname === '/' || parsed.pathname === '')) {
    parsed.pathname = '/ws';
  }

  return { ok: true, url: parsed.toString() };
}

export function buildUpstreamHeaders(
  authMode: AuthMode,
  username: string | undefined,
  secret: string | undefined,
  skipNgrokWarning: boolean
): Record<string, string> {
  const headers: Record<string, string> = {};

  if (skipNgrokWarning) {
    headers['ngrok-skip-browser-warning'] = '1';
  }

  if (authMode === 'basic') {
    const user = (username ?? '').trim();
    const pass = secret ?? '';
    if (user || pass) {
      const token = Buffer.from(`${user}:${pass}`, 'utf8').toString('base64');
      headers['Authorization'] = `Basic ${token}`;
    }
  } else if (authMode === 'bearer') {
    const token = (secret ?? '').trim();
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }
  }

  return headers;
}

export function encodeZvmInput(data: string): string {
  return JSON.stringify({ type: 'input', data });
}

export function encodeZvmResize(cols: number, rows: number): string {
  return JSON.stringify({
    type: 'resize',
    cols: Math.max(10, Math.floor(cols)),
    rows: Math.max(4, Math.floor(rows)),
  });
}

export interface DecodedZvmMessage {
  kind: 'output' | 'meta' | 'error';
  text: string;
}

export function decodeZvmMessage(raw: string): DecodedZvmMessage {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (parsed && typeof parsed === 'object') {
      if (parsed.type === 'output' && typeof parsed.data === 'string') {
        return { kind: 'output', text: parsed.data };
      }
      if (parsed.type === 'error' && typeof parsed.message === 'string') {
        return { kind: 'error', text: parsed.message };
      }
      if (typeof parsed.data === 'string') {
        return { kind: 'output', text: parsed.data };
      }
      return { kind: 'meta', text: JSON.stringify(parsed) };
    }
  } catch {
    // Plain text fallback for raw/non-JSON PTY messages
  }
  return { kind: 'output', text: raw };
}

export function encodeTtydHandshake(
  token: string | undefined,
  cols: number,
  rows: number
): string {
  return JSON.stringify({
    AuthToken: token ?? '',
    columns: Math.max(10, Math.floor(cols)),
    rows: Math.max(4, Math.floor(rows)),
  });
}

export function encodeTtydInput(data: string): Buffer {
  return Buffer.concat([Buffer.from('0', 'utf8'), Buffer.from(data, 'utf8')]);
}

export function encodeTtydResize(cols: number, rows: number): Buffer {
  const payload = JSON.stringify({
    columns: Math.max(10, Math.floor(cols)),
    rows: Math.max(4, Math.floor(rows)),
  });
  return Buffer.concat([Buffer.from('1', 'utf8'), Buffer.from(payload, 'utf8')]);
}

export interface DecodedTtydFrame {
  kind: 'output' | 'title' | 'prefs' | 'unknown';
  text: string;
}

export function decodeTtydFrame(frame: Uint8Array | Buffer): DecodedTtydFrame {
  const buf = Buffer.isBuffer(frame) ? frame : Buffer.from(frame);
  if (buf.length === 0) {
    return { kind: 'unknown', text: '' };
  }
  const cmd = String.fromCharCode(buf[0]);
  const payload = buf.subarray(1).toString('utf8');
  if (cmd === '0') {
    return { kind: 'output', text: payload };
  }
  if (cmd === '1') {
    return { kind: 'title', text: payload };
  }
  if (cmd === '2') {
    return { kind: 'prefs', text: payload };
  }
  return { kind: 'output', text: buf.toString('utf8') };
}

const ANSI_ESCAPE_REGEX =
  /[\u001b\u009b][[()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nqry=><~]/g;

export function stripAnsiAndTail(rawText: string, maxLines = 60): string {
  const cleaned = rawText
    .replace(ANSI_ESCAPE_REGEX, '')
    .replace(/\r/g, '');
  const lines = cleaned.split('\n');
  const sliced = lines.slice(-Math.max(1, maxLines));
  return sliced.join('\n').trim();
}

export function extractShellCommands(markdown: string): string[] {
  const commands: string[] = [];
  const blockRegex = /```(?:bash|sh|ash|zsh|shell)?\s*\n([\s\S]*?)```/gi;
  let match: RegExpExecArray | null;
  while ((match = blockRegex.exec(markdown)) !== null) {
    const block = match[1].trim();
    if (!block) continue;
    const lines = block
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith('#'));
    if (lines.length === 1) {
      commands.push(lines[0]);
    } else if (lines.length > 1) {
      commands.push(lines.join('\n'));
    }
  }
  return Array.from(new Set(commands));
}

import { stripAnsiAndTail } from './pty-protocol.ts';

export type NvidiaKeySource = 'env' | 'ramdisk' | 'none';

interface GlobalNvidiaStore {
  __zvmNvidiaRuntimeKey?: string;
  __zvmNvidiaKeySource?: NvidiaKeySource;
}

const store = globalThis as unknown as GlobalNvidiaStore;

export function getEffectiveNvidiaKey(): {
  apiKey: string | null;
  source: NvidiaKeySource;
} {
  const envKey = process.env.NVIDIA_API_KEY?.trim();
  if (envKey) {
    return { apiKey: envKey, source: 'env' };
  }
  const runtimeKey = store.__zvmNvidiaRuntimeKey?.trim();
  if (runtimeKey) {
    return { apiKey: runtimeKey, source: 'ramdisk' };
  }
  return { apiKey: null, source: 'none' };
}

export function setRuntimeNvidiaKey(key: string): boolean {
  const cleaned = key.trim();
  if (!cleaned || cleaned.length < 10 || /[\r\n\s]/.test(cleaned)) {
    return false;
  }
  store.__zvmNvidiaRuntimeKey = cleaned;
  store.__zvmNvidiaKeySource = 'ramdisk';
  return true;
}

export function clearRuntimeNvidiaKey(): void {
  delete store.__zvmNvidiaRuntimeKey;
  store.__zvmNvidiaKeySource = 'none';
}

// Single-line POSIX sh command to find NVIDIA_API_KEY / nvapi-* in env or Alpine/ZVM ramdisk
export const RAMDISK_NVIDIA_KEY_PROBE_CMD = [
  `__k="\${NVIDIA_API_KEY:-$(printenv NVIDIA_API_KEY 2>/dev/null)}";`,
  `[ -z "$__k" ] && __k="$( (tr '\\0' '\\n' </proc/1/environ 2>/dev/null;`,
  `find / -maxdepth 3 -xdev \\( -path '/usr' -o -path '/lib' -o -path '/proc' -o -path '/sys' -o -path '/dev' -o -path '/var/cache' \\) -prune`,
  `-o -type f \\( -name '*.env*' -o -name '*nvidia*' -o -name '*nim*' -o -name '*key*' -o -name '*secret*' -o -name '*nvapi*' \\) -size -64k -exec cat {} + 2>/dev/null)`,
  `| tr -d '\\042\\047'`,
  `| sed -n -e 's/.*\\(nvapi-[A-Za-z0-9_-]\\{16,\\}\\).*/\\1/p' -e 's/.*NVIDIA_API_KEY[=: ]*\\([A-Za-z0-9_.-]\\{12,\\}\\).*/\\1/p'`,
  `| head -n 1)";`,
  `printf '\\r\\n%s%s%s%s%s\\r\\n' '__NVK_' 'B__' "$__k" '__NVK_' 'E__'\r`,
].join(' ');

export function parseNvidiaKeyProbeBuffer(rawBuffer: string): {
  done: boolean;
  key: string | null;
} {
  const clean = stripAnsiAndTail(rawBuffer, 80);
  const startMarker = '__NVK_' + 'B__';
  const endMarker = '__NVK_' + 'E__';
  const startIdx = clean.lastIndexOf(startMarker);
  if (startIdx === -1) return { done: false, key: null };
  const endIdx = clean.indexOf(endMarker, startIdx + startMarker.length);
  if (endIdx === -1) return { done: false, key: null };

  const extracted = clean
    .slice(startIdx + startMarker.length, endIdx)
    .trim();
  if (extracted && /^[A-Za-z0-9_.-]{12,}$/.test(extracted)) {
    return { done: true, key: extracted };
  }

  return { done: true, key: null };
}

export function redactNvidiaSecretOutput(text: string): string {
  return text
    .replace(/nvapi-[A-Za-z0-9_-]{12,}/g, '[NVIDIA_KEY_GİZLENDİ]')
    .replace(/__NVK_B__[^\r\n]*__NVK_E__/g, '');
}

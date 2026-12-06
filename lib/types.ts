export type PtyProtocol = 'zvm-json' | 'ttyd' | 'raw-ws';

export type AuthMode = 'none' | 'basic' | 'bearer';

export type ConnectionState =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'error';

export interface HostProfile {
  id: string;
  name: string;
  subtitle: string;
  url: string;
  protocol: PtyProtocol;
  authMode: AuthMode;
  username: string;
  skipNgrokWarning: boolean;
  isBuiltin?: boolean;
}

export type NvidiaEmbedModelId = string;

export type NvidiaInputType = 'query' | 'passage';

export type NvidiaEncodingFormat = 'float' | 'base64';

export type NvidiaTruncateMode = 'END' | 'START' | 'NONE';

export type EmbedExecutionMode = 'api' | 'pty-host';

export interface NvidiaEmbedOptions {
  model: NvidiaEmbedModelId;
  endpointUrl: string;
  executionMode: EmbedExecutionMode;
  inputType: NvidiaInputType;
  encodingFormat: NvidiaEncodingFormat;
  truncate: NvidiaTruncateMode;
  batchSize: number;
  topK: number;
  minScore: number;
}

export interface NvidiaEmbedMatch {
  index: number;
  text: string;
  score: number;
  path?: string;
}

export interface NvidiaEmbedResult {
  model: NvidiaEmbedModelId;
  dimensions: number;
  latencyMs: number;
  preview: number[];
  base64Preview?: string;
  norm: number;
  totalTokens?: number;
  matches?: NvidiaEmbedMatch[];
}

export interface FsEntry {
  name: string;
  path: string;
  kind: 'dir' | 'file' | 'link';
  size: number;
  permissions: string;
}

export interface IngestOptions {
  rootPath: string;
  maxDepth: number;
  extensions: string;
  excludeDirs: string;
  chunkSize: number;
  chunkOverlap: number;
  maxFileKb: number;
  maxFiles: number;
  mode: 'replace' | 'append';
  model: NvidiaEmbedModelId;
  endpointUrl?: string;
  executionMode?: EmbedExecutionMode;
  truncate: NvidiaTruncateMode;
  batchSize: number;
}

export interface VectorIndexStats {
  rootPaths: string[];
  fileCount: number;
  chunkCount: number;
  model: NvidiaEmbedModelId | null;
  dimensions: number;
  updatedAt: string | null;
}

export interface QuickAction {
  id: string;
  label: string;
  command: string;
  rawBytes?: string;
  category: 'control' | 'network' | 'system';
}

export interface RelayClientHello {
  kind: 'connect';
  url: string;
  protocol: PtyProtocol;
  authMode: AuthMode;
  username?: string;
  secret?: string;
  skipNgrokWarning?: boolean;
  cols: number;
  rows: number;
}

export type RelayServerEvent =
  | { kind: 'status'; state: ConnectionState; message: string; title?: string }
  | { kind: 'output'; data: string }
  | { kind: 'meta'; title?: string; info?: string }
  | { kind: 'error'; message: string }
  | {
      kind: 'nvidia-key-status';
      ready: boolean;
      source: 'env' | 'ramdisk' | 'none';
      message?: string;
    }
  | {
      kind: 'fs-list';
      path: string;
      entries: FsEntry[];
      error?: string;
    }
  | {
      kind: 'ingest-progress';
      stage: 'reading' | 'embedding' | 'done' | 'error';
      message: string;
      stats?: VectorIndexStats;
      filesFound?: number;
      chunksEmbedded?: number;
    }
  | {
      kind: 'pty-embed-result';
      requestId: string;
      ok: boolean;
      result?: NvidiaEmbedResult;
      error?: string;
    };

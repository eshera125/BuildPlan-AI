import type { PersistedMvpDatabase } from '../services/mvpStore.js';

export type StorageBackendMode = 'sqlite' | 'memory';
export type RuntimeEnvironmentKind = 'local' | 'cloud_preview';

export class StoragePersistenceError extends Error {
  public readonly code: 'STORAGE_WRITE_ERROR' | 'STORAGE_READ_ERROR' | 'STORAGE_MIGRATION_ERROR';
  public readonly statusCode: number;

  constructor(
    code: 'STORAGE_WRITE_ERROR' | 'STORAGE_READ_ERROR' | 'STORAGE_MIGRATION_ERROR',
    message: string,
    cause?: unknown,
  ) {
    super(message);
    this.name = 'StoragePersistenceError';
    this.code = code;
    this.statusCode = 500;
    if (cause instanceof Error && cause.stack) {
      this.stack = `${this.stack}\nCaused by: ${cause.stack}`;
    }
  }
}

export interface EmbeddedBackupFile {
  sourceFileId: string;
  storedRelativePath: string;
  originalName: string;
  sha256: string;
  contentBase64: string;
}

export interface MissingBackupSourceFile {
  sourceFileId: string;
  storedRelativePath: string;
  originalName: string;
}

export interface BackupEnvelope {
  format: 'buildplan-ai-backup-v1' | 'buildplan-ai-backup-v2';
  scope?: 'full' | 'database_only';
  exportedAt: string;
  schemaVersion: number;
  sha256: string;
  data: PersistedMvpDatabase;
  embeddedFiles?: EmbeddedBackupFile[];
  missingSourceFiles?: MissingBackupSourceFile[];
}

export interface MvpStorageAdapter {
  readonly mode: StorageBackendMode;
  readonly location: string;
  load(): PersistedMvpDatabase | null;
  save(db: PersistedMvpDatabase): void;
  exportBackup(
    currentDb: PersistedMvpDatabase,
    options?: {
      scope?: 'full' | 'database_only';
      embeddedFiles?: EmbeddedBackupFile[];
      missingSourceFiles?: MissingBackupSourceFile[];
    },
  ): BackupEnvelope;
  importBackup(envelope: BackupEnvelope): PersistedMvpDatabase;
  close(): void;
}

/**
 * Distinguishes Google AI Studio Cloud Preview (ephemeral container, must bind 0.0.0.0)
 * from local standalone runs on Windows/macOS/Linux (persistent disk, default bind 127.0.0.1).
 */
export function detectRuntimeEnvironment(): RuntimeEnvironmentKind {
  if (process.env.APP_RUNTIME_ENV === 'local') return 'local';
  if (process.env.APP_RUNTIME_ENV === 'preview' || process.env.APP_RUNTIME_ENV === 'cloud_preview') {
    return 'cloud_preview';
  }
  if (
    process.env.K_SERVICE ||
    process.env.K_REVISION ||
    process.env.GOOGLE_RUNTIME ||
    process.env.CLOUD_RUN_TIMEOUT_SECONDS
  ) {
    return 'cloud_preview';
  }
  return 'local';
}

import crypto from 'node:crypto';
import type { PersistedMvpDatabase } from '../services/mvpStore.js';
import {
  type BackupEnvelope,
  type MvpStorageAdapter,
  StoragePersistenceError,
} from './storageAdapter.js';

/**
 * Explicit test-only in-memory storage adapter.
 * Never used as a silent fallback when SQLite fails in production/local/Preview!
 */
export class MemoryMvpStorage implements MvpStorageAdapter {
  public readonly mode = 'memory' as const;
  public readonly location = ':memory:';
  private snapshot: PersistedMvpDatabase | null = null;
  private failNextWrite = false;

  setFailNextWrite(fail: boolean): void {
    this.failNextWrite = fail;
  }

  load(): PersistedMvpDatabase | null {
    return this.snapshot ? structuredClone(this.snapshot) : null;
  }

  save(db: PersistedMvpDatabase): void {
    if (this.failNextWrite) {
      this.failNextWrite = false;
      throw new StoragePersistenceError(
        'STORAGE_WRITE_ERROR',
        'Смоделированная ошибка записи хранилища.',
      );
    }
    this.snapshot = structuredClone(db);
  }

  exportBackup(
    currentDb: PersistedMvpDatabase,
    options?: {
      scope?: 'full' | 'database_only';
      embeddedFiles?: BackupEnvelope['embeddedFiles'];
      missingSourceFiles?: BackupEnvelope['missingSourceFiles'];
    },
  ): BackupEnvelope {
    const cloned = structuredClone(currentDb);
    const scope = options?.scope ?? (options?.embeddedFiles ? 'full' : 'database_only');
    return {
      format: scope === 'full' ? 'buildplan-ai-backup-v2' : 'buildplan-ai-backup-v1',
      scope,
      exportedAt: new Date().toISOString(),
      schemaVersion: cloned.schemaVersion,
      sha256: crypto.createHash('sha256').update(JSON.stringify(cloned)).digest('hex'),
      data: cloned,
      ...(options?.embeddedFiles ? { embeddedFiles: options.embeddedFiles } : {}),
      ...(options?.missingSourceFiles && options.missingSourceFiles.length > 0
        ? { missingSourceFiles: options.missingSourceFiles }
        : {}),
    };
  }

  importBackup(envelope: BackupEnvelope): PersistedMvpDatabase {
    const cloned = structuredClone(envelope.data);
    this.save(cloned);
    return cloned;
  }

  close(): void {
    // no-op
  }
}

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  BaselineRecord,
  CatalogState,
  EstimateVersion,
  ExportArtifactRecord,
  ImportProfile,
  ProjectRecord,
  ScenarioRecord,
  SourceFileRecord,
} from '../../shared/mvpContracts.js';
import type { OpenRouterRuntimeConfig } from '../ai/openRouterAdapter.js';
import type { PersistedMvpDatabase } from '../services/mvpStore.js';
import {
  type BackupEnvelope,
  type EmbeddedBackupFile,
  type MissingBackupSourceFile,
  type MvpStorageAdapter,
  StoragePersistenceError,
} from './storageAdapter.js';

const CURRENT_SQLITE_SCHEMA_VERSION = 1;

function computePayloadSha256(data: PersistedMvpDatabase): string {
  return crypto.createHash('sha256').update(JSON.stringify(data)).digest('hex');
}

function validatePersistedDatabaseShape(raw: unknown): raw is PersistedMvpDatabase {
  if (!raw || typeof raw !== 'object') return false;
  const obj = raw as Partial<PersistedMvpDatabase>;
  return (
    Array.isArray(obj.projects) &&
    Array.isArray(obj.sourceFiles) &&
    Array.isArray(obj.estimateVersions) &&
    Array.isArray(obj.scenarios) &&
    Array.isArray(obj.baselines) &&
    Array.isArray(obj.exports) &&
    Boolean(obj.catalog && Array.isArray(obj.catalog.workTypes)) &&
    Array.isArray(obj.importProfiles) &&
    Boolean(obj.openRouter && typeof obj.openRouter.baseUrl === 'string')
  );
}

/**
 * Transactional SQLite storage backend powered by Node 22 built-in `node:sqlite`.
 * Works with zero native compilation in both Google AI Studio Preview and local Windows Node 22.
 *
 * Critical P7 guarantees:
 * - Parameterized SQL queries only (no SQL string interpolation).
 * - Explicit atomic transactions (`BEGIN IMMEDIATE ... COMMIT` / `ROLLBACK` on failure).
 * - Strict error propagation via `StoragePersistenceError` — NEVER silently falls back to memory!
 * - Automatic one-time migration from legacy `mvp_state.json` with timestamped `.bak` copy.
 */
export class SqliteMvpStorage implements MvpStorageAdapter {
  public readonly mode = 'sqlite' as const;
  public readonly location: string;
  private readonly baseDir: string;
  private readonly legacyJsonPath: string;
  private readonly backupsDir: string;
  private db: DatabaseSync | null = null;

  constructor(baseDir: string, dbFileName = 'buildplan.sqlite', backupsDir?: string) {
    this.baseDir = path.resolve(baseDir);
    this.location = path.join(this.baseDir, dbFileName);
    this.legacyJsonPath = path.join(this.baseDir, 'mvp_state.json');
    this.backupsDir = backupsDir?.trim()
      ? path.resolve(backupsDir.trim())
      : process.env.APP_BACKUPS_DIR?.trim()
        ? path.resolve(process.env.APP_BACKUPS_DIR.trim())
        : path.join(this.baseDir, 'backups');
    this.openAndMigrate();
  }

  private openAndMigrate(): void {
    let sqlite: DatabaseSync | null = null;
    try {
      fs.mkdirSync(this.baseDir, { recursive: true });
      // Do not probe a removable/network backup destination during ordinary local work.
      // Migration and restore must create their safety copy before committing any data.
      sqlite = new DatabaseSync(this.location);
      sqlite.exec('PRAGMA journal_mode = WAL;');
      sqlite.exec('PRAGMA synchronous = FULL;');
      sqlite.exec('PRAGMA foreign_keys = ON;');
      sqlite.exec('PRAGMA busy_timeout = 5000;');

      sqlite.exec(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
          version INTEGER PRIMARY KEY,
          applied_at TEXT NOT NULL,
          description TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS app_meta (
          key TEXT PRIMARY KEY,
          value_json TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS projects (
          id TEXT PRIMARY KEY,
          sort_order INTEGER NOT NULL DEFAULT 0,
          updated_at TEXT NOT NULL,
          data_json TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS source_files (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          sort_order INTEGER NOT NULL DEFAULT 0,
          imported_at TEXT NOT NULL,
          data_json TEXT NOT NULL,
          FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS estimate_versions (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          version_number INTEGER NOT NULL,
          status TEXT NOT NULL,
          sort_order INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          data_json TEXT NOT NULL,
          FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS scenarios (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          is_frozen INTEGER NOT NULL DEFAULT 0,
          sort_order INTEGER NOT NULL DEFAULT 0,
          updated_at TEXT NOT NULL,
          data_json TEXT NOT NULL,
          FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS baselines (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          scenario_id TEXT NOT NULL,
          sort_order INTEGER NOT NULL DEFAULT 0,
          approved_at TEXT NOT NULL,
          data_json TEXT NOT NULL,
          FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS exports (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          sort_order INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          data_json TEXT NOT NULL,
          FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
        );
      `);

      const existingMig = sqlite
        .prepare('SELECT version FROM schema_migrations WHERE version = ?')
        .get(CURRENT_SQLITE_SCHEMA_VERSION);
      if (!existingMig) {
        sqlite
          .prepare('INSERT INTO schema_migrations (version, applied_at, description) VALUES (?, ?, ?)')
          .run(
            CURRENT_SQLITE_SCHEMA_VERSION,
            new Date().toISOString(),
            'Initial P7 relational SQLite schema with foreign keys & WAL',
          );
      }

      this.db = sqlite;
    } catch (err) {
      if (sqlite) {
        try {
          sqlite.close();
        } catch {
          // ignore close error during failed init
        }
      }
      throw new StoragePersistenceError(
        'STORAGE_READ_ERROR',
        `Не удалось открыть или инициализировать локальную базу данных SQLite (${this.location}).`,
        err,
      );
    }
  }

  private requireDb(): DatabaseSync {
    if (!this.db) {
      throw new StoragePersistenceError(
        'STORAGE_WRITE_ERROR',
        'Соединение с локальной базой данных SQLite закрыто.',
      );
    }
    return this.db;
  }

  load(): PersistedMvpDatabase | null {
    const sqlite = this.requireDb();
    try {
      const metaRows = sqlite.prepare('SELECT key, value_json FROM app_meta').all();
      const meta = new Map<string, string>();
      for (const row of metaRows) {
        meta.set(String(row.key), String(row.value_json));
      }

      // If SQLite is brand-new, check for legacy mvp_state.json and migrate safely!
      if (meta.size === 0) {
        return this.tryMigrateLegacyJson();
      }

      const projects = sqlite
        .prepare('SELECT data_json FROM projects ORDER BY sort_order ASC')
        .all()
        .map((r) => JSON.parse(String(r.data_json)) as ProjectRecord);

      const sourceFiles = sqlite
        .prepare('SELECT data_json FROM source_files ORDER BY sort_order ASC')
        .all()
        .map((r) => JSON.parse(String(r.data_json)) as SourceFileRecord);

      const estimateVersions = sqlite
        .prepare('SELECT data_json FROM estimate_versions ORDER BY sort_order ASC')
        .all()
        .map((r) => JSON.parse(String(r.data_json)) as EstimateVersion);

      const scenarios = sqlite
        .prepare('SELECT data_json FROM scenarios ORDER BY sort_order ASC')
        .all()
        .map((r) => JSON.parse(String(r.data_json)) as ScenarioRecord);

      const baselines = sqlite
        .prepare('SELECT data_json FROM baselines ORDER BY sort_order ASC')
        .all()
        .map((r) => JSON.parse(String(r.data_json)) as BaselineRecord);

      const exportsList = sqlite
        .prepare('SELECT data_json FROM exports ORDER BY sort_order ASC')
        .all()
        .map((r) => JSON.parse(String(r.data_json)) as ExportArtifactRecord);

      const catalogRaw = meta.get('catalog');
      const profilesRaw = meta.get('importProfiles');
      const openRouterRaw = meta.get('openRouter');
      const schemaVersionRaw = meta.get('schemaVersion');
      const lastOpenedRaw = meta.get('lastOpenedProjectId');

      if (!catalogRaw || !openRouterRaw) {
        return null;
      }

      const loaded: PersistedMvpDatabase = {
        schemaVersion: schemaVersionRaw ? Number(JSON.parse(schemaVersionRaw)) : 1,
        ...(lastOpenedRaw ? { lastOpenedProjectId: JSON.parse(lastOpenedRaw) as string } : {}),
        projects,
        sourceFiles,
        estimateVersions,
        scenarios,
        baselines,
        exports: exportsList,
        catalog: JSON.parse(catalogRaw) as CatalogState,
        importProfiles: profilesRaw ? (JSON.parse(profilesRaw) as ImportProfile[]) : [],
        openRouter: JSON.parse(openRouterRaw) as OpenRouterRuntimeConfig,
      };

      return loaded;
    } catch (err) {
      if (err instanceof StoragePersistenceError) throw err;
      throw new StoragePersistenceError(
        'STORAGE_READ_ERROR',
        'Ошибка чтения данных из локальной базы SQLite.',
        err,
      );
    }
  }

  private tryMigrateLegacyJson(): PersistedMvpDatabase | null {
    if (!fs.existsSync(this.legacyJsonPath)) {
      return null;
    }
    try {
      const raw = fs.readFileSync(this.legacyJsonPath, 'utf-8');
      const parsed: unknown = JSON.parse(raw);
      if (!validatePersistedDatabaseShape(parsed)) {
        return null;
      }

      // Preserve a timestamped backup of the original JSON before migrating into SQLite
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const bakPath = path.join(this.backupsDir, `mvp_state.pre_sqlite_migration.${stamp}.json`);
      try {
        fs.mkdirSync(this.backupsDir, { recursive: true });
        fs.copyFileSync(this.legacyJsonPath, bakPath, fs.constants.COPYFILE_EXCL);
      } catch (err) {
        throw new StoragePersistenceError(
          'STORAGE_MIGRATION_ERROR',
          `Не удалось создать обязательную резервную копию перед миграцией (${this.backupsDir}). Исходный файл сохранён без изменений.`,
          err,
        );
      }

      this.save(parsed);
      return parsed;
    } catch (err) {
      if (err instanceof StoragePersistenceError && err.code === 'STORAGE_MIGRATION_ERROR') throw err;
      throw new StoragePersistenceError(
        'STORAGE_MIGRATION_ERROR',
        `Не удалось выполнить миграцию legacy-файла ${this.legacyJsonPath} в SQLite.`,
        err,
      );
    }
  }

  save(state: PersistedMvpDatabase): void {
    const sqlite = this.requireDb();
    const now = new Date().toISOString();

    let inTransaction = false;
    try {
      sqlite.exec('BEGIN IMMEDIATE');
      inTransaction = true;

      // Clear child tables first (respecting FK constraints), then parent table
      sqlite.exec('DELETE FROM exports');
      sqlite.exec('DELETE FROM baselines');
      sqlite.exec('DELETE FROM scenarios');
      sqlite.exec('DELETE FROM estimate_versions');
      sqlite.exec('DELETE FROM source_files');
      sqlite.exec('DELETE FROM projects');
      sqlite.exec('DELETE FROM app_meta');

      const insertMeta = sqlite.prepare(
        'INSERT INTO app_meta (key, value_json, updated_at) VALUES (?, ?, ?)',
      );
      insertMeta.run('schemaVersion', JSON.stringify(state.schemaVersion), now);
      if (typeof state.lastOpenedProjectId === 'string') {
        insertMeta.run('lastOpenedProjectId', JSON.stringify(state.lastOpenedProjectId), now);
      }
      insertMeta.run('catalog', JSON.stringify(state.catalog), now);
      insertMeta.run('importProfiles', JSON.stringify(state.importProfiles), now);
      insertMeta.run('openRouter', JSON.stringify(state.openRouter), now);

      const insertProject = sqlite.prepare(
        'INSERT INTO projects (id, sort_order, updated_at, data_json) VALUES (?, ?, ?, ?)',
      );
      state.projects.forEach((p, idx) => {
        insertProject.run(p.id, idx, p.updatedAt || now, JSON.stringify(p));
      });

      const projectIds = new Set(state.projects.map((p) => p.id));

      const insertSourceFile = sqlite.prepare(
        'INSERT INTO source_files (id, project_id, sort_order, imported_at, data_json) VALUES (?, ?, ?, ?, ?)',
      );
      state.sourceFiles.forEach((sf, idx) => {
        if (projectIds.has(sf.projectId)) {
          insertSourceFile.run(sf.id, sf.projectId, idx, sf.importedAt || now, JSON.stringify(sf));
        }
      });

      const insertEv = sqlite.prepare(
        'INSERT INTO estimate_versions (id, project_id, version_number, status, sort_order, created_at, data_json) VALUES (?, ?, ?, ?, ?, ?, ?)',
      );
      state.estimateVersions.forEach((ev, idx) => {
        if (projectIds.has(ev.projectId)) {
          insertEv.run(
            ev.id,
            ev.projectId,
            ev.versionNumber,
            ev.status,
            idx,
            ev.createdAt || now,
            JSON.stringify(ev),
          );
        }
      });

      const insertScenario = sqlite.prepare(
        'INSERT INTO scenarios (id, project_id, is_frozen, sort_order, updated_at, data_json) VALUES (?, ?, ?, ?, ?, ?)',
      );
      state.scenarios.forEach((scn, idx) => {
        if (projectIds.has(scn.projectId)) {
          insertScenario.run(
            scn.id,
            scn.projectId,
            scn.isFrozen ? 1 : 0,
            idx,
            scn.updatedAt || now,
            JSON.stringify(scn),
          );
        }
      });

      const insertBaseline = sqlite.prepare(
        'INSERT INTO baselines (id, project_id, scenario_id, sort_order, approved_at, data_json) VALUES (?, ?, ?, ?, ?, ?)',
      );
      state.baselines.forEach((b, idx) => {
        if (projectIds.has(b.projectId)) {
          insertBaseline.run(b.id, b.projectId, b.scenarioId, idx, b.approvedAt || now, JSON.stringify(b));
        }
      });

      const insertExport = sqlite.prepare(
        'INSERT INTO exports (id, project_id, sort_order, created_at, data_json) VALUES (?, ?, ?, ?, ?)',
      );
      state.exports.forEach((exp, idx) => {
        if (projectIds.has(exp.projectId)) {
          insertExport.run(exp.id, exp.projectId, idx, exp.createdAt || now, JSON.stringify(exp));
        }
      });

      sqlite.exec('COMMIT');
      inTransaction = false;
    } catch (err) {
      if (inTransaction) {
        try {
          sqlite.exec('ROLLBACK');
        } catch {
          // ignore rollback error after write failure
        }
      }
      throw new StoragePersistenceError(
        'STORAGE_WRITE_ERROR',
        'Ошибка сохранения данных в локальную базу SQLite. Изменения не были применены.',
        err,
      );
    }
  }

  exportBackup(
    currentDb: PersistedMvpDatabase,
    options?: {
      scope?: 'full' | 'database_only';
      embeddedFiles?: EmbeddedBackupFile[];
      missingSourceFiles?: MissingBackupSourceFile[];
    },
  ): BackupEnvelope {
    const cloned = structuredClone(currentDb);
    const scope = options?.scope ?? (options?.embeddedFiles ? 'full' : 'database_only');
    return {
      format: scope === 'full' ? 'buildplan-ai-backup-v2' : 'buildplan-ai-backup-v1',
      scope,
      exportedAt: new Date().toISOString(),
      schemaVersion: cloned.schemaVersion,
      sha256: computePayloadSha256(cloned),
      data: cloned,
      ...(options?.embeddedFiles ? { embeddedFiles: options.embeddedFiles } : {}),
      ...(options?.missingSourceFiles && options.missingSourceFiles.length > 0
        ? { missingSourceFiles: options.missingSourceFiles }
        : {}),
    };
  }

  importBackup(envelope: BackupEnvelope): PersistedMvpDatabase {
    if (
      !envelope ||
      (envelope.format !== 'buildplan-ai-backup-v1' &&
        envelope.format !== 'buildplan-ai-backup-v2')
    ) {
      throw new StoragePersistenceError(
        'STORAGE_WRITE_ERROR',
        'Неверный формат файла резервной копии (ожидается buildplan-ai-backup-v1 или buildplan-ai-backup-v2).',
      );
    }
    if (!validatePersistedDatabaseShape(envelope.data)) {
      throw new StoragePersistenceError(
        'STORAGE_WRITE_ERROR',
        'Резервная копия повреждена или имеет неполную структуру.',
      );
    }
    if (envelope.sha256) {
      const actual = computePayloadSha256(envelope.data);
      if (actual !== envelope.sha256) {
        throw new StoragePersistenceError(
          'STORAGE_WRITE_ERROR',
          'Контрольная сумма резервной копии (SHA-256) не совпадает — восстановление отменено.',
        );
      }
    }

    // Verify per-file SHA-256 checksums for all embedded source files BEFORE touching DB or disk
    if (Array.isArray(envelope.embeddedFiles)) {
      for (const ef of envelope.embeddedFiles) {
        if (!ef.sourceFileId || !ef.storedRelativePath || typeof ef.contentBase64 !== 'string') {
          throw new StoragePersistenceError(
            'STORAGE_WRITE_ERROR',
            'Повреждена структура вложенного файла сметы в резервной копии.',
          );
        }
        const buf = Buffer.from(ef.contentBase64, 'base64');
        const actualFileSha = crypto.createHash('sha256').update(buf).digest('hex');
        if (ef.sha256 && actualFileSha !== ef.sha256) {
          throw new StoragePersistenceError(
            'STORAGE_WRITE_ERROR',
            `Контрольная сумма вложенного файла «${ef.originalName || ef.sourceFileId}» (SHA-256) не совпадает — восстановление отменено.`,
          );
        }
      }
    }

    // P7.1: Mandatory safety pre-restore backup when existing data is present!
    // If writing the pre-restore snapshot fails, ABORT restore without overwriting SQLite!
    const existing = this.load();
    if (existing) {
      try {
        fs.mkdirSync(this.backupsDir, { recursive: true });
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const preRestoreFile = path.join(this.backupsDir, `pre_restore_${stamp}.json`);
        fs.writeFileSync(
          preRestoreFile,
          JSON.stringify(this.exportBackup(existing, { scope: 'database_only' }), null, 2),
          'utf-8',
        );
      } catch (err) {
        throw new StoragePersistenceError(
          'STORAGE_WRITE_ERROR',
          `Не удалось создать обязательную резервную копию перед восстановлением (${this.backupsDir}) — текущая база сохранена без изменений.`,
          err,
        );
      }
    }

    const restored = structuredClone(envelope.data);
    this.save(restored);
    return restored;
  }

  close(): void {
    if (this.db) {
      try {
        try {
          this.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
        } catch {
          // Non-fatal if DB is read-only or busy during shutdown
        }
        this.db.close();
      } finally {
        this.db = null;
      }
    }
  }
}

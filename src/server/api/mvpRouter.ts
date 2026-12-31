import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import zlib from 'node:zlib';
import express from 'express';
import multer from 'multer';
import { z } from 'zod';
import type {
  BaselineRecord,
  EstimateLine,
  EstimateVersion,
  ExportArtifactRecord,
  ExportRequest,
  ImportProfile,
  MvpBootstrapResponse,
  MvpCalculationSnapshot,
  ProjectRecord,
  ProjectWorkspaceResponse,
  ScenarioRecord,
} from '../../shared/mvpContracts.js';
import {
  classifyLinesHybrid,
  classifyLinesWithOpenRouter,
  getPublicOpenRouterSettings,
  matchLinesLocallyWithCatalog,
  suggestEstimateStructureWithOpenRouter,
  validateOpenRouterBaseUrl,
} from '../ai/openRouterAdapter.js';
import { parseStrictDecimal } from '../calculation/decimalUtils.js';
import { scheduleExportIssue } from '../../shared/exportAvailability.js';
import { variantEstimateIsCurrent } from '../../shared/variantEstimateRevision.js';
import { normalizeUnitKey } from '../calculation/estimateFinance.js';
import { calculateMvpScenario, MVP_ENGINE_VERSION } from '../calculation/mvpEngine.js';
import {
  computeEstimateReconciliation,
  createAdjustedEstimateVersion,
  exploreScenarioVariants,
} from '../calculation/scenarioSolver.js';
import { MvpDataStore } from '../services/mvpStore.js';
import { type BackupEnvelope, detectRuntimeEnvironment } from '../storage/storageAdapter.js';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 15 * 1024 * 1024, // 15 MB max for single estimate workbook
    files: 1,
  },
});

const restoreTmpDir = path.join(os.tmpdir(), 'buildplan-ai-restore');

const restoreUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => {
      try {
        fs.mkdirSync(restoreTmpDir, { recursive: true });
        cb(null, restoreTmpDir);
      } catch (err) {
        cb(err as Error, restoreTmpDir);
      }
    },
    filename: (_req, _file, cb) => {
      cb(null, `restore_${Date.now()}_${crypto.randomUUID().slice(0, 8)}.tmp`);
    },
  }),
  limits: {
    fileSize: 512 * 1024 * 1024, // 512 MB max for large full backups with many Excel files
    files: 1,
  },
});

function streamBackupEnvelopeJson(res: express.Response, envelope: BackupEnvelope): void {
  res.write('{');
  res.write(`"format":${JSON.stringify(envelope.format)},`);
  if (envelope.scope !== undefined) {
    res.write(`"scope":${JSON.stringify(envelope.scope)},`);
  }
  res.write(`"exportedAt":${JSON.stringify(envelope.exportedAt)},`);
  res.write(`"schemaVersion":${JSON.stringify(envelope.schemaVersion)},`);
  res.write(`"sha256":${JSON.stringify(envelope.sha256)},`);
  res.write(`"data":${JSON.stringify(envelope.data)}`);
  if (envelope.embeddedFiles !== undefined) {
    res.write(',"embeddedFiles":[');
    for (let i = 0; i < envelope.embeddedFiles.length; i += 1) {
      if (i > 0) res.write(',');
      res.write(JSON.stringify(envelope.embeddedFiles[i]));
    }
    res.write(']');
  }
  if (envelope.missingSourceFiles && envelope.missingSourceFiles.length > 0) {
    res.write(`,"missingSourceFiles":${JSON.stringify(envelope.missingSourceFiles)}`);
  }
  res.end('}');
}

const createProjectSchema = z.object({
  name: z.string().trim().min(1, 'Укажите название объекта').max(180),
  code: z.string().trim().max(40).default(''),
  clientName: z.string().trim().max(160).default(''),
  contractorName: z.string().trim().max(160).default(''),
  taxBasis: z.enum(['without_vat', 'with_vat', 'with_vat_20']).default('without_vat'),
  vatRatePct: z.string().trim().max(10).default('20'),
  defaultSupplyMode: z
    .enum(['contractor_supplied', 'customer_supplied', 'works_only', 'mixed'])
    .default('contractor_supplied'),
  plannedStartDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Формат ГГГГ-ММ-ДД'),
  contractualFinishDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .default(null),
  workWeekDays: z.union([z.literal(5), z.literal(6), z.literal(7)]).default(5),
  holidays: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).max(60).default([]),
});

const columnMappingSchema = z.object({
  code: z.number().int().min(1).max(60).nullable(),
  description: z.number().int().min(1).max(60).nullable(),
  unit: z.number().int().min(1).max(60).nullable(),
  quantity: z.number().int().min(1).max(60).nullable(),
  workUnitPrice: z.number().int().min(1).max(60).nullable(),
  materialUnitPrice: z.number().int().min(1).max(60).nullable(),
  workTotal: z.number().int().min(1).max(60).nullable(),
  materialTotal: z.number().int().min(1).max(60).nullable(),
  combinedTotal: z.number().int().min(1).max(60).nullable(),
  section: z.number().int().min(1).max(60).nullable(),
  front: z.number().int().min(1).max(60).nullable(),
  supplyMode: z.number().int().min(1).max(60).nullable(),
});

const confirmImportSchema = z.object({
  sourceFileId: z.string().min(1),
  label: z.string().trim().min(1).max(140),
  comment: z.string().trim().max(400).default(''),
  taxBasis: z.enum(['without_vat', 'with_vat', 'with_vat_20']).default('without_vat'),
  vatRatePct: z.string().trim().max(10).optional(),
  defaultSupplyMode: z
    .enum(['contractor_supplied', 'customer_supplied', 'works_only', 'mixed'])
    .default('contractor_supplied'),
  parentVersionId: z.string().nullable().default(null),
  saveProfileName: z.string().trim().max(100).optional(),
  profile: z.object({
    name: z.string().default('Профиль'),
    sheetName: z.string().min(1),
    headerRowIndex: z.number().int().min(1),
    dataStartRowIndex: z.number().int().min(1),
    dataEndRowIndex: z.number().int().min(1).nullable(),
    includeHiddenRows: z.boolean().default(false),
    priceVariant: z.enum(['primary', 'was', 'became']).default('primary'),
    columns: columnMappingSchema,
  }),
});

const priceAdjustmentSchema = z.object({
  label: z.string().trim().min(1).max(140),
  comment: z.string().trim().max(400).optional(),
  lineIds: z.array(z.string().min(1)).min(1),
  mode: z.enum(['target_delta', 'percent']),
  value: z.string().min(1),
  targetField: z.enum(['work', 'material', 'combined', 'work_and_material']),
});

const scenarioExploreSchema = z.object({
  snapshotId: z.string().min(1).max(120).optional(),
  mode: z.enum(['fixed_resources', 'fixed_deadline', 'fixed_budget']),
  targetFinishDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  targetMarginPct: z.string().nullable().optional(),
  maxCostTotal: z.string().nullable().optional(),
  poolBounds: z.array(
    z.object({
      poolId: z.string().min(1),
      minCrews: z.number().int().min(1).max(30),
      maxCrews: z.number().int().min(1).max(30),
    }),
  ),
  allowedWorkWeeks: z
    .array(z.union([z.literal(5), z.literal(6), z.literal(7)]))
    .max(3)
    .optional(),
  maxVariants: z.number().int().min(1).max(120).optional(),
});

// Ordinary edits and read-only legacy searches need no precondition. A search
// from a preview and the subsequent candidate write both pin that preview.
function matchesVariantSnapshot(
  res: express.Response, scenario: ScenarioRecord, snapshotId: unknown, estimate: EstimateVersion | null,
): boolean {
  if (snapshotId === undefined) return true;
  if (typeof snapshotId !== 'string' || !snapshotId.trim() || snapshotId.length > 120) {
    res.status(422).json({ code: 'VALIDATION_ERROR', message: 'Некорректный ID снимка для подбора вариантов.' });
    return false;
  }
  if (snapshotId === scenario.latestSnapshot?.id) {
    if (variantEstimateIsCurrent(scenario, estimate)) return true;
    res.status(409).json({
      code: 'ESTIMATE_REVISION_CONFLICT', requestedSnapshotId: snapshotId, currentSnapshotId: snapshotId,
      message: 'Редакция связанной сметы не совпадает с расчётом. Пересчитайте сценарий по текущей смете и повторите подбор.',
    });
    return false;
  }
  res.status(409).json({
    code: 'SNAPSHOT_CONFLICT', requestedSnapshotId: snapshotId, currentSnapshotId: scenario.latestSnapshot?.id ?? null,
    message: 'Снимок сценария изменился. Обновите страницу и заново выполните подбор вариантов.',
  });
  return false;
}

const exportRequestSchema = z.object({
  mode: z.enum(['contract', 'production', 'economics', 'normalized_estimate']),
  format: z.enum(['xlsx', 'pdf']),
  scale: z.enum(['days', 'weeks', 'months']).default('months'),
  pageSize: z.enum(['A3', 'A4']).default('A3'),
  orientation: z.enum(['landscape', 'portrait']).default('landscape'),
  aggregationLevel: z.enum(['section', 'group', 'operation']).default('section'),
  includeVolumes: z.boolean().default(true),
  includeContractSums: z.boolean().default(false),
  includeMilestones: z.boolean().default(true),
  contractNumber: z.string().max(120).default(''),
  appendixTitle: z.string().max(200).default('График производства работ (ГПР)'),
  clientName: z.string().max(160).default(''),
  contractorName: z.string().max(160).default(''),
  editionDate: z.string().max(20).default(''),
  notes: z.string().max(500).default(''),
  sourceType: z.enum(['scenario', 'baseline']).default('scenario'),
  scenarioId: z.string().trim().min(1).max(120).optional(),
  baselineId: z.string().trim().min(1).max(120).optional(),
  snapshotId: z.string().trim().min(1).max(120).optional(),
}).superRefine((request, ctx) => {
  if (request.sourceType === 'scenario' && !request.snapshotId) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['snapshotId'], message: 'Для выгрузки сценария нужен ID снимка предпросмотра.' });
  }
});

const openRouterSettingsSchema = z.object({
  baseUrl: z.string().url().max(240),
  model: z.string().trim().max(160),
  timeoutSeconds: z.number().int().min(5).max(120),
  consentGiven: z.boolean(),
});

function formatZod(error: z.ZodError) {
  return {
    code: 'VALIDATION_ERROR',
    message: 'Проверьте корректность входных данных.',
    fields: error.issues.map((i) => ({
      field: i.path.join('.') || 'body',
      message: i.message,
    })),
  };
}

export function createMvpRouter(store: MvpDataStore): express.Router {
  const router = express.Router();
  // Scoped to this server lifetime: HTTP requests from an older process cannot
  // survive its restart. Each editor instance gets its own sequence namespace.
  const scenarioEditorSequences = new Map<string, Map<string, number>>();

  // --- Bootstrap ---
  router.get('/bootstrap', (_req, res) => {
    const db = store.getState();
    const activeProject = db.projects.find((p) => p.id === db.lastOpenedProjectId && !p.archived)
      ?? db.projects.find((p) => !p.archived) ?? db.projects[0] ?? null;
    const payload: MvpBootstrapResponse = {
      projects: db.projects,
      activeProjectId: activeProject?.id ?? null,
      catalog: db.catalog,
      importProfiles: db.importProfiles,
      openRouterSettings: getPublicOpenRouterSettings(db.openRouter),
      engineVersion: MVP_ENGINE_VERSION,
      storageMode: store.getStorageMode(),
      runtimeEnvironment: detectRuntimeEnvironment(),
    };
    res.json(payload);
  });

  // --- Sample synthetic XLSX download for quick testing (P1/P6) ---
  router.get('/sample-estimate.xlsx', async (_req, res, next) => {
    try {
      const { generateSyntheticEstimateWorkbook } = await import('../import/excelImporter.js');
      const buf = await generateSyntheticEstimateWorkbook();
      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      );
      res.setHeader(
        'Content-Disposition',
        'attachment; filename="BuildPlan_Synthetic_Estimate.xlsx"',
      );
      res.send(buf);
    } catch (err) {
      next(err);
    }
  });

  // --- Projects ---
  // Only an explicit navigation chooses the workspace to resume. Background
  // GETs for exports, stale reads and independent API clients must not select it.
  router.put('/settings/active-project', (req, res) => {
    const parsed = z.object({ projectId: z.string().trim().min(1).max(120) }).safeParse(req.body);
    if (!parsed.success) { res.status(422).json(formatZod(parsed.error)); return; }
    const db = store.getState();
    const project = db.projects.find((p) => p.id === parsed.data.projectId);
    if (!project) {
      res.status(404).json({ code: 'PROJECT_NOT_FOUND', message: 'Объект не найден.' });
      return;
    }
    // Archived objects can be opened explicitly, not reselected by default.
    if (!project.archived && db.lastOpenedProjectId !== project.id) {
      db.lastOpenedProjectId = project.id;
      store.persist();
    }
    res.sendStatus(204);
  });

  router.get('/projects', (_req, res) => {
    res.json({ projects: store.getState().projects });
  });

  router.post('/projects', (req, res) => {
    const parsed = createProjectSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(422).json(formatZod(parsed.error));
      return;
    }
    const db = store.getState();
    const now = new Date().toISOString();
    const projectId = `proj_${crypto.randomUUID().slice(0, 8)}`;
    const scenarioId = `scn_${crypto.randomUUID().slice(0, 8)}`;

    const project: ProjectRecord = {
      id: projectId,
      name: parsed.data.name,
      code: parsed.data.code || `ОБ-${db.projects.length + 1}`,
      clientName: parsed.data.clientName,
      contractorName: parsed.data.contractorName,
      currency: 'RUB',
      taxBasis: parsed.data.taxBasis,
      vatRatePct: parsed.data.vatRatePct,
      defaultSupplyMode: parsed.data.defaultSupplyMode,
      plannedStartDate: parsed.data.plannedStartDate,
      contractualFinishDate: parsed.data.contractualFinishDate,
      workWeekDays: parsed.data.workWeekDays,
      holidays: parsed.data.holidays,
      archived: false,
      activeEstimateVersionId: null,
      activeScenarioId: scenarioId,
      baselineId: null,
      createdAt: now,
      updatedAt: now,
    };

    const initialScenario: ScenarioRecord = {
      id: scenarioId,
      projectId,
      estimateVersionId: null,
      parentScenarioId: null,
      name: 'Базовый сценарий',
      mode: 'fixed_resources',
      isFrozen: false,
      plannedStartDate: project.plannedStartDate,
      contractualFinishDate: project.contractualFinishDate,
      workWeekDays: project.workWeekDays,
      holidays: [...project.holidays],
      taxBasis: project.taxBasis,
      vatRatePct: project.vatRatePct,
      fixedOverhead: '0',
      monthlyOverhead: '0',
      otherDirectCost: '0',
      reservePct: '5',
      targetMarginPct: '20',
      fronts: [
        {
          id: `fr_${crypto.randomUUID().slice(0, 6)}`,
          code: 'Ф-1',
          name: 'Основной фронт работ',
          releaseDate: project.plannedStartDate,
          maxCrews: 3,
          zone: 'Объект',
          notes: '',
        },
      ],
      milestones: [],
      resourcePools: structuredClone(db.catalog.resourcePools),
      operations: [],
      dependencies: [],
      latestSnapshot: null,
      createdAt: now,
      updatedAt: now,
    };
    initialScenario.latestSnapshot = calculateMvpScenario(initialScenario);

    db.projects.unshift(project);
    db.scenarios.unshift(initialScenario);
    store.persist();
    res.status(201).json({ project, scenario: initialScenario });
  });

  router.get('/projects/:projectId/workspace', (req, res) => {
    const db = store.getState();
    const project = db.projects.find((p) => p.id === req.params.projectId);
    if (!project) {
      res.status(404).json({ code: 'PROJECT_NOT_FOUND', message: 'Объект не найден.' });
      return;
    }
    const payload: ProjectWorkspaceResponse = {
      project,
      sourceFiles: db.sourceFiles.filter((f) => f.projectId === project.id),
      estimateVersions: db.estimateVersions.filter((e) => e.projectId === project.id),
      scenarios: db.scenarios.filter((s) => s.projectId === project.id),
      baselines: db.baselines.filter((b) => b.projectId === project.id),
      exports: db.exports.filter((x) => x.projectId === project.id),
    };
    res.json(payload);
  });

  router.patch('/projects/:projectId', (req, res) => {
    const db = store.getState();
    const project = db.projects.find((p) => p.id === req.params.projectId);
    if (!project) {
      res.status(404).json({ code: 'PROJECT_NOT_FOUND', message: 'Объект не найден.' });
      return;
    }
    const body = req.body as Partial<ProjectRecord>;
    // Cross-project ownership checks before mutating active references
    if (typeof body.activeEstimateVersionId === 'string') {
      const ev = db.estimateVersions.find(
        (v) => v.id === body.activeEstimateVersionId && v.projectId === project.id,
      );
      if (!ev) {
        res.status(422).json({
          code: 'OWNERSHIP_VIOLATION',
          message: 'Указанная версия сметы не принадлежит этому объекту.',
        });
        return;
      }
    }
    if (typeof body.activeScenarioId === 'string') {
      const scn = db.scenarios.find(
        (s) => s.id === body.activeScenarioId && s.projectId === project.id,
      );
      if (!scn) {
        res.status(422).json({
          code: 'OWNERSHIP_VIOLATION',
          message: 'Указанный сценарий не принадлежит этому объекту.',
        });
        return;
      }
    }

    if (typeof body.name === 'string' && body.name.trim()) project.name = body.name.trim().slice(0, 180);
    if (typeof body.clientName === 'string') project.clientName = body.clientName.trim().slice(0, 160);
    if (typeof body.contractorName === 'string') project.contractorName = body.contractorName.trim().slice(0, 160);
    if (typeof body.archived === 'boolean') project.archived = body.archived;
    if (body.taxBasis === 'without_vat' || body.taxBasis === 'with_vat' || body.taxBasis === 'with_vat_20') {
      project.taxBasis = body.taxBasis;
    }
    if (typeof body.vatRatePct === 'string') project.vatRatePct = body.vatRatePct.trim().slice(0, 10);
    if (typeof body.activeEstimateVersionId === 'string' || body.activeEstimateVersionId === null) {
      project.activeEstimateVersionId = body.activeEstimateVersionId;
    }
    if (typeof body.activeScenarioId === 'string' || body.activeScenarioId === null) {
      project.activeScenarioId = body.activeScenarioId;
    }
    project.updatedAt = new Date().toISOString();
    store.persist();
    res.json(project);
  });

  // --- P1: Excel Import Upload & Preview ---
  router.post(
    '/projects/:projectId/import/upload',
    upload.single('file'),
    async (req, res, next) => {
      try {
        const db = store.getState();
        const project = db.projects.find((p) => p.id === req.params.projectId);
        if (!project) {
          res.status(404).json({ code: 'PROJECT_NOT_FOUND', message: 'Объект не найден.' });
          return;
        }
        if (!req.file) {
          res.status(400).json({ code: 'NO_FILE', message: 'Выберите файл сметы .xlsx или .xlsm.' });
          return;
        }
        const origName = Buffer.from(req.file.originalname, 'latin1').toString('utf8');
        const ext = origName.toLowerCase();
        if (!ext.endsWith('.xlsx') && !ext.endsWith('.xlsm')) {
          res.status(422).json({
            code: 'UNSUPPORTED_FORMAT',
            message: 'Поддерживаются только файлы Excel .xlsx и .xlsm (старые .xls и PDF вне MVP).',
          });
          return;
        }

        const { inspectWorkbookBuffer } = await import('../import/excelImporter.js');
        const inspection = await inspectWorkbookBuffer(req.file.buffer);
        const sourceFile = store.saveImmutableSourceFile(
          project.id,
          origName,
          req.file.buffer,
          inspection.sha256,
          inspection.sheets.map((s) => s.name),
        );

        res.status(201).json({
          sourceFile,
          sheets: inspection.sheets,
          warnings: inspection.warnings,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  // P7: Suggest Excel sheet structure (local heuristic or optional OpenRouter on first 15 rows)
  router.post('/projects/:projectId/import/suggest-structure', async (req, res, next) => {
    try {
      const db = store.getState();
      const project = db.projects.find((p) => p.id === req.params.projectId);
      if (!project) {
        res.status(404).json({ code: 'PROJECT_NOT_FOUND', message: 'Объект не найден.' });
        return;
      }
      const body = req.body as {
        sourceFileId?: string;
        sheetName?: string;
        useOpenRouter?: boolean;
      };
      if (!body.sourceFileId) {
        res.status(422).json({ code: 'MISSING_SOURCE_FILE', message: 'Укажите sourceFileId.' });
        return;
      }
      const srcMeta = db.sourceFiles.find(
        (f) => f.id === body.sourceFileId && f.projectId === project.id,
      );
      if (!srcMeta) {
        res.status(404).json({
          code: 'SOURCE_FILE_OWNERSHIP_ERROR',
          message: 'Исходный файл не найден или принадлежит другому объекту.',
        });
        return;
      }
      const buf = store.readSourceFileBuffer(srcMeta.id);
      if (!buf) {
        res.status(404).json({ code: 'SOURCE_FILE_MISSING', message: 'Содержимое файла не найдено.' });
        return;
      }
      const { inspectWorkbookBuffer } = await import('../import/excelImporter.js');
      const inspection = await inspectWorkbookBuffer(buf);
      const sheet =
        inspection.sheets.find((s) => s.name === body.sheetName) ?? inspection.sheets[0];
      if (!sheet) {
        res.status(404).json({ code: 'SHEET_NOT_FOUND', message: 'Лист Excel не найден.' });
        return;
      }
      try {
        const suggestion = await suggestEstimateStructureWithOpenRouter(sheet, db.openRouter, {
          useOpenRouter: Boolean(body.useOpenRouter),
        });
        res.json(suggestion);
      } catch (err) {
        res.status(422).json({
          code: 'AI_STRUCTURE_ERROR',
          message: err instanceof Error ? err.message : 'Ошибка определения структуры листа.',
        });
      }
    } catch (err) {
      next(err);
    }
  });

  // Confirm Excel Import with Column Mapping -> Creates Draft/New EstimateVersion + Diff
  router.post('/projects/:projectId/import/confirm', async (req, res, next) => {
    try {
      const db = store.getState();
      const project = db.projects.find((p) => p.id === req.params.projectId);
      if (!project) {
        res.status(404).json({ code: 'PROJECT_NOT_FOUND', message: 'Объект не найден.' });
        return;
      }

      const parsed = confirmImportSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(422).json(formatZod(parsed.error));
        return;
      }

      // Ownership check: sourceFileId must belong to this project
      const srcMeta = db.sourceFiles.find((f) => f.id === parsed.data.sourceFileId);
      if (!srcMeta || srcMeta.projectId !== project.id) {
        res.status(404).json({
          code: 'SOURCE_FILE_OWNERSHIP_ERROR',
          message: 'Исходный загруженный файл не найден или принадлежит другому объекту.',
        });
        return;
      }

      if (parsed.data.parentVersionId) {
        const parentCheck = db.estimateVersions.find(
          (v) => v.id === parsed.data.parentVersionId && v.projectId === project.id,
        );
        if (!parentCheck) {
          res.status(422).json({
            code: 'OWNERSHIP_VIOLATION',
            message: 'Указанная родительская версия сметы не принадлежит этому объекту.',
          });
          return;
        }
      }

      const buf = store.readSourceFileBuffer(parsed.data.sourceFileId);
      if (!buf) {
        res.status(404).json({
          code: 'SOURCE_FILE_MISSING',
          message: 'Исходный загруженный файл не найден — загрузите книгу повторно.',
        });
        return;
      }

      const { computeEstimateDiff, parseEstimateFromWorkbook } = await import(
        '../import/excelImporter.js'
      );
      const { lines, reconciliation } = await parseEstimateFromWorkbook(buf, parsed.data.profile, {
        taxBasis: parsed.data.taxBasis,
        defaultSupplyMode: parsed.data.defaultSupplyMode,
      });

      // Local deterministic classification enrichment (does not override manual edits)
      const localMatch = matchLinesLocallyWithCatalog(lines, db.catalog);
      const matchById = new Map(localMatch.items.map((i) => [i.lineId, i]));
      for (const line of lines) {
        const m = matchById.get(line.id);
        if (m && m.workTypeCode) {
          line.workTypeCode = m.workTypeCode;
          line.groupLabel = m.groupLabel;
        }
      }

      const projectVersions = db.estimateVersions.filter((e) => e.projectId === project.id);
      const nextNum =
        projectVersions.reduce((acc, v) => Math.max(acc, v.versionNumber), 0) + 1;

      const parentVersion = parsed.data.parentVersionId
        ? projectVersions.find((v) => v.id === parsed.data.parentVersionId) ?? null
        : projectVersions[0] ?? null;

      const diffFromParent = parentVersion ? computeEstimateDiff(parentVersion, lines) : null;

      const version: EstimateVersion = {
        id: `ev_${crypto.randomUUID().slice(0, 8)}`,
        projectId: project.id,
        parentVersionId: parentVersion?.id ?? null,
        sourceFileId: parsed.data.sourceFileId,
        versionNumber: nextNum,
        status: 'draft',
        label: parsed.data.label,
        comment: parsed.data.comment,
        taxBasis: parsed.data.taxBasis,
        vatRatePct: parsed.data.vatRatePct ?? project.vatRatePct ?? '20',
        profileSnapshot: parsed.data.profile,
        lines,
        reconciliation,
        diffFromParent,
        roundingRemainder: null,
        createdAt: new Date().toISOString(),
        confirmedAt: null,
      };

      db.estimateVersions.unshift(version);
      project.activeEstimateVersionId = version.id;
      project.updatedAt = new Date().toISOString();

      if (parsed.data.saveProfileName && parsed.data.saveProfileName.trim()) {
        const newProfile: ImportProfile = {
          id: `prof_${crypto.randomUUID().slice(0, 8)}`,
          name: parsed.data.saveProfileName.trim(),
          sheetName: parsed.data.profile.sheetName,
          headerRowIndex: parsed.data.profile.headerRowIndex,
          dataStartRowIndex: parsed.data.profile.dataStartRowIndex,
          dataEndRowIndex: parsed.data.profile.dataEndRowIndex,
          includeHiddenRows: parsed.data.profile.includeHiddenRows,
          priceVariant: parsed.data.profile.priceVariant,
          columns: parsed.data.profile.columns,
          createdAt: new Date().toISOString(),
        };
        db.importProfiles.unshift(newProfile);
      }

      store.persist();
      res.status(201).json(version);
    } catch (err) {
      next(err);
    }
  });

  // Update lines in a DRAFT estimate version (confirmed versions are immutable!)
  router.put('/estimate-versions/:versionId/lines', (req, res) => {
    const db = store.getState();
    const version = db.estimateVersions.find((v) => v.id === req.params.versionId);
    if (!version) {
      res.status(404).json({ code: 'VERSION_NOT_FOUND', message: 'Версия сметы не найдена.' });
      return;
    }
    if (version.status === 'confirmed') {
      res.status(409).json({
        code: 'VERSION_IMMUTABLE',
        message: 'Подтверждённая версия сметы неизменяема. Создайте новую версию для правок.',
      });
      return;
    }
    const body = req.body as { lines?: EstimateLine[] };
    if (!Array.isArray(body.lines)) {
      res.status(422).json({ code: 'INVALID_LINES', message: 'Ожидается массив строк сметы.' });
      return;
    }
    const reconciliation = computeEstimateReconciliation(body.lines);
    if (!isDeepStrictEqual(version.lines, body.lines) || !isDeepStrictEqual(version.reconciliation, reconciliation)) {
      version.lines = body.lines;
      version.reconciliation = reconciliation;
      version.linesRevision = crypto.randomUUID();
      store.persist();
    }
    res.json(version);
  });

  // Confirm EstimateVersion (freezes it as immutable)
  router.post('/estimate-versions/:versionId/confirm', (req, res) => {
    const db = store.getState();
    const version = db.estimateVersions.find((v) => v.id === req.params.versionId);
    if (!version) {
      res.status(404).json({ code: 'VERSION_NOT_FOUND', message: 'Версия сметы не найдена.' });
      return;
    }
    version.status = 'confirmed';
    version.confirmedAt = new Date().toISOString();
    store.persist();
    res.json(version);
  });

  // P4/C10: Create new price-adjusted EstimateVersion without altering parent
  router.post('/estimate-versions/:versionId/adjust-prices', (req, res) => {
    const db = store.getState();
    const parent = db.estimateVersions.find((v) => v.id === req.params.versionId);
    if (!parent) {
      res.status(404).json({ code: 'VERSION_NOT_FOUND', message: 'Исходная версия сметы не найдена.' });
      return;
    }
    const parsed = priceAdjustmentSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(422).json(formatZod(parsed.error));
      return;
    }
    try {
      const projectVersions = db.estimateVersions.filter((v) => v.projectId === parent.projectId);
      const nextNum = projectVersions.reduce((acc, v) => Math.max(acc, v.versionNumber), 0) + 1;
      const created = createAdjustedEstimateVersion(parent, parsed.data, nextNum);
      db.estimateVersions.unshift(created);
      const proj = db.projects.find((p) => p.id === parent.projectId);
      if (proj) {
        proj.activeEstimateVersionId = created.id;
        proj.updatedAt = new Date().toISOString();
      }
      store.persist();
      res.status(201).json(created);
    } catch (err) {
      res.status(422).json({
        code: 'ADJUSTMENT_ERROR',
        message: err instanceof Error ? err.message : 'Ошибка корректировки цен.',
      });
    }
  });

  // P1/P2/P7.1: Local, OpenRouter, or Hybrid Catalog+AI Classification on EstimateVersion lines
  router.post('/estimate-versions/:versionId/classify', async (req, res) => {
    const db = store.getState();
    const version = db.estimateVersions.find((v) => v.id === req.params.versionId);
    if (!version) {
      res.status(404).json({ code: 'VERSION_NOT_FOUND', message: 'Версия сметы не найдена.' });
      return;
    }
    const body = req.body as {
      useOpenRouter?: boolean;
      mode?: 'local' | 'openrouter' | 'hybrid';
      lineIds?: string[];
    };
    const targetLines = Array.isArray(body.lineIds) && body.lineIds.length > 0
      ? version.lines.filter((l) => body.lineIds!.includes(l.id))
      : version.lines.filter((l) => l.rowType === 'work' || l.rowType === 'material' || l.rowType === 'combined');

    const effectiveMode: 'local' | 'openrouter' | 'hybrid' =
      body.mode ?? (body.useOpenRouter ? 'openrouter' : 'local');

    try {
      const result =
        effectiveMode === 'hybrid'
          ? await classifyLinesHybrid(targetLines, db.catalog, db.openRouter)
          : effectiveMode === 'openrouter'
            ? await classifyLinesWithOpenRouter(targetLines, db.catalog, db.openRouter)
            : matchLinesLocallyWithCatalog(targetLines, db.catalog);
      res.json(result);
    } catch (err) {
      res.status(422).json({
        code: 'AI_CLASSIFICATION_ERROR',
        message: err instanceof Error ? err.message : 'Ошибка классификации строк.',
      });
    }
  });

  // --- P2: Catalog CRUD ---
  router.get('/catalog', (_req, res) => {
    res.json(store.getState().catalog);
  });

  router.put('/catalog', (req, res) => {
    const db = store.getState();
    const body = req.body as Partial<typeof db.catalog>;
    if (Array.isArray(body.workTypes)) db.catalog.workTypes = body.workTypes;
    if (Array.isArray(body.norms)) db.catalog.norms = body.norms;
    if (Array.isArray(body.resourcePools)) db.catalog.resourcePools = body.resourcePools;
    if (Array.isArray(body.rates)) db.catalog.rates = body.rates;
    if (Array.isArray(body.dependencyTemplates)) db.catalog.dependencyTemplates = body.dependencyTemplates;
    store.persist();
    res.json(db.catalog);
  });

  // P7/P7.1: Save ONLY explicitly user-confirmed estimate mappings, norms, rates, and dependencies back into Catalog
  router.post('/catalog/learn-mappings', (req, res) => {
    const db = store.getState();
    const body = req.body as {
      mappings?: Array<{
        description: string;
        section?: string;
        unit?: string;
        workTypeCode?: string | null;
        newWorkTypeLabel?: string | null;
        trade?: string;
        normPerShift?: string | null;
        crewSize?: number | null;
        pieceRate?: string | null;
        confirmedByUser?: boolean;
      }>;
      dependencies?: Array<{
        predecessorWorkTypeCode: string;
        successorWorkTypeCode: string;
        lagDays: number;
        lagCalendar: 'work' | 'calendar';
        rationale: string;
        confirmedByUser?: boolean;
      }>;
    };

    const rawMappings = Array.isArray(body.mappings) ? body.mappings : [];
    const rawDeps = Array.isArray(body.dependencies) ? body.dependencies : [];

    // P7.1: NEVER save unconfirmed AI proposals as confirmed catalog entries!
    const hasUnconfirmed =
      rawMappings.some((m) => m.confirmedByUser !== true) ||
      rawDeps.some((d) => d.confirmedByUser !== true);
    if (hasUnconfirmed || (rawMappings.length === 0 && rawDeps.length === 0)) {
      res.status(422).json({
        code: 'UNCONFIRMED_CATALOG_PROPOSAL',
        message:
          'В справочник можно сохранять только явно подтверждённые пользователем позиции (confirmedByUser: true). Неподтверждённые предложения ИИ не записываются как подтверждённые.',
      });
      return;
    }

    const today = new Date().toISOString().slice(0, 10);
    let addedWorkTypes = 0;
    let addedAliases = 0;
    let addedNorms = 0;
    let addedRates = 0;
    let addedDeps = 0;

    for (const item of rawMappings) {
      const cleanDesc = (item.description ?? '').trim();
      if (!cleanDesc) continue;

      const itemUnit = item.unit?.trim() || 'шт';
      const itemUnitKey = normalizeUnitKey(itemUnit);

      let wt = item.workTypeCode
        ? db.catalog.workTypes.find((w) => w.code === item.workTypeCode) ?? null
        : null;

      if (!wt && item.newWorkTypeLabel?.trim()) {
        const codeSlug = `USR-${crypto.randomUUID().slice(0, 6).toUpperCase()}`;
        wt = {
          id: `wt_${crypto.randomUUID().slice(0, 8)}`,
          code: codeSlug,
          section: item.section?.trim() || 'Прочее',
          label: item.newWorkTypeLabel.trim().slice(0, 140),
          baseUnit: itemUnit,
          aliases: [cleanDesc.toLowerCase().slice(0, 80)],
          trade: item.trade?.trim() || 'Монтажники',
          description: `Подтверждено пользователем из сметы (${today})`,
          active: true,
        };
        db.catalog.workTypes.push(wt);
        addedWorkTypes += 1;
      } else if (wt) {
        const aliasNorm = cleanDesc.toLowerCase().slice(0, 80);
        if (!wt.aliases.some((a) => a.toLowerCase() === aliasNorm)) {
          wt.aliases.push(aliasNorm);
          addedAliases += 1;
        }
      }

      const normDec = parseStrictDecimal(item.normPerShift ?? null);
      if (wt && normDec !== null && normDec.gt(0)) {
        const targetUnit = itemUnitKey === normalizeUnitKey(wt.baseUnit) ? wt.baseUnit : itemUnit;
        const existingNorm = db.catalog.norms.find(
          (n) => n.workTypeId === wt!.id && normalizeUnitKey(n.unit) === normalizeUnitKey(targetUnit),
        );
        if (!existingNorm) {
          db.catalog.norms.push({
            id: `norm_${crypto.randomUUID().slice(0, 8)}`,
            workTypeId: wt.id,
            label: `${wt.label} (подтверждено пользователем)`,
            method: 'Стандартный',
            crewSize: Math.max(1, Math.min(50, item.crewSize ?? 4)),
            normMode: 'per_shift',
            quantityPerShift: normDec.toString(),
            personHoursPerUnit: null,
            shiftHours: '8',
            unit: targetUnit,
            source: 'confirmed',
            effectiveFrom: today,
            effectiveTo: null,
            notes: 'Сохранено после ручного подтверждения пользователем',
          });
          addedNorms += 1;
        }
      }

      const rateDec = parseStrictDecimal(item.pieceRate ?? null);
      if (wt && rateDec !== null && rateDec.gte(0)) {
        const targetUnit = itemUnitKey === normalizeUnitKey(wt.baseUnit) ? wt.baseUnit : itemUnit;
        const existingRate = db.catalog.rates.find(
          (r) =>
            r.targetId === wt!.id &&
            r.rateType === 'piece_per_unit' &&
            normalizeUnitKey(r.unit) === normalizeUnitKey(targetUnit),
        );
        if (!existingRate) {
          db.catalog.rates.push({
            id: `rate_${crypto.randomUUID().slice(0, 8)}`,
            targetType: 'work_type',
            targetId: wt.id,
            label: `Сдельная ставка — ${wt.label}`,
            rateType: 'piece_per_unit',
            amount: rateDec.toString(),
            unit: targetUnit,
            includedCharges: 'Прямая сдельная оплата',
            effectiveFrom: today,
            effectiveTo: null,
            source: 'confirmed',
            notes: 'Сохранено после ручного подтверждения пользователем',
          });
          addedRates += 1;
        }
      }
    }

    for (const dep of rawDeps) {
      const exists = db.catalog.dependencyTemplates.some(
        (d) =>
          d.predecessorWorkTypeCode === dep.predecessorWorkTypeCode &&
          d.successorWorkTypeCode === dep.successorWorkTypeCode,
      );
      if (!exists && dep.predecessorWorkTypeCode !== dep.successorWorkTypeCode) {
        db.catalog.dependencyTemplates.push({
          id: `dt_${crypto.randomUUID().slice(0, 8)}`,
          predecessorWorkTypeCode: dep.predecessorWorkTypeCode,
          successorWorkTypeCode: dep.successorWorkTypeCode,
          relation: 'FS',
          lagDays: Math.max(0, Math.min(90, dep.lagDays ?? 0)),
          lagCalendar: dep.lagCalendar ?? 'work',
          rationale: dep.rationale || 'Подтверждено пользователем',
          source: 'confirmed',
        });
        addedDeps += 1;
      }
    }

    store.persist();
    res.json({
      catalog: db.catalog,
      summary: { addedWorkTypes, addedAliases, addedNorms, addedRates, addedDeps },
    });
  });

  // --- P3/P4: Scenarios ---
  router.post('/projects/:projectId/scenarios', (req, res) => {
    const db = store.getState();
    const project = db.projects.find((p) => p.id === req.params.projectId);
    if (!project) {
      res.status(404).json({ code: 'PROJECT_NOT_FOUND', message: 'Объект не найден.' });
      return;
    }
    const body = req.body as {
      name?: string;
      cloneFromScenarioId?: string;
      estimateVersionId?: string;
      generateFromEstimate?: boolean;
    };

    // Ownership checks for cloneFromScenarioId & estimateVersionId
    if (body.cloneFromScenarioId) {
      const checkSrc = db.scenarios.find(
        (s) => s.id === body.cloneFromScenarioId && s.projectId === project.id,
      );
      if (!checkSrc) {
        res.status(422).json({
          code: 'OWNERSHIP_VIOLATION',
          message: 'Указанный исходный сценарий для клонирования не принадлежит этому объекту.',
        });
        return;
      }
    }
    if (body.estimateVersionId) {
      const checkEv = db.estimateVersions.find(
        (e) => e.id === body.estimateVersionId && e.projectId === project.id,
      );
      if (!checkEv) {
        res.status(422).json({
          code: 'OWNERSHIP_VIOLATION',
          message: 'Указанная версия сметы не принадлежит этому объекту.',
        });
        return;
      }
    }

    const now = new Date().toISOString();
    const sourceScn = body.cloneFromScenarioId
      ? db.scenarios.find((s) => s.id === body.cloneFromScenarioId && s.projectId === project.id)
      : null;

    let scenario: ScenarioRecord;
    if (sourceScn) {
      scenario = structuredClone(sourceScn);
      scenario.id = `scn_${crypto.randomUUID().slice(0, 8)}`;
      scenario.parentScenarioId = sourceScn.id;
      scenario.isFrozen = false;
      scenario.name = body.name?.trim() || `${sourceScn.name} (копия)`;
      scenario.createdAt = now;
      scenario.updatedAt = now;
      if (body.estimateVersionId) {
        scenario.estimateVersionId = body.estimateVersionId;
      }
    } else {
      scenario = {
        id: `scn_${crypto.randomUUID().slice(0, 8)}`,
        projectId: project.id,
        estimateVersionId: body.estimateVersionId ?? project.activeEstimateVersionId,
        parentScenarioId: null,
        name: body.name?.trim() || `Сценарий от ${now.slice(0, 10)}`,
        mode: 'fixed_resources',
        isFrozen: false,
        plannedStartDate: project.plannedStartDate,
        contractualFinishDate: project.contractualFinishDate,
        workWeekDays: project.workWeekDays,
        holidays: [...project.holidays],
        taxBasis: project.taxBasis,
        vatRatePct: project.vatRatePct,
        fixedOverhead: '120000',
        monthlyOverhead: '180000',
        otherDirectCost: '0',
        reservePct: '5',
        targetMarginPct: '20',
        fronts: [
          {
            id: `fr_${crypto.randomUUID().slice(0, 6)}`,
            code: 'Ф-1',
            name: 'Секция 1',
            releaseDate: project.plannedStartDate,
            maxCrews: 3,
            zone: 'Секция 1',
            notes: '',
          },
          {
            id: `fr_${crypto.randomUUID().slice(0, 6)}`,
            code: 'Ф-2',
            name: 'Секция 2',
            releaseDate: project.plannedStartDate,
            maxCrews: 2,
            zone: 'Секция 2',
            notes: '',
          },
        ],
        milestones: [],
        resourcePools: structuredClone(db.catalog.resourcePools),
        operations: [],
        dependencies: [],
        latestSnapshot: null,
        createdAt: now,
        updatedAt: now,
      };
    }

    const ev = scenario.estimateVersionId
      ? db.estimateVersions.find(
          (e) => e.id === scenario.estimateVersionId && e.projectId === project.id,
        ) ?? null
      : null;

    if (body.generateFromEstimate && ev) {
      const gen = store.generateOperationsFromEstimate(ev, scenario.fronts, scenario.resourcePools);
      scenario.fronts = gen.fronts;
      scenario.operations = gen.operations;
      scenario.dependencies = gen.dependencies;
      scenario.taxBasis = ev.taxBasis;
      scenario.vatRatePct = ev.vatRatePct;
    }

    scenario.latestSnapshot = calculateMvpScenario(scenario, { estimateVersion: ev });
    db.scenarios.unshift(scenario);
    project.activeScenarioId = scenario.id;
    project.updatedAt = now;
    store.persist();
    res.status(201).json(scenario);
  });

  // Update scenario & immediately return fresh server-side CalculationSnapshot (with requestSeq!)
  router.put('/scenarios/:scenarioId', (req, res) => {
    const db = store.getState();
    const idx = db.scenarios.findIndex((s) => s.id === req.params.scenarioId);
    if (idx === -1) {
      res.status(404).json({ code: 'SCENARIO_NOT_FOUND', message: 'Сценарий не найден.' });
      return;
    }
    const existing = db.scenarios[idx];
    if (existing.isFrozen) {
      res.status(409).json({
        code: 'SCENARIO_FROZEN',
        message: 'Зафиксированный сценарий неизменяем — создайте копию для редактирования.',
      });
      return;
    }

    const body = req.body as Partial<ScenarioRecord> & { requestSeq?: number; editorSessionId?: string; snapshotId?: string };
    const ev = existing.estimateVersionId
      ? db.estimateVersions.find(e => e.id === existing.estimateVersionId && e.projectId === existing.projectId) ?? null
      : null;
    if (!matchesVariantSnapshot(res, existing, body.snapshotId, ev)) return;
    if (body.editorSessionId !== undefined && (
      typeof body.editorSessionId !== 'string' || body.editorSessionId.length === 0 ||
      body.editorSessionId.length > 120 || !Number.isSafeInteger(body.requestSeq) || body.requestSeq! < 1
    )) {
      res.status(422).json({ code: 'VALIDATION_ERROR', message: 'Некорректный идентификатор редактора или номер изменения.' });
      return;
    }
    const editorSequences = scenarioEditorSequences.get(existing.id) ?? new Map<string, number>();
    const lastEditorSeq = body.editorSessionId ? editorSequences.get(body.editorSessionId) : undefined;
    if (lastEditorSeq !== undefined && body.requestSeq! <= lastEditorSeq) {
      res.status(409).json({
        code: 'SCENARIO_EDIT_CONFLICT',
        message: 'Уже сохранена более новая версия сценария.',
        requestSeq: body.requestSeq,
        currentRequestSeq: lastEditorSeq,
      });
      return;
    }
    const updated: ScenarioRecord = {
      ...existing,
      name: typeof body.name === 'string' && body.name.trim() ? body.name.trim() : existing.name,
      mode: body.mode ?? existing.mode,
      plannedStartDate: body.plannedStartDate ?? existing.plannedStartDate,
      contractualFinishDate:
        body.contractualFinishDate !== undefined
          ? body.contractualFinishDate
          : existing.contractualFinishDate,
      workWeekDays: body.workWeekDays ?? existing.workWeekDays,
      holidays: Array.isArray(body.holidays) ? body.holidays : existing.holidays,
      taxBasis: body.taxBasis ?? existing.taxBasis,
      vatRatePct: body.vatRatePct !== undefined ? body.vatRatePct : existing.vatRatePct,
      fixedOverhead: body.fixedOverhead ?? existing.fixedOverhead,
      monthlyOverhead: body.monthlyOverhead ?? existing.monthlyOverhead,
      overheadStartDate:
        body.overheadStartDate !== undefined ? body.overheadStartDate : existing.overheadStartDate,
      overheadEndDate:
        body.overheadEndDate !== undefined ? body.overheadEndDate : existing.overheadEndDate,
      otherDirectCost: body.otherDirectCost ?? existing.otherDirectCost,
      reservePct: body.reservePct ?? existing.reservePct,
      targetMarginPct: body.targetMarginPct ?? existing.targetMarginPct,
      fronts: Array.isArray(body.fronts) ? body.fronts : existing.fronts,
      milestones: Array.isArray(body.milestones) ? body.milestones : existing.milestones,
      resourcePools: Array.isArray(body.resourcePools) ? body.resourcePools : existing.resourcePools,
      operations: Array.isArray(body.operations) ? body.operations : existing.operations,
      dependencies: Array.isArray(body.dependencies) ? body.dependencies : existing.dependencies,
      updatedAt: new Date().toISOString(),
    };

    updated.latestSnapshot = calculateMvpScenario(updated, {
      requestSeq: typeof body.requestSeq === 'number' ? body.requestSeq : null,
      estimateVersion: ev,
    });

    db.scenarios[idx] = updated;
    store.persist();
    if (body.editorSessionId && body.requestSeq !== undefined) {
      editorSequences.set(body.editorSessionId, body.requestSeq);
      scenarioEditorSequences.set(existing.id, editorSequences);
    }
    res.json(updated);
  });

  // Freeze scenario (makes it immutable; further changes require cloning)
  router.post('/scenarios/:scenarioId/freeze', (req, res) => {
    const db = store.getState();
    const scenario = db.scenarios.find((s) => s.id === req.params.scenarioId);
    if (!scenario) {
      res.status(404).json({ code: 'SCENARIO_NOT_FOUND', message: 'Сценарий не найден.' });
      return;
    }
    scenario.isFrozen = true;
    scenario.updatedAt = new Date().toISOString();
    store.persist();
    res.json(scenario);
  });

  // Period-based schedule window loader (S-P7-3: supports multi-year schedules efficiently)
  router.get('/scenarios/:scenarioId/schedule-window', (req, res) => {
    const db = store.getState();
    const scenario = db.scenarios.find((s) => s.id === req.params.scenarioId);
    if (!scenario) {
      res.status(404).json({ code: 'SCENARIO_NOT_FOUND', message: 'Сценарий не найден.' });
      return;
    }
    const ev = scenario.estimateVersionId
      ? db.estimateVersions.find(
          (e) => e.id === scenario.estimateVersionId && e.projectId === scenario.projectId,
        ) ?? null
      : null;
    const snap = scenario.latestSnapshot ?? calculateMvpScenario(scenario, { estimateVersion: ev });
    const allDays = snap.schedule.dailyLoad;

    const from = typeof req.query.from === 'string' ? req.query.from : null;
    const to = typeof req.query.to === 'string' ? req.query.to : null;
    const offset = Math.max(0, Number(req.query.offset ?? 0) || 0);
    const limit = Math.min(365, Math.max(1, Number(req.query.limit ?? 90) || 90));

    let filtered = allDays;
    if (from) filtered = filtered.filter((d) => d.date >= from);
    if (to) filtered = filtered.filter((d) => d.date <= to);

    const slice = filtered.slice(offset, offset + limit);
    res.json({
      scenarioId: scenario.id,
      totalDays: filtered.length,
      offset,
      limit,
      dailyLoad: slice,
      monthlyLoadSummary: snap.schedule.monthlyLoadSummary ?? [],
      monthsAxis: snap.schedule.monthsAxis,
    });
  });

  // Regenerate scenario operations from its linked EstimateVersion + Catalog auto-substitution
  router.post('/scenarios/:scenarioId/generate-from-estimate', (req, res) => {
    const db = store.getState();
    const scenario = db.scenarios.find((s) => s.id === req.params.scenarioId);
    if (!scenario) {
      res.status(404).json({ code: 'SCENARIO_NOT_FOUND', message: 'Сценарий не найден.' });
      return;
    }
    if (scenario.isFrozen) {
      res.status(409).json({
        code: 'SCENARIO_FROZEN',
        message: 'Зафиксированный сценарий неизменяем — создайте копию для пересборки из сметы.',
      });
      return;
    }
    const body = req.body as { estimateVersionId?: string };
    const evId = body.estimateVersionId ?? scenario.estimateVersionId;
    const ev = evId ? db.estimateVersions.find((e) => e.id === evId) : null;
    if (!ev) {
      res.status(404).json({ code: 'VERSION_NOT_FOUND', message: 'Версия сметы не выбрана или не найдена.' });
      return;
    }
    if (ev.projectId !== scenario.projectId) {
      res.status(422).json({
        code: 'OWNERSHIP_VIOLATION',
        message: 'Указанная версия сметы принадлежит другому объекту.',
      });
      return;
    }
    scenario.estimateVersionId = ev.id;
    scenario.taxBasis = ev.taxBasis;
    scenario.vatRatePct = ev.vatRatePct;
    const gen = store.generateOperationsFromEstimate(ev, scenario.fronts, scenario.resourcePools);
    scenario.fronts = gen.fronts;
    scenario.operations = gen.operations;
    scenario.dependencies = gen.dependencies;
    scenario.updatedAt = new Date().toISOString();
    scenario.latestSnapshot = calculateMvpScenario(scenario, { estimateVersion: ev });
    store.persist();
    res.json(scenario);
  });

  // Delete scenario (strictly blocks frozen scenarios and scenarios referenced by any baseline!)
  router.delete('/scenarios/:scenarioId', (req, res) => {
    const db = store.getState();
    const idx = db.scenarios.findIndex((s) => s.id === req.params.scenarioId);
    if (idx === -1) {
      res.status(404).json({ code: 'SCENARIO_NOT_FOUND', message: 'Сценарий не найден.' });
      return;
    }
    const removed = db.scenarios[idx];
    if (removed.isFrozen) {
      res.status(409).json({
        code: 'SCENARIO_FROZEN',
        message: 'Нельзя удалить зафиксированный сценарий.',
      });
      return;
    }
    const referencedByBaseline = db.baselines.some((b) => b.scenarioId === removed.id);
    if (referencedByBaseline) {
      res.status(409).json({
        code: 'SCENARIO_REFERENCED_BY_BASELINE',
        message: 'Нельзя удалить сценарий, на основе которого утверждён базовый план.',
      });
      return;
    }
    db.scenarios.splice(idx, 1);
    const proj = db.projects.find((p) => p.id === removed.projectId);
    if (proj && proj.activeScenarioId === removed.id) {
      const next = db.scenarios.find((s) => s.projectId === proj.id);
      proj.activeScenarioId = next?.id ?? null;
    }
    store.persist();
    res.status(204).send();
  });

  // P4 / P7.1: Scenario Variant Explorer (always passes linked EstimateVersion!)
  router.post('/scenarios/:scenarioId/explore', (req, res) => {
    const db = store.getState();
    const scenario = db.scenarios.find((s) => s.id === req.params.scenarioId);
    if (!scenario) {
      res.status(404).json({ code: 'SCENARIO_NOT_FOUND', message: 'Сценарий не найден.' });
      return;
    }
    const parsed = scenarioExploreSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(422).json(formatZod(parsed.error));
      return;
    }
    const ev = scenario.estimateVersionId
      ? db.estimateVersions.find(
          (e) => e.id === scenario.estimateVersionId && e.projectId === scenario.projectId,
        ) ?? null
      : null;
    if (!matchesVariantSnapshot(res, scenario, parsed.data.snapshotId, ev)) return;
    const result = exploreScenarioVariants(scenario, parsed.data, { estimateVersion: ev });
    // Legacy, unpinned reads may explore the live draft, but cannot claim the
    // saved snapshot id unless the actual estimate inputs agree.
    res.json({ ...result, snapshotId: variantEstimateIsCurrent(scenario, ev) ? scenario.latestSnapshot!.id : null });
  });

  // P4: Approve Immutable Baseline from Scenario Snapshot
  router.post('/projects/:projectId/baselines', (req, res) => {
    const db = store.getState();
    const project = db.projects.find((p) => p.id === req.params.projectId);
    if (!project) {
      res.status(404).json({ code: 'PROJECT_NOT_FOUND', message: 'Объект не найден.' });
      return;
    }
    const parsed = z.object({
      scenarioId: z.string().min(1),
      snapshotId: z.string().min(1),
      title: z.string().optional(),
      confirmPreliminary: z.boolean().optional(),
    }).safeParse(req.body);
    if (!parsed.success) {
      res.status(422).json(formatZod(parsed.error));
      return;
    }
    const body = parsed.data;
    const scenario = db.scenarios.find(
      (s) => s.id === body.scenarioId && s.projectId === project.id,
    );
    if (!scenario) {
      res.status(404).json({ code: 'SCENARIO_NOT_FOUND', message: 'Сценарий не найден.' });
      return;
    }
    // Approval is of the displayed, persisted calculation, never a new calculation
    // against mutable estimate inputs. This is also true for frozen scenarios.
    const snap = scenario.latestSnapshot;
    if (!snap || snap.id !== body.snapshotId) {
      res.status(409).json({
        code: 'SNAPSHOT_CONFLICT',
        message: 'Снимок сценария изменился. Предпросмотр необходимо обновить и проверить перед утверждением.',
        requestedSnapshotId: body.snapshotId,
        currentSnapshotId: snap?.id ?? null,
      });
      return;
    }
    if (snap.estimateVersionId && snap.normalizedEstimate?.versionId !== snap.estimateVersionId) {
      res.status(409).json({
        code: 'NORMALIZED_ESTIMATE_SNAPSHOT_UNAVAILABLE',
        message: 'Снимок не содержит зафиксированных строк сметы. Пересчитайте сценарий (для зафиксированного — его копию), проверьте предпросмотр и утвердите новый снимок.',
      });
      return;
    }

    if (snap.status === 'invalid') {
      res.status(422).json({
        code: 'BASELINE_INVALID_SNAPSHOT',
        message: 'Нельзя утвердить базовый план с ошибками входных параметров или циклом зависимостей.',
      });
      return;
    }
    if (!snap.isComplete && !body.confirmPreliminary) {
      res.status(422).json({
        code: 'BASELINE_NEEDS_CONFIRMATION',
        message:
          'Расчёт содержит незаполненные данные или нарушение срока. Подтвердите допущения явно для утверждения базового плана.',
      });
      return;
    }

    const baseline: BaselineRecord = {
      id: `base_${crypto.randomUUID().slice(0, 8)}`,
      projectId: project.id,
      scenarioId: scenario.id,
      title:
        body.title?.trim() ||
        `Базовый план №${db.baselines.filter((b) => b.projectId === project.id).length + 1}`,
      approvedAt: new Date().toISOString(),
      snapshot: structuredClone(snap),
    };
    db.baselines.unshift(baseline);
    project.baselineId = baseline.id;
    project.updatedAt = new Date().toISOString();
    store.persist();
    res.status(201).json(baseline);
  });

  // --- P5: Exports (XLSX & PDF from Snapshot) ---
  const exportProject: express.RequestHandler = async (req, res, next) => {
    try {
      const db = store.getState();
      const project = db.projects.find((p) => p.id === req.params.projectId);
      if (!project) {
        res.status(404).json({ code: 'PROJECT_NOT_FOUND', message: 'Объект не найден.' });
        return;
      }

      const payload = req.method === 'GET'
        ? Object.fromEntries(Object.entries(req.query).map(([key, value]) => [
            key,
            ['includeVolumes', 'includeContractSums', 'includeMilestones'].includes(key) &&
              (value === 'true' || value === 'false') ? value === 'true' : value,
          ]))
        : req.body;
      const parsed = exportRequestSchema.safeParse(payload);
      if (!parsed.success) {
        res.status(422).json(formatZod(parsed.error));
        return;
      }
      const exportReq: ExportRequest = parsed.data;
      const { scenarioId, baselineId } = parsed.data;

      let snapshot: MvpCalculationSnapshot;
      let isBaseline = false;
      let selectedScenarioId: string | null = null;
      const snapshotConflict = (currentSnapshotId: string | null) => {
        res.status(409).json({
          code: 'SNAPSHOT_CONFLICT',
          message: 'Снимок сценария изменился. Обновите предпросмотр перед выгрузкой.',
          requestedSnapshotId: exportReq.snapshotId,
          currentSnapshotId,
        });
      };
      if (exportReq.sourceType === 'baseline') {
        const baseline = baselineId
          ? db.baselines.find((b) => b.id === baselineId && b.projectId === project.id)
          : db.baselines.find((b) => b.projectId === project.id && b.id === project.baselineId) ??
            db.baselines.find((b) => b.projectId === project.id);
        if (!baseline) {
          res.status(404).json({
            code: 'NO_BASELINE',
            message: 'Утверждённый базовый план не найден или принадлежит другому объекту.',
          });
          return;
        }
        snapshot = baseline.snapshot;
        isBaseline = true;
      } else {
        const scenario = scenarioId
          ? db.scenarios.find((s) => s.id === scenarioId && s.projectId === project.id)
          : db.scenarios.find((s) => s.projectId === project.id && s.id === project.activeScenarioId) ??
            db.scenarios.find((s) => s.projectId === project.id);
        if (!scenario) {
          res.status(404).json({
            code: 'NO_SCENARIO',
            message: 'Сценарий для экспорта не найден или принадлежит другому объекту.',
          });
          return;
        }
        selectedScenarioId = scenario.id;
        const latestSnapshot = scenario.latestSnapshot;
        if (!latestSnapshot || latestSnapshot.id !== exportReq.snapshotId) {
          snapshotConflict(latestSnapshot?.id ?? null);
          return;
        }
        snapshot = latestSnapshot;
      }

      if (exportReq.format === 'pdf' && (exportReq.mode === 'economics' || exportReq.mode === 'normalized_estimate')) {
        res.status(422).json({
          code: 'UNSUPPORTED_EXPORT_COMBO',
          message: 'Экономическая сводка и нормализованная смета экспортируются в формате XLSX.',
        });
        return;
      }

      if (exportReq.mode === 'normalized_estimate' &&
        (!snapshot.normalizedEstimate || snapshot.normalizedEstimate.versionId !== snapshot.estimateVersionId)) {
        res.status(409).json({
          code: 'NORMALIZED_ESTIMATE_SNAPSHOT_UNAVAILABLE',
          message: !snapshot.estimateVersionId
            ? 'К этому снимку не привязана смета. Привяжите смету и создайте новый снимок.'
            : isBaseline
              ? 'Этот базовый план создан без зафиксированных строк сметы. Для выгрузки нужен новый базовый план.'
              : 'Этот снимок создан без зафиксированных строк сметы. Пересчитайте сценарий, затем снова выгрузите смету.',
        });
        return;
      }

      const scaleIssue = scheduleExportIssue(snapshot.schedule, exportReq.mode, exportReq.scale);
      if (scaleIssue) {
        res.status(422).json(scaleIssue);
        return;
      }

      snapshot = structuredClone(snapshot);
      const exportProjectRecord = structuredClone(project);
      const { generatePdfExport, generateXlsxExport } = await import('../export/exporters.js');
      const buffer =
        exportReq.format === 'xlsx'
          ? await generateXlsxExport({
              project: exportProjectRecord,
              snapshot,
              request: exportReq,
              isBaseline,
            })
          : await generatePdfExport({
              project: exportProjectRecord,
              snapshot,
              request: exportReq,
              isBaseline,
            });

      const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
      const modeSlug =
        exportReq.mode === 'contract'
          ? 'Contract_GPR'
          : exportReq.mode === 'production'
            ? 'Production_GPR'
            : exportReq.mode === 'economics'
              ? 'Economics'
              : 'Normalized_Estimate';
      const safeCode = (project.code || 'Project').replace(/[^a-zA-Z0-9_-]/g, '_');
      const revision = snapshot.id.replace(/^snap_/, '').replace(/[^a-zA-Z0-9_-]/g, '_');
      const fileName = `BuildPlan_${safeCode}_${modeSlug}_${revision}.${exportReq.format}`;

      const artifact: ExportArtifactRecord = {
        id: `exp_${crypto.randomUUID().slice(0, 8)}`,
        projectId: project.id,
        snapshotId: snapshot.id,
        mode: exportReq.mode,
        format: exportReq.format,
        fileName,
        sha256,
        createdAt: new Date().toISOString(),
        isBaseline,
      };
      // Rendering is asynchronous; use current storage (a failed write may have
      // replaced its state) and reject any newer scenario revision before recording.
      const currentDb = store.getState();
      if (selectedScenarioId !== null) {
        const currentSnapshotId = currentDb.scenarios.find(
          (scenario) => scenario.id === selectedScenarioId && scenario.projectId === project.id,
        )?.latestSnapshot?.id ?? null;
        if (currentSnapshotId !== snapshot.id) {
          snapshotConflict(currentSnapshotId);
          return;
        }
      }
      currentDb.exports.unshift(artifact);
      if (currentDb.exports.length > 50) currentDb.exports.length = 50;
      store.persist();

      res.setHeader(
        'Content-Type',
        exportReq.format === 'xlsx'
          ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
          : 'application/pdf',
      );
      res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Export-Snapshot-Id', snapshot.id);
      res.setHeader('X-Export-Artifact-Id', artifact.id);
      res.setHeader('X-Export-Sha256', sha256);
      res.send(buffer);
    } catch (err) {
      next(err);
    }
  };
  router.post('/projects/:projectId/export', exportProject);
  router.get('/projects/:projectId/export', exportProject);

  // --- Settings (OpenRouter — API key NEVER leaves server!) ---
  router.get('/settings/openrouter', (_req, res) => {
    res.json(getPublicOpenRouterSettings(store.getState().openRouter));
  });

  router.put('/settings/openrouter', (req, res) => {
    const parsed = openRouterSettingsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(422).json(formatZod(parsed.error));
      return;
    }
    try {
      validateOpenRouterBaseUrl(parsed.data.baseUrl);
    } catch (err) {
      res.status(422).json({
        code: 'INVALID_OPENROUTER_URL',
        message:
          err instanceof Error
            ? err.message
            : 'Недопустимый адрес OpenRouter (разрешён только HTTPS на официальных доменах OpenRouter).',
      });
      return;
    }
    const db = store.getState();
    db.openRouter = parsed.data;
    store.persist();
    res.json(getPublicOpenRouterSettings(db.openRouter));
  });

  // --- P7 / P7.1 / P7.2 Storage Backup & Restore (Full archive with original estimates OR database_only) ---
  router.get('/storage/backup', (req, res, next) => {
    try {
      const scope = req.query.scope === 'database_only' ? 'database_only' : 'full';
      const envelope = store.exportBackup({ scope });
      const stamp = envelope.exportedAt.slice(0, 19).replace(/[:T]/g, '-');
      const suffix = scope === 'full' ? 'Full' : 'DBOnly';
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="BuildPlan_Backup_${suffix}_${stamp}.json"`,
      );
      streamBackupEnvelopeJson(res, envelope);
    } catch (err) {
      next(err);
    }
  });

  router.post('/storage/restore', (req, res, next) => {
    const finishRestore = (envelope: BackupEnvelope) => {
      const result = store.importBackupWithStats(envelope);
      res.json({
        status: 'restored',
        scope: result.scope,
        projectsCount: result.db.projects.length,
        scenariosCount: result.db.scenarios.length,
        estimateVersionsCount: result.db.estimateVersions.length,
        baselinesCount: result.db.baselines.length,
        restoredFilesCount: result.restoredFilesCount,
        storageMode: store.getStorageMode(),
      });
    };

    if (req.is('multipart/form-data')) {
      restoreUpload.single('file')(req, res, (uploadErr) => {
        if (uploadErr) {
          res.status(413).json({
            code: 'BACKUP_UPLOAD_ERROR',
            message:
              uploadErr instanceof Error
                ? `Ошибка загрузки файла резервной копии: ${uploadErr.message}`
                : 'Ошибка загрузки файла резервной копии.',
          });
          return;
        }
        const uploaded = req.file;
        if (!uploaded) {
          res.status(400).json({
            code: 'MISSING_BACKUP_FILE',
            message: 'Не передан файл резервной копии (поле file).',
          });
          return;
        }
        try {
          const rawBuf = fs.readFileSync(uploaded.path);
          const isGzip = rawBuf.length >= 2 && rawBuf[0] === 0x1f && rawBuf[1] === 0x8b;
          const jsonText = (isGzip ? zlib.gunzipSync(rawBuf) : rawBuf).toString('utf-8');
          let envelope: BackupEnvelope;
          try {
            envelope = JSON.parse(jsonText) as BackupEnvelope;
          } catch {
            res.status(400).json({
              code: 'INVALID_BACKUP_JSON',
              message: 'Файл резервной копии не является корректным JSON.',
            });
            return;
          }
          finishRestore(envelope);
        } catch (err) {
          next(err);
        } finally {
          try {
            fs.rmSync(uploaded.path, { force: true });
          } catch {
            // ignore temp cleanup failure
          }
        }
      });
      return;
    }

    try {
      const envelope = req.body as BackupEnvelope;
      finishRestore(envelope);
    } catch (err) {
      next(err);
    }
  });

  return router;
}

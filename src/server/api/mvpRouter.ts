import crypto from 'node:crypto';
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
  ProjectRecord,
  ProjectWorkspaceResponse,
  ScenarioRecord,
} from '../../shared/mvpContracts.js';
import {
  classifyLinesWithOpenRouter,
  getPublicOpenRouterSettings,
  matchLinesLocallyWithCatalog,
} from '../ai/openRouterAdapter.js';
import { calculateMvpScenario, MVP_ENGINE_VERSION } from '../calculation/mvpEngine.js';
import {
  computeEstimateReconciliation,
  createAdjustedEstimateVersion,
  exploreScenarioVariants,
} from '../calculation/scenarioSolver.js';
import { MvpDataStore } from '../services/mvpStore.js';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 15 * 1024 * 1024, // 15 MB max
    files: 1,
  },
});

const createProjectSchema = z.object({
  name: z.string().trim().min(1, 'Укажите название объекта').max(180),
  code: z.string().trim().max(40).default(''),
  clientName: z.string().trim().max(160).default(''),
  contractorName: z.string().trim().max(160).default(''),
  taxBasis: z.enum(['without_vat', 'with_vat_20']).default('without_vat'),
  defaultSupplyMode: z
    .enum(['contractor_supplied', 'customer_supplied', 'works_only'])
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
  taxBasis: z.enum(['without_vat', 'with_vat_20']).default('without_vat'),
  defaultSupplyMode: z
    .enum(['contractor_supplied', 'customer_supplied', 'works_only'])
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
  targetField: z.enum(['work', 'material', 'combined']),
});

const scenarioExploreSchema = z.object({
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
  maxVariants: z.number().int().min(1).max(100).optional(),
});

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

  // --- Bootstrap ---
  router.get('/bootstrap', (_req, res) => {
    const db = store.getState();
    const activeProject = db.projects.find((p) => !p.archived) ?? db.projects[0] ?? null;
    const payload: MvpBootstrapResponse = {
      projects: db.projects,
      activeProjectId: activeProject?.id ?? null,
      catalog: db.catalog,
      importProfiles: db.importProfiles,
      openRouterSettings: getPublicOpenRouterSettings(db.openRouter),
      engineVersion: MVP_ENGINE_VERSION,
      storageMode: store.getStorageMode(),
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
    if (typeof body.name === 'string' && body.name.trim()) project.name = body.name.trim().slice(0, 180);
    if (typeof body.clientName === 'string') project.clientName = body.clientName.trim().slice(0, 160);
    if (typeof body.contractorName === 'string') project.contractorName = body.contractorName.trim().slice(0, 160);
    if (typeof body.archived === 'boolean') project.archived = body.archived;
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
    version.lines = body.lines;
    version.reconciliation = computeEstimateReconciliation(version.lines);
    store.persist();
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

  // P1/P2: AI or Local Catalog Classification on EstimateVersion lines
  router.post('/estimate-versions/:versionId/classify', async (req, res) => {
    const db = store.getState();
    const version = db.estimateVersions.find((v) => v.id === req.params.versionId);
    if (!version) {
      res.status(404).json({ code: 'VERSION_NOT_FOUND', message: 'Версия сметы не найдена.' });
      return;
    }
    const body = req.body as { useOpenRouter?: boolean; lineIds?: string[] };
    const targetLines = Array.isArray(body.lineIds) && body.lineIds.length > 0
      ? version.lines.filter((l) => body.lineIds!.includes(l.id))
      : version.lines.filter((l) => l.rowType === 'work' || l.rowType === 'material' || l.rowType === 'combined');

    try {
      const result = body.useOpenRouter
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
      ? db.estimateVersions.find((e) => e.id === scenario.estimateVersionId) ?? null
      : null;

    if (body.generateFromEstimate && ev) {
      const gen = store.generateOperationsFromEstimate(ev, scenario.fronts, scenario.resourcePools);
      scenario.operations = gen.operations;
      scenario.dependencies = gen.dependencies;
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

    const body = req.body as Partial<ScenarioRecord> & { requestSeq?: number };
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
      fixedOverhead: body.fixedOverhead ?? existing.fixedOverhead,
      monthlyOverhead: body.monthlyOverhead ?? existing.monthlyOverhead,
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

    const ev = updated.estimateVersionId
      ? db.estimateVersions.find((e) => e.id === updated.estimateVersionId) ?? null
      : null;

    updated.latestSnapshot = calculateMvpScenario(updated, {
      requestSeq: typeof body.requestSeq === 'number' ? body.requestSeq : null,
      estimateVersion: ev,
    });

    db.scenarios[idx] = updated;
    store.persist();
    res.json(updated);
  });

  // Regenerate scenario operations from its linked EstimateVersion + Catalog auto-substitution
  router.post('/scenarios/:scenarioId/generate-from-estimate', (req, res) => {
    const db = store.getState();
    const scenario = db.scenarios.find((s) => s.id === req.params.scenarioId);
    if (!scenario) {
      res.status(404).json({ code: 'SCENARIO_NOT_FOUND', message: 'Сценарий не найден.' });
      return;
    }
    const body = req.body as { estimateVersionId?: string };
    const evId = body.estimateVersionId ?? scenario.estimateVersionId;
    const ev = evId ? db.estimateVersions.find((e) => e.id === evId) : null;
    if (!ev) {
      res.status(404).json({ code: 'VERSION_NOT_FOUND', message: 'Версия сметы не выбрана или не найдена.' });
      return;
    }
    scenario.estimateVersionId = ev.id;
    const gen = store.generateOperationsFromEstimate(ev, scenario.fronts, scenario.resourcePools);
    scenario.operations = gen.operations;
    scenario.dependencies = gen.dependencies;
    scenario.updatedAt = new Date().toISOString();
    scenario.latestSnapshot = calculateMvpScenario(scenario, { estimateVersion: ev });
    store.persist();
    res.json(scenario);
  });

  // Delete scenario (non-baseline)
  router.delete('/scenarios/:scenarioId', (req, res) => {
    const db = store.getState();
    const idx = db.scenarios.findIndex((s) => s.id === req.params.scenarioId);
    if (idx === -1) {
      res.status(404).json({ code: 'SCENARIO_NOT_FOUND', message: 'Сценарий не найден.' });
      return;
    }
    const removed = db.scenarios[idx];
    db.scenarios.splice(idx, 1);
    const proj = db.projects.find((p) => p.id === removed.projectId);
    if (proj && proj.activeScenarioId === removed.id) {
      const next = db.scenarios.find((s) => s.projectId === proj.id);
      proj.activeScenarioId = next?.id ?? null;
    }
    store.persist();
    res.status(204).send();
  });

  // P4: Scenario Variant Explorer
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
    const result = exploreScenarioVariants(scenario, parsed.data);
    res.json(result);
  });

  // P4: Approve Immutable Baseline from Scenario Snapshot
  router.post('/projects/:projectId/baselines', (req, res) => {
    const db = store.getState();
    const project = db.projects.find((p) => p.id === req.params.projectId);
    if (!project) {
      res.status(404).json({ code: 'PROJECT_NOT_FOUND', message: 'Объект не найден.' });
      return;
    }
    const body = req.body as { scenarioId?: string; title?: string; confirmPreliminary?: boolean };
    const scenario = db.scenarios.find(
      (s) => s.id === body.scenarioId && s.projectId === project.id,
    );
    if (!scenario) {
      res.status(404).json({ code: 'SCENARIO_NOT_FOUND', message: 'Сценарий не найден.' });
      return;
    }
    const ev = scenario.estimateVersionId
      ? db.estimateVersions.find((e) => e.id === scenario.estimateVersionId) ?? null
      : null;
    const snap = calculateMvpScenario(scenario, { estimateVersion: ev });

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
  router.post('/projects/:projectId/export', async (req, res, next) => {
    try {
      const db = store.getState();
      const project = db.projects.find((p) => p.id === req.params.projectId);
      if (!project) {
        res.status(404).json({ code: 'PROJECT_NOT_FOUND', message: 'Объект не найден.' });
        return;
      }

      const parsed = exportRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(422).json(formatZod(parsed.error));
        return;
      }
      const exportReq: ExportRequest = parsed.data;
      const bodyExtra = req.body as { scenarioId?: string; baselineId?: string };

      let snapshot = null;
      let isBaseline = false;
      let estimateVersion: EstimateVersion | null = null;

      if (exportReq.sourceType === 'baseline') {
        const baseline =
          db.baselines.find(
            (b) =>
              b.projectId === project.id &&
              (bodyExtra.baselineId ? b.id === bodyExtra.baselineId : b.id === project.baselineId),
          ) ?? db.baselines.find((b) => b.projectId === project.id);
        if (!baseline) {
          res.status(404).json({
            code: 'NO_BASELINE',
            message: 'Утверждённый базовый план не найден. Сначала утвердите базовый план или выберите текущий сценарий.',
          });
          return;
        }
        snapshot = baseline.snapshot;
        isBaseline = true;
        estimateVersion = snapshot.estimateVersionId
          ? db.estimateVersions.find((e) => e.id === snapshot!.estimateVersionId) ?? null
          : null;
      } else {
        const scenario =
          db.scenarios.find(
            (s) =>
              s.projectId === project.id &&
              (bodyExtra.scenarioId ? s.id === bodyExtra.scenarioId : s.id === project.activeScenarioId),
          ) ?? db.scenarios.find((s) => s.projectId === project.id);
        if (!scenario) {
          res.status(404).json({ code: 'NO_SCENARIO', message: 'Сценарий для экспорта не найден.' });
          return;
        }
        estimateVersion = scenario.estimateVersionId
          ? db.estimateVersions.find((e) => e.id === scenario.estimateVersionId) ?? null
          : null;
        snapshot = scenario.latestSnapshot ?? calculateMvpScenario(scenario, { estimateVersion });
      }

      if (exportReq.format === 'pdf' && (exportReq.mode === 'economics' || exportReq.mode === 'normalized_estimate')) {
        res.status(422).json({
          code: 'UNSUPPORTED_EXPORT_COMBO',
          message: 'Экономическая сводка и нормализованная смета экспортируются в формате XLSX.',
        });
        return;
      }

      const { generatePdfExport, generateXlsxExport } = await import('../export/exporters.js');
      const buffer =
        exportReq.format === 'xlsx'
          ? await generateXlsxExport({
              project,
              snapshot,
              request: exportReq,
              isBaseline,
              estimateVersion,
            })
          : await generatePdfExport({
              project,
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
      const fileName = `BuildPlan_${safeCode}_${modeSlug}_${snapshot.id.slice(0, 8)}.${exportReq.format}`;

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
      db.exports.unshift(artifact);
      if (db.exports.length > 50) db.exports.length = 50;
      store.persist();

      res.setHeader(
        'Content-Type',
        exportReq.format === 'xlsx'
          ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
          : 'application/pdf',
      );
      res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
      res.setHeader('X-Export-Artifact-Id', artifact.id);
      res.setHeader('X-Export-Sha256', sha256);
      res.send(buffer);
    } catch (err) {
      next(err);
    }
  });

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
    const db = store.getState();
    db.openRouter = parsed.data;
    store.persist();
    res.json(getPublicOpenRouterSettings(db.openRouter));
  });

  return router;
}

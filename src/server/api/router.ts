import express from 'express';
import { z } from 'zod';
import type {
  ApiErrorResponse,
  DemoBootstrapResponse,
  HealthResponse,
  P0CalculationInput,
} from '../../shared/contracts.js';
import { calculateP0Operation, ENGINE_VERSION } from '../calculation/engine.js';
import { P0ScenarioStore, SYNTHETIC_DEMO_PRESETS } from '../services/demoService.js';
import type { MvpDataStore } from '../services/mvpStore.js';
import { detectRuntimeEnvironment } from '../storage/storageAdapter.js';

const nullableTrimmedString = z
  .union([z.string(), z.null()])
  .transform((val) => {
    if (val === null) return null;
    const trimmed = val.trim();
    return trimmed === '' ? null : trimmed;
  });

const p0CalculationInputSchema = z.object({
  presetId: z.string().min(1).max(80).default('custom'),
  projectName: z.string().min(1, 'Укажите название объекта').max(160),
  operationName: z.string().min(1, 'Укажите название операции').max(160),
  trade: z.string().min(1, 'Укажите специальность').max(100),
  unit: z.string().min(1, 'Укажите единицу измерения').max(30),
  currency: z.literal('RUB').default('RUB'),
  taxBasis: z.enum(['without_vat', 'with_vat', 'with_vat_20']),
  vatRatePct: z.string().max(10).optional(),
  volume: z.string().min(1, 'Укажите объём работ'),
  normPerShift: nullableTrimmedString,
  crewSize: z.number().int().min(1, 'Минимум 1 человек в бригаде').max(500),
  shiftHours: z.string().min(1, 'Укажите длительность смены'),
  efficiencyFactor: z.string().min(1, 'Укажите коэффициент выработки'),
  assignedCrews: z.number().int().min(1, 'Минимум 1 бригада').max(500),
  maxCrewsByFront: z.number().int().min(1).max(500).nullable(),
  plannedStartDate: z.string().min(10).max(10),
  contractualFinishDate: nullableTrimmedString,
  materialDeliveryDate: nullableTrimmedString,
  workWeekDays: z.union([z.literal(5), z.literal(6), z.literal(7)]),
  holidays: z.array(z.string().min(10).max(10)).max(60).default([]),
  paymentMode: z.enum(['piecework', 'salary']),
  internalPieceRate: nullableTrimmedString,
  monthlySalaryPerWorker: nullableTrimmedString,
  salaryAssignmentDaysOverride: z.number().int().min(1).max(366).nullable(),
  contractWorkUnitRate: nullableTrimmedString,
  supplyMode: z.enum(['contractor_supplied', 'customer_supplied', 'works_only', 'mixed']),
  contractMaterialTotal: nullableTrimmedString,
  internalMaterialPurchaseCost: nullableTrimmedString,
  fixedOverhead: z.string().min(1),
  monthlyOverhead: z.string().min(1),
  otherDirectCost: z.string().min(1),
  reservePct: z.string().min(1),
  targetMarginPct: z.string().min(1),
  requestSeq: z.number().int().min(0).optional(),
});

const saveScenarioSchema = z.object({
  name: z.string().min(1, 'Введите название сценария').max(120),
  input: p0CalculationInputSchema,
});

function formatZodError(error: z.ZodError): ApiErrorResponse {
  return {
    code: 'VALIDATION_ERROR',
    message: 'Проверьте корректность входных параметров расчёта.',
    fields: error.issues.map((issue) => ({
      field: issue.path.join('.') || 'body',
      message: issue.message,
    })),
  };
}

export interface ApiRouterOptions {
  instanceId?: string;
  onGracefulShutdown?: () => void;
}

export function createApiRouter(
  store: P0ScenarioStore,
  mvpStore?: MvpDataStore,
  options?: ApiRouterOptions,
): express.Router {
  const router = express.Router();
  const instanceId = options?.instanceId ?? process.env.APP_INSTANCE_TOKEN?.trim() ?? undefined;

  router.get('/health', (_req, res) => {
    const payload: HealthResponse = {
      status: 'ok',
      app: 'BuildPlan AI',
      phase: 'MVP Hardened (P0–P7.2)',
      engineVersion: ENGINE_VERSION,
      storageMode: mvpStore ? mvpStore.getStorageMode() : store.getStorageMode(),
      runtimeEnvironment: detectRuntimeEnvironment(),
      ...(instanceId ? { instanceId } : {}),
      nodeVersion: process.version,
      timestamp: new Date().toISOString(),
    };
    res.json(payload);
  });

  if (instanceId && options?.onGracefulShutdown) {
    router.post('/internal/shutdown', (req, res) => {
      const provided = String(req.headers['x-buildplan-instance-token'] ?? '').trim();
      if (!provided || provided !== instanceId) {
        res.status(403).json({
          code: 'FORBIDDEN_SHUTDOWN',
          message: 'Некорректный токен экземпляра BuildPlan AI.',
        });
        return;
      }
      res.status(202).json({ status: 'shutting_down' });
      setTimeout(() => {
        options.onGracefulShutdown?.();
      }, 40);
    });
  }

  router.get('/demo/p0', (_req, res) => {
    const defaultPreset = SYNTHETIC_DEMO_PRESETS[0];
    const initialSnapshot = calculateP0Operation(defaultPreset.input);
    const payload: DemoBootstrapResponse = {
      presets: SYNTHETIC_DEMO_PRESETS,
      defaultPresetId: defaultPreset.id,
      initialSnapshot,
      savedScenarios: store.list(),
    };
    res.json(payload);
  });

  router.post('/demo/p0/calculate', (req, res) => {
    const parsed = p0CalculationInputSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(422).json(formatZodError(parsed.error));
      return;
    }
    const input: P0CalculationInput = parsed.data;
    const snapshot = calculateP0Operation(input);
    res.json(snapshot);
  });

  router.get('/demo/p0/scenarios', (_req, res) => {
    res.json({ scenarios: store.list() });
  });

  router.post('/demo/p0/scenarios', (req, res) => {
    const parsed = saveScenarioSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(422).json(formatZodError(parsed.error));
      return;
    }
    const saved = store.save(parsed.data.name, parsed.data.input);
    res.status(201).json(saved);
  });

  router.delete('/demo/p0/scenarios/:id', (req, res) => {
    const deleted = store.remove(req.params.id);
    if (!deleted) {
      const err: ApiErrorResponse = {
        code: 'SCENARIO_NOT_FOUND',
        message: 'Сценарий с указанным идентификатором не найден.',
      };
      res.status(404).json(err);
      return;
    }
    res.status(204).send();
  });

  return router;
}

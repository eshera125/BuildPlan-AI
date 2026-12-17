import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import type {
  CatalogState,
  EstimateLine,
  EstimateVersion,
  ScenarioOperation,
  ScenarioRecord,
} from '../src/shared/mvpContracts.js';
import {
  classifyLinesHybrid,
  classifyLinesWithOpenRouter,
  matchLinesLocallyWithCatalog,
  type OpenRouterTransport,
} from '../src/server/ai/openRouterAdapter.js';
import { createApiAppWithLifecycle } from '../src/server/app.js';
import { calculateMvpScenario } from '../src/server/calculation/mvpEngine.js';
import { generateOperationsFromEstimatePure } from '../src/server/calculation/operationGenerator.js';
import {
  computeEstimateReconciliation,
  createAdjustedEstimateVersion,
  exploreScenarioVariants,
} from '../src/server/calculation/scenarioSolver.js';
import { MvpDataStore } from '../src/server/services/mvpStore.js';
import { SqliteMvpStorage } from '../src/server/storage/sqliteStorage.js';

function makeLine(overrides: Partial<EstimateLine> & { id: string }): EstimateLine {
  return {
    logicalLineKey: overrides.id,
    sourceSheet: 'Смета',
    sourceRow: 5,
    code: '1.1',
    description: 'Монтаж кабельной трассы',
    originalUnit: 'м',
    normalizedUnit: 'м',
    section: 'ЭОМ',
    front: '',
    rowType: 'work',
    quantity: '100',
    workUnitPrice: '1000.00',
    materialUnitPrice: '500.00',
    workTotal: '100000.00',
    materialTotal: '50000.00',
    combinedTotal: '150000.00',
    supplyMode: 'contractor_supplied',
    taxBasis: 'without_vat',
    hasFormula: false,
    missingCachedValue: false,
    mismatchWarning: null,
    confidence: 'high',
    workTypeCode: null,
    groupLabel: null,
    notes: '',
    ...overrides,
  };
}

function makeEstimateVersion(lines: EstimateLine[], overrides?: Partial<EstimateVersion>): EstimateVersion {
  return {
    id: 'ev_p71',
    projectId: 'proj_p71',
    parentVersionId: null,
    sourceFileId: null,
    versionNumber: 1,
    status: 'confirmed',
    label: 'Смета v1',
    comment: '',
    taxBasis: 'without_vat',
    vatRatePct: '20',
    profileSnapshot: null,
    lines,
    reconciliation: computeEstimateReconciliation(lines),
    diffFromParent: null,
    roundingRemainder: null,
    createdAt: '2027-01-01T00:00:00.000Z',
    confirmedAt: '2027-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeScenario(overrides?: Partial<ScenarioRecord>): ScenarioRecord {
  const now = '2027-01-01T00:00:00.000Z';
  return {
    id: 'scn_p71',
    projectId: 'proj_p71',
    estimateVersionId: 'ev_p71',
    parentScenarioId: null,
    name: 'Сценарий P7.1',
    mode: 'fixed_resources',
    isFrozen: false,
    plannedStartDate: '2027-02-01',
    contractualFinishDate: '2027-02-28',
    workWeekDays: 7,
    holidays: [],
    taxBasis: 'without_vat',
    vatRatePct: '20',
    fixedOverhead: '0',
    monthlyOverhead: '0',
    otherDirectCost: '0',
    reservePct: '0',
    targetMarginPct: '20',
    fronts: [
      { id: 'f1', code: 'F1', name: 'Фронт 1', releaseDate: null, maxCrews: 2, zone: 'Z1', notes: '' },
    ],
    milestones: [],
    resourcePools: [
      {
        id: 'p_sal',
        name: 'Штатная бригада',
        trade: 'Электромонтажники',
        crewSize: 4,
        paymentMode: 'salary',
        staffingType: 'permanent_staff',
        retentionMode: 'project_span',
        availableCrews: 1,
        monthlySalaryPerWorker: '120000',
        defaultPieceRate: null,
        availabilityStart: null,
        availabilityEnd: null,
        applicableWorkTypeIds: [],
        notes: '',
      },
    ],
    operations: [],
    dependencies: [],
    latestSnapshot: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeOp(overrides: Partial<ScenarioOperation> & { id: string }): ScenarioOperation {
  return {
    code: overrides.id.toUpperCase(),
    section: 'ЭОМ',
    groupLabel: 'Группа 1',
    label: `Операция ${overrides.id}`,
    workTypeId: null,
    trade: 'Электромонтажники',
    frontId: 'f1',
    unit: 'м',
    volume: '100',
    allocations: [],
    normPerShift: '20',
    normSource: 'confirmed',
    crewSize: 4,
    shiftHours: '8',
    efficiencyFactor: '1',
    maxCrewsByFront: 2,
    resourcePoolId: 'p_sal',
    assignedCrews: 1,
    paymentMode: 'salary',
    internalPieceRate: null,
    pieceRateSource: 'confirmed',
    monthlySalaryPerWorker: '120000',
    supplyMode: 'contractor_supplied',
    contractWorkTotal: '100000.00',
    contractMaterialTotal: '50000.00',
    contractCombinedTotal: '0.00',
    informationalCustomerMaterial: null,
    internalMaterialPurchaseCost: '50000.00',
    materialCostSource: 'confirmed',
    milestoneIds: [],
    notes: '',
    ...overrides,
  };
}

describe('P7.1 Regression — 1. Price adjustment with separate work/material/combined columns', () => {
  it('updates dependent combinedTotal ("Всего") when adjusting workTotal, keeping contract total exact and mismatchCount = 0', () => {
    const parent = makeEstimateVersion([
      makeLine({
        id: 'l1',
        quantity: '100',
        workUnitPrice: '3000.00',
        materialUnitPrice: '1000.00',
        workTotal: '300000.00',
        materialTotal: '100000.00',
        combinedTotal: '400000.00',
      }),
      makeLine({
        id: 'l2',
        quantity: '100',
        workUnitPrice: '1000.00',
        materialUnitPrice: '1000.00',
        workTotal: '100000.00',
        materialTotal: '100000.00',
        combinedTotal: '200000.00',
      }),
    ]);

    expect(parent.reconciliation.computedContractTotal).toBe('600000.00');

    const adjusted = createAdjustedEstimateVersion(
      parent,
      {
        label: 'v2 +400k работы',
        lineIds: ['l1', 'l2'],
        mode: 'target_delta',
        value: '400000',
        targetField: 'work',
      },
      2,
    );

    expect(adjusted.lines[0].workTotal).toBe('600000.00');
    expect(adjusted.lines[0].materialTotal).toBe('100000.00');
    // Dependent control total "Всего" MUST be updated to 700000.00!
    expect(adjusted.lines[0].combinedTotal).toBe('700000.00');
    expect(adjusted.lines[1].workTotal).toBe('200000.00');
    expect(adjusted.lines[1].combinedTotal).toBe('300000.00');
    expect(adjusted.reconciliation.computedContractTotal).toBe('1000000.00');
    expect(adjusted.reconciliation.mismatchCount).toBe(0);
  });

  it('forbids directly adjusting control column combinedTotal when separate work/material columns exist, and supports explicit work_and_material split', () => {
    const parent = makeEstimateVersion([
      makeLine({
        id: 'l1',
        quantity: '100',
        workUnitPrice: '3000.00',
        materialUnitPrice: '1000.00',
        workTotal: '300000.00',
        materialTotal: '100000.00',
        combinedTotal: '400000.00',
      }),
    ]);

    // Direct adjustment of redundant "combined" control column MUST throw!
    expect(() =>
      createAdjustedEstimateVersion(
        parent,
        {
          label: 'bad combined adjust',
          lineIds: ['l1'],
          mode: 'target_delta',
          value: '100000',
          targetField: 'combined',
        },
        2,
      ),
    ).toThrow(/работ|материал|контрольн|Всего/i);

    // Explicit proportional split across work_and_material MUST move contract total by exact +100000.00!
    const splitAdjusted = createAdjustedEstimateVersion(
      parent,
      {
        label: 'v2 +100k split',
        lineIds: ['l1'],
        mode: 'target_delta',
        value: '100000',
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        targetField: 'work_and_material' as any,
      },
      2,
    );

    expect(splitAdjusted.lines[0].workTotal).toBe('375000.00');
    expect(splitAdjusted.lines[0].materialTotal).toBe('125000.00');
    expect(splitAdjusted.lines[0].combinedTotal).toBe('500000.00');
    expect(splitAdjusted.reconciliation.computedContractTotal).toBe('500000.00');
    expect(splitAdjusted.reconciliation.mismatchCount).toBe(0);
  });
});

describe('P7.1 Regression — 2. Unknown volumes, missing cached Excel formulas & unknown contract sums', () => {
  it('never turns unknown quantity (null) into confirmed 0 and never marks scenario complete when estimate has unresolved errors', () => {
    const lineUnknownQty = makeLine({
      id: 'l_null_qty',
      quantity: null,
      workUnitPrice: '1000.00',
      materialUnitPrice: null,
      workTotal: '100000.00',
      materialTotal: null,
      combinedTotal: null,
      hasFormula: true,
      missingCachedValue: true,
    });
    const lineUnknownMoney = makeLine({
      id: 'l_null_money',
      quantity: '50',
      workUnitPrice: null,
      materialUnitPrice: null,
      workTotal: null,
      materialTotal: null,
      combinedTotal: null,
    });

    const ev = makeEstimateVersion([lineUnknownQty, lineUnknownMoney]);
    const catalog: CatalogState = {
      workTypes: [],
      norms: [],
      resourcePools: [],
      rates: [],
      dependencyTemplates: [],
    };

    const generated = generateOperationsFromEstimatePure(ev, [], catalog.resourcePools, catalog);
    const opForNullQty = generated.operations.find((o) =>
      o.allocations.some((a) => a.estimateLineId === 'l_null_qty'),
    );
    expect(opForNullQty).toBeDefined();
    // Must not silently become confirmed '0' without flagging unknown volume!
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect((opForNullQty as any).volumeUnknown).toBe(true);

    const scn = makeScenario({
      operations: [
        makeOp({
          id: 'op1',
          volume: '100',
          allocations: [
            {
              estimateLineId: 'l_null_qty',
              quantityShare: '100',
              contractWorkValue: '100000.00',
              contractMaterialValue: '0.00',
              contractCombinedValue: '0.00',
              role: 'work',
              conversionFactor: '1',
            },
          ],
          contractWorkTotal: '100000.00',
          contractMaterialTotal: '0.00',
          internalMaterialPurchaseCost: '0.00',
        }),
      ],
    });

    const snap = calculateMvpScenario(scn, { estimateVersion: ev });
    expect(snap.status).not.toBe('complete');
    expect(snap.isComplete).toBe(false);
    expect(
      snap.diagnostics.some(
        (d) =>
          d.code === 'ESTIMATE_MISSING_CACHED_VALUES' ||
          d.code === 'ESTIMATE_UNKNOWN_VOLUME' ||
          d.code === 'ESTIMATE_UNKNOWN_AMOUNT',
      ),
    ).toBe(true);
  });
});

describe('P7.1 Regression — 3. Explorer passes EstimateVersion and separates preliminary vs confirmed feasibility', () => {
  it('exploreScenarioVariants with skipped estimate line never marks incomplete variant as confirmed feasible', () => {
    const ev = makeEstimateVersion([
      makeLine({
        id: 'l1',
        workTotal: '500000.00',
        materialTotal: '0.00',
        combinedTotal: '500000.00',
      }),
      makeLine({
        id: 'l2_skipped',
        code: '1.2',
        description: 'Пропущенная в операциях работа',
        workTotal: '300000.00',
        materialTotal: '0.00',
        combinedTotal: '300000.00',
      }),
    ]);

    const scn = makeScenario({
      contractualFinishDate: '2027-02-28',
      operations: [
        makeOp({
          id: 'op1',
          volume: '100',
          normPerShift: '20',
          contractWorkTotal: '500000.00',
          contractMaterialTotal: '0.00',
          internalMaterialPurchaseCost: '0.00',
          allocations: [
            {
              estimateLineId: 'l1',
              quantityShare: '100',
              contractWorkValue: '500000.00',
              contractMaterialValue: '0.00',
              contractCombinedValue: '0.00',
              role: 'work',
              conversionFactor: '1',
            },
          ],
        }),
      ],
    });

    // Pass estimateVersion into exploreScenarioVariants
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const explored = (exploreScenarioVariants as any)(
      scn,
      {
        mode: 'fixed_deadline',
        targetFinishDate: '2027-02-28',
        poolBounds: [{ poolId: 'p_sal', minCrews: 1, maxCrews: 2 }],
        maxVariants: 10,
      },
      { estimateVersion: ev },
    );

    expect(explored.confirmedFeasibleCount).toBe(0);
    expect(explored.candidates.every((c: { feasibilityStatus?: string }) => c.feasibilityStatus !== 'confirmed')).toBe(
      true,
    );
    expect(explored.candidates.every((c: { meetsTarget: boolean }) => c.meetsTarget === false)).toBe(true);
  });

  it('POST /api/v1/mvp/scenarios/:id/explore enforces EstimateVersion audit and does not mark unallocated scenario confirmed feasible', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-p71-explore-'));
    let appHandle: ReturnType<typeof createApiAppWithLifecycle> | null = null;
    try {
      appHandle = createApiAppWithLifecycle({ dataDir: tmpDir });
      const app = appHandle.app;
      const boot = await request(app).get('/api/v1/mvp/bootstrap');
      const projectId = boot.body.projects[0].id as string;
      const ws = await request(app).get(`/api/v1/mvp/projects/${projectId}/workspace`);
      const scenario = ws.body.scenarios[0] as ScenarioRecord;

      // Remove one operation so its estimate line becomes skipped/unallocated
      const trimmedOps = scenario.operations.slice(0, Math.max(1, scenario.operations.length - 1));
      const putRes = await request(app)
        .put(`/api/v1/mvp/scenarios/${scenario.id}`)
        .send({ operations: trimmedOps, dependencies: [] });
      expect(putRes.status).toBe(200);

      const expRes = await request(app)
        .post(`/api/v1/mvp/scenarios/${scenario.id}/explore`)
        .send({
          mode: 'fixed_deadline',
          targetFinishDate: '2027-12-31',
          poolBounds: scenario.resourcePools.slice(0, 1).map((p) => ({
            poolId: p.id,
            minCrews: 1,
            maxCrews: 2,
          })),
          maxVariants: 6,
        });
      expect(expRes.status).toBe(200);
      expect(expRes.body.confirmedFeasibleCount).toBe(0);
      expect(
        expRes.body.candidates.every(
          (c: { feasibilityStatus?: string; meetsTarget: boolean }) =>
            c.feasibilityStatus !== 'confirmed' && c.meetsTarget === false,
        ),
      ).toBe(true);
    } finally {
      appHandle?.closeStorage();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('P7.1 Regression — 4. No unrelated pools[0] fallback & strict unit compatibility', () => {
  it('never assigns unrelated pools[0] and never applies mismatched-unit norms/rates as confirmed', () => {
    const catalog: CatalogState = {
      workTypes: [
        {
          id: 'wt_eom',
          code: 'EOM-CABLE',
          section: 'ЭОМ',
          label: 'Прокладка кабеля',
          baseUnit: 'м',
          aliases: ['кабель', 'прокладка кабеля'],
          trade: 'Электромонтажники',
          description: '',
          active: true,
        },
        {
          id: 'wt_roof',
          code: 'ROOF-MEMB',
          section: 'Кровля',
          label: 'Устройство мембранной кровли',
          baseUnit: 'м²',
          aliases: ['кровля', 'мембрана'],
          trade: 'Кровельщики',
          description: '',
          active: true,
        },
      ],
      norms: [
        {
          id: 'n_eom',
          workTypeId: 'wt_eom',
          label: 'Норма кабель м',
          method: '',
          crewSize: 2,
          normMode: 'per_shift',
          quantityPerShift: '150',
          personHoursPerUnit: null,
          shiftHours: '8',
          unit: 'м',
          source: 'confirmed',
          effectiveFrom: '2027-01-01',
          effectiveTo: null,
          notes: '',
        },
        {
          id: 'n_roof',
          workTypeId: 'wt_roof',
          label: 'Норма кровля м²',
          method: '',
          crewSize: 4,
          normMode: 'per_shift',
          quantityPerShift: '80',
          personHoursPerUnit: null,
          shiftHours: '8',
          unit: 'м²',
          source: 'confirmed',
          effectiveFrom: '2027-01-01',
          effectiveTo: null,
          notes: '',
        },
      ],
      resourcePools: [
        {
          id: 'pool_elec_only',
          name: 'Бригада электриков',
          trade: 'Электромонтажники',
          crewSize: 2,
          paymentMode: 'piecework',
          staffingType: 'piecework',
          availableCrews: 2,
          monthlySalaryPerWorker: null,
          defaultPieceRate: '300',
          availabilityStart: null,
          availabilityEnd: null,
          applicableWorkTypeIds: ['wt_eom'],
          notes: '',
        },
      ],
      rates: [
        {
          id: 'r_eom',
          targetType: 'work_type',
          targetId: 'wt_eom',
          label: 'Расценка кабель м',
          rateType: 'piece_per_unit',
          amount: '120',
          unit: 'м',
          includedCharges: '',
          effectiveFrom: '2027-01-01',
          effectiveTo: null,
          source: 'confirmed',
          notes: '',
        },
      ],
      dependencyTemplates: [],
    };

    const ev = makeEstimateVersion([
      // Line 1: Roofing — NO roofing pool exists in catalog! Must NOT inherit pool_elec_only!
      makeLine({
        id: 'l_roof',
        section: 'Кровля',
        description: 'Устройство мембранной кровли',
        originalUnit: 'м²',
        normalizedUnit: 'м²',
        workTypeCode: 'ROOF-MEMB',
        quantity: '200',
      }),
      // Line 2: Cable matched to wt_eom, but unit is 'шт' whereas norm & rate are in 'м'!
      makeLine({
        id: 'l_cable_pcs',
        section: 'ЭОМ',
        description: 'Прокладка кабеля (комплект)',
        originalUnit: 'шт',
        normalizedUnit: 'шт',
        workTypeCode: 'EOM-CABLE',
        quantity: '10',
      }),
    ]);

    const gen = generateOperationsFromEstimatePure(ev, [], catalog.resourcePools, catalog);
    const roofOp = gen.operations.find((o) =>
      o.allocations.some((a) => a.estimateLineId === 'l_roof'),
    )!;
    expect(roofOp.resourcePoolId).toBeNull();
    expect(roofOp.pieceRateSource).toBe('missing');
    expect(roofOp.internalPieceRate).toBeNull();

    const cablePcsOp = gen.operations.find((o) =>
      o.allocations.some((a) => a.estimateLineId === 'l_cable_pcs'),
    )!;
    // Unit mismatch ('шт' vs 'м') MUST prevent auto-applying norm and piece rate!
    expect(cablePcsOp.normPerShift).toBeNull();
    expect(cablePcsOp.normSource).toBe('missing');
    expect(cablePcsOp.internalPieceRate).toBeNull();
    expect(cablePcsOp.pieceRateSource).toBe('missing');

    // Local catalog matcher must also flag unit mismatch (never high-confidence confirmed match)
    const localMatch = matchLinesLocallyWithCatalog([ev.lines[1]], catalog);
    const matchedItem = localMatch.items.find((i) => i.lineId === 'l_cable_pcs');
    if (matchedItem) {
      expect(matchedItem.needsReview).toBe(true);
      expect(matchedItem.normId).toBeNull();
    }
  });
});

describe('P7.1 Regression — 5. Hybrid matching & reviewable catalog learning', () => {
  it('POST /catalog/learn-mappings refuses to store unconfirmed AI proposals as confirmed, and saves explicitly confirmed edited items', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-p71-learn-'));
    let appHandle: ReturnType<typeof createApiAppWithLifecycle> | null = null;
    try {
      appHandle = createApiAppWithLifecycle({ dataDir: tmpDir });
      const app = appHandle.app;

      // Attempt to learn without confirmedByUser: true -> MUST NOT become source: 'confirmed'
      const unconfirmedRes = await request(app)
        .post('/api/v1/mvp/catalog/learn-mappings')
        .send({
          mappings: [
            {
              description: 'Устройство наливного пола',
              newWorkTypeLabel: 'Наливной пол',
              section: 'Отделка',
              unit: 'м²',
              normPerShift: '90',
              crewSize: 3,
              pieceRate: '450',
              confirmedByUser: false,
            },
          ],
        });
      expect(unconfirmedRes.status).toBe(422);

      // Explicitly confirmed edited mapping -> MUST save cleanly as confirmed!
      const confirmedRes = await request(app)
        .post('/api/v1/mvp/catalog/learn-mappings')
        .send({
          mappings: [
            {
              description: 'Устройство наливного пола',
              newWorkTypeLabel: 'Наливной пол',
              section: 'Отделка',
              unit: 'м²',
              normPerShift: '95',
              crewSize: 3,
              pieceRate: '480',
              confirmedByUser: true,
            },
          ],
        });
      expect(confirmedRes.status).toBe(200);
      expect(confirmedRes.body.summary.addedWorkTypes).toBe(1);
      expect(confirmedRes.body.summary.addedNorms).toBe(1);
      expect(confirmedRes.body.summary.addedRates).toBe(1);
    } finally {
      appHandle?.closeStorage();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('classifyLinesHybrid keeps confirmed local matches offline and sends ONLY unknown/ambiguous lines to OpenRouter as unconfirmed proposals', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-p71-hybrid-'));
    let store: MvpDataStore | null = null;
    try {
      store = new MvpDataStore(tmpDir);
      const catalog = store.getState().catalog;
      const knownLine = store.getState().estimateVersions[0].lines.find(
        (l) => l.rowType === 'work' && l.workTypeCode === 'EOM-CABLE-SMALL',
      )!;
      const unknownLine = makeLine({
        id: 'l_exotic_hybrid',
        section: 'Спецработы',
        description: 'Устройство редкого акустического напыления потолка',
        originalUnit: 'м²',
        normalizedUnit: 'м²',
        workTypeCode: null,
      });

      const sentLineIds: string[] = [];
      const fakeTransport: OpenRouterTransport = async (req) => {
        const parsed = JSON.parse(req.userPayload) as {
          estimate_lines: Array<{ line_id: string }>;
        };
        for (const el of parsed.estimate_lines) sentLineIds.push(el.line_id);
        return {
          status: 200,
          bodyText: JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    items: parsed.estimate_lines.map((el) => ({
                      line_id: el.line_id,
                      row_type: 'work',
                      section: 'Спецработы',
                      group_label: 'Акустическое напыление',
                      work_type_code: null,
                      proposed_work_type: 'Акустическое напыление потолка',
                      norm_id: null,
                      proposed_norm_per_shift: '60',
                      proposed_crew_size: 3,
                      proposed_piece_rate: '650',
                      proposed_operation_label: 'Акустическое напыление',
                      confidence: 'medium',
                      rationale: 'Предложение ИИ для неизвестной позиции',
                      needs_review: true,
                    })),
                  }),
                },
              },
            ],
          }),
        };
      };

      const res = await classifyLinesHybrid(
        [knownLine, unknownLine],
        catalog,
        {
          baseUrl: 'https://openrouter.ai/api/v1',
          model: 'test/model',
          timeoutSeconds: 15,
          consentGiven: true,
        },
        { apiKeyOverride: 'sk-test', transport: fakeTransport },
      );

      expect(res.usedProvider).toBe('hybrid');
      // ONLY unknownLine should be sent to OpenRouter; knownLine must stay local!
      expect(sentLineIds).toEqual([unknownLine.id]);
      const knownOut = res.items.find((i) => i.lineId === knownLine.id)!;
      const unknownOut = res.items.find((i) => i.lineId === unknownLine.id)!;
      expect(knownOut.source).toBe('catalog_rule');
      expect(knownOut.confirmationStatus).toBe('confirmed');
      expect(unknownOut.source).toBe('openrouter_ai');
      expect(unknownOut.confirmationStatus).toBe('unconfirmed_proposal');
      expect(unknownOut.needsReview).toBe(true);
    } finally {
      store?.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('P7.1 Regression — 6. Pre-front salaried mobilization idle & independent monthly overhead period', () => {
  it('accrues pre-front paid idle for salaried staff mobilized before delayed front release, without duplicating salary across ops', () => {
    // Feb 2027 (7-day week = 28 days). Planned start & mobilization: Feb 1.
    // Front opens Feb 15! Op runs 14 shifts: Feb 15..Feb 28.
    // 4 workers * 120 000 = 480 000 ₽ for full Feb: 240 000 productive + 240 000 paid idle!
    const scn = makeScenario({
      plannedStartDate: '2027-02-01',
      contractualFinishDate: '2027-02-28',
      workWeekDays: 7,
      monthlyOverhead: '200000',
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      overheadStartDate: '2027-02-01' as any,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      overheadEndDate: '2027-02-28' as any,
      fronts: [
        {
          id: 'f_delayed',
          code: 'FD',
          name: 'Фронт с задержкой',
          releaseDate: '2027-02-15',
          maxCrews: 2,
          zone: 'Z1',
          notes: '',
        },
      ],
      resourcePools: [
        {
          id: 'p_temp_mob',
          name: 'Привлечённые монтажники',
          trade: 'Электромонтажники',
          crewSize: 4,
          paymentMode: 'salary',
          staffingType: 'temporary_staff',
          availableCrews: 1,
          monthlySalaryPerWorker: '120000',
          defaultPieceRate: null,
          availabilityStart: null,
          availabilityEnd: null,
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          retentionStart: '2027-02-01' as any,
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          retentionEnd: '2027-02-28' as any,
          applicableWorkTypeIds: [],
          notes: '',
        },
      ],
      operations: [
        makeOp({
          id: 'op_delayed',
          frontId: 'f_delayed',
          resourcePoolId: 'p_temp_mob',
          volume: '1400',
          normPerShift: '100', // 14 shifts: Feb 15..Feb 28
          contractWorkTotal: '900000.00',
          contractMaterialTotal: '0.00',
          internalMaterialPurchaseCost: '0.00',
        }),
      ],
    });

    const snap = calculateMvpScenario(scn);
    expect(snap.schedule.workStartDate).toBe('2027-02-15');
    expect(snap.schedule.workFinishDate).toBe('2027-02-28');
    // Full month retention: 4 * 120 000 = 480 000 ₽
    expect(snap.economics.costSalary).toBe('480000.00');
    // Half of Feb (Feb 1..14) is pre-front paid idle = 240 000 ₽!
    expect(snap.economics.costSalaryPaidIdle).toBe('240000.00');
    // Independent monthly overhead period covers full Feb 1..28 = 200 000 ₽!
    expect(snap.economics.costOverheadTime).toBe('200000.00');
  });
});

describe('P7.1 Regression — 7. Full backup/restore with uploads, mandatory pre-restore guard, OpenRouter HTTPS allowlist & Windows start', () => {
  it('full backup embeds uploaded .xlsx files and restores exact bytes + SHA-256 into a clean directory', async () => {
    const dirA = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-p71-bkp-a-'));
    const dirB = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-p71-bkp-b-'));
    let appAHandle: ReturnType<typeof createApiAppWithLifecycle> | null = null;
    let appBHandle: ReturnType<typeof createApiAppWithLifecycle> | null = null;
    let storeB: MvpDataStore | null = null;
    try {
      appAHandle = createApiAppWithLifecycle({ dataDir: dirA });
      const appA = appAHandle.app;
      const boot = await request(appA).get('/api/v1/mvp/bootstrap');
      const projectId = boot.body.projects[0].id as string;

      const sampleRes = await request(appA)
        .get('/api/v1/mvp/sample-estimate.xlsx')
        .buffer(true)
        .parse((res, cb) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => cb(null, Buffer.concat(chunks)));
        });
      const originalBuf = sampleRes.body as Buffer;
      const expectedSha = crypto.createHash('sha256').update(originalBuf).digest('hex');

      const upRes = await request(appA)
        .post(`/api/v1/mvp/projects/${projectId}/import/upload`)
        .attach('file', originalBuf, 'full_backup_test.xlsx');
      expect(upRes.status).toBe(201);
      const sourceFileId = upRes.body.sourceFile.id as string;

      // Download full backup
      const bkpRes = await request(appA).get('/api/v1/mvp/storage/backup?scope=full');
      expect(bkpRes.status).toBe(200);
      expect(bkpRes.body.scope).toBe('full');
      expect(Array.isArray(bkpRes.body.embeddedFiles)).toBe(true);
      expect(bkpRes.body.embeddedFiles.length).toBeGreaterThanOrEqual(1);

      // Restore into brand new dirB
      appBHandle = createApiAppWithLifecycle({ dataDir: dirB });
      const appB = appBHandle.app;
      const restoreRes = await request(appB)
        .post('/api/v1/mvp/storage/restore')
        .send(bkpRes.body);
      expect(restoreRes.status).toBe(200);
      expect(restoreRes.body.restoredFilesCount).toBeGreaterThanOrEqual(1);

      // Close appB before opening a fresh MvpDataStore on dirB
      appBHandle.closeStorage();
      appBHandle = null;

      // Verify restored source file buffer directly via MvpDataStore on dirB!
      storeB = new MvpDataStore(dirB);
      const restoredBuf = storeB.readSourceFileBuffer(sourceFileId);
      expect(restoredBuf).not.toBeNull();
      expect(crypto.createHash('sha256').update(restoredBuf!).digest('hex')).toBe(expectedSha);
    } finally {
      storeB?.close();
      appBHandle?.closeStorage();
      appAHandle?.closeStorage();
      fs.rmSync(dirA, { recursive: true, force: true });
      fs.rmSync(dirB, { recursive: true, force: true });
    }
  });

  it('aborts restore without mutating SQLite if mandatory pre-restore safety backup cannot be written', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-p71-guard-'));
    let store: MvpDataStore | null = null;
    let sqlite: SqliteMvpStorage | null = null;
    try {
      store = new MvpDataStore(dir);
      const originalProjectName = store.getState().projects[0].name;
      const backup = store.exportBackup();
      store.close();
      store = null;

      // Mutate backup payload to a different project name and re-sign
      const mutatedData = structuredClone(backup.data);
      mutatedData.projects[0].name = 'SHOULD_NOT_OVERWRITE';
      const mutatedEnvelope = {
        ...backup,
        data: mutatedData,
        sha256: crypto.createHash('sha256').update(JSON.stringify(mutatedData)).digest('hex'),
      };

      sqlite = new SqliteMvpStorage(dir);

      // Corrupt backups directory by replacing it with a regular file so pre-restore backup write MUST fail
      const backupsPath = path.join(dir, 'backups');
      fs.rmSync(backupsPath, { recursive: true, force: true });
      fs.writeFileSync(backupsPath, 'block-dir-creation');

      expect(() => sqlite!.importBackup(mutatedEnvelope)).toThrow();

      // Existing data must remain intact!
      const reloaded = sqlite.load();
      expect(reloaded?.projects[0].name).toBe(originalProjectName);
    } finally {
      sqlite?.close();
      store?.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects non-HTTPS and non-allowlisted OpenRouter endpoints in settings API and adapter', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-p71-or-'));
    let appHandle: ReturnType<typeof createApiAppWithLifecycle> | null = null;
    let store: MvpDataStore | null = null;
    try {
      appHandle = createApiAppWithLifecycle({ dataDir: tmpDir });
      const app = appHandle.app;

      const httpRes = await request(app).put('/api/v1/mvp/settings/openrouter').send({
        baseUrl: 'http://openrouter.ai/api/v1',
        model: 'openai/gpt-4o-mini',
        timeoutSeconds: 30,
        consentGiven: true,
      });
      expect(httpRes.status).toBe(422);

      const evilRes = await request(app).put('/api/v1/mvp/settings/openrouter').send({
        baseUrl: 'https://evil.example.com/api/v1',
        model: 'openai/gpt-4o-mini',
        timeoutSeconds: 30,
        consentGiven: true,
      });
      expect(evilRes.status).toBe(422);

      appHandle.closeStorage();
      appHandle = null;

      store = new MvpDataStore(tmpDir);
      const fakeTransport: OpenRouterTransport = async () => ({ status: 200, bodyText: '{}' });
      await expect(
        classifyLinesWithOpenRouter(
          store.getState().estimateVersions[0].lines.slice(0, 1),
          store.getState().catalog,
          {
            baseUrl: 'https://evil.example.com/api/v1',
            model: 'openai/gpt-4o-mini',
            timeoutSeconds: 10,
            consentGiven: true,
          },
          { apiKeyOverride: 'sk-secret', transport: fakeTransport },
        ),
      ).rejects.toThrow(/https|разреш|openrouter|домен/i);
    } finally {
      store?.close();
      appHandle?.closeStorage();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('package.json start script is Windows-compatible (no POSIX-only NODE_ENV=... prefix)', () => {
    const pkgPath = path.resolve(process.cwd(), 'package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { scripts?: Record<string, string> };
    expect(pkg.scripts?.start).toBeDefined();
    expect(pkg.scripts?.start).not.toMatch(/^\s*NODE_ENV=/);
  });
});

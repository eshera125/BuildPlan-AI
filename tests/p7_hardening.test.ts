import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import type { EstimateLine, EstimateVersion, ScenarioOperation, ScenarioRecord } from '../src/shared/mvpContracts.js';
import { calculateMvpScenario } from '../src/server/calculation/mvpEngine.js';
import {
  computeEstimateReconciliation,
  exploreScenarioVariants,
} from '../src/server/calculation/scenarioSolver.js';
import {
  inspectWorkbookBuffer,
  parseEstimateFromWorkbook,
} from '../src/server/import/excelImporter.js';
import { MvpDataStore } from '../src/server/services/mvpStore.js';

function makeLine(overrides: Partial<EstimateLine> & { id: string }): EstimateLine {
  return {
    logicalLineKey: overrides.id,
    sourceSheet: 'Смета',
    sourceRow: 2,
    code: overrides.id.toUpperCase(),
    description: `Позиция ${overrides.id}`,
    originalUnit: 'м²',
    normalizedUnit: 'м²',
    section: 'Отделка',
    front: 'Секция 1',
    rowType: 'work',
    quantity: '100',
    workUnitPrice: '1000.00',
    materialUnitPrice: null,
    workTotal: '100000.00',
    materialTotal: null,
    combinedTotal: null,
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

function makeScenario(overrides?: Partial<ScenarioRecord>): ScenarioRecord {
  const now = '2027-01-01T00:00:00.000Z';
  return {
    id: 'scn_p7',
    projectId: 'proj_p7',
    estimateVersionId: null,
    parentScenarioId: null,
    name: 'P7 Test',
    mode: 'fixed_resources',
    isFrozen: false,
    plannedStartDate: '2027-02-01',
    contractualFinishDate: '2027-03-31',
    workWeekDays: 7,
    holidays: [],
    taxBasis: 'without_vat',
    fixedOverhead: '0',
    monthlyOverhead: '0',
    otherDirectCost: '0',
    reservePct: '0',
    targetMarginPct: '20',
    fronts: [
      { id: 'f1', code: 'Ф-1', name: 'Секция 1', releaseDate: null, maxCrews: 3, zone: 'S1', notes: '' },
      { id: 'f2', code: 'Ф-2', name: 'Секция 2', releaseDate: null, maxCrews: 3, zone: 'S2', notes: '' },
    ],
    milestones: [],
    resourcePools: [
      {
        id: 'p_piece',
        name: 'Сдельные бригады',
        trade: 'Отделочники',
        crewSize: 4,
        paymentMode: 'piecework',
        availableCrews: 4,
        monthlySalaryPerWorker: null,
        defaultPieceRate: '300',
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
    section: 'Отделка',
    groupLabel: 'Группа',
    label: `Операция ${overrides.id}`,
    workTypeId: null,
    trade: 'Отделочники',
    frontId: 'f1',
    unit: 'м²',
    volume: '200',
    allocations: [],
    normPerShift: '100',
    normSource: 'confirmed',
    crewSize: 4,
    shiftHours: '8',
    efficiencyFactor: '1',
    maxCrewsByFront: 2,
    resourcePoolId: 'p_piece',
    assignedCrews: 1,
    paymentMode: 'piecework',
    internalPieceRate: '300',
    pieceRateSource: 'confirmed',
    monthlySalaryPerWorker: null,
    supplyMode: 'works_only',
    contractWorkTotal: '200000.00',
    contractMaterialTotal: '0.00',
    contractCombinedTotal: '0.00',
    informationalCustomerMaterial: null,
    internalMaterialPurchaseCost: '0.00',
    materialCostSource: 'confirmed',
    milestoneIds: [],
    notes: '',
    ...overrides,
  };
}

describe('P7 Stage 1 — Reproducing Critical Financial Defects', () => {
  it('F1: Does NOT double-count combinedTotal ("Всего") when workTotal and materialTotal are present', async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Смета');
    ws.addRow([
      'Код',
      'Наименование',
      'Ед. изм.',
      'Кол-во',
      'Стоимость работ',
      'Стоимость материалов',
      'Всего',
    ]);
    ws.addRow(['1', 'Штукатурка стен', 'м2', 100, 100000, 50000, 150000]);
    ws.addRow(['2', 'Комплексный монтаж под ключ', 'шт', 2, null, null, 200000]);
    const buf = Buffer.from(await wb.xlsx.writeBuffer());

    const insp = await inspectWorkbookBuffer(buf);
    const parsed = await parseEstimateFromWorkbook(
      buf,
      { ...insp.sheets[0].suggestedProfile, name: 'F1' },
      { taxBasis: 'without_vat', defaultSupplyMode: 'contractor_supplied' },
    );

    // Row 1: 100k work + 50k material = 150k (NOT 300k!). Row 2: 200k combined. Total = 350k!
    expect(parsed.reconciliation.computedWorkTotal).toBe('100000.00');
    expect(parsed.reconciliation.computedMaterialTotal).toBe('50000.00');
    expect(parsed.reconciliation.computedCombinedTotal).toBe('200000.00');
    expect(parsed.reconciliation.computedContractTotal).toBe('350000.00');
  });

  it('F2 & F3: Preserves standalone contractor-supplied material lines & marks combined contractor material cost missing', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-p7-f2-'));
    let store: MvpDataStore | null = null;
    try {
      store = new MvpDataStore(tmpDir);
      const lines: EstimateLine[] = [
        makeLine({
          id: 'l_work',
          code: 'Р-1',
          description: 'Механизированная штукатурка стен',
          section: 'Отделка',
          front: 'Секция 1',
          rowType: 'work',
          quantity: '500',
          workTotal: '500000.00',
          materialTotal: '0.00',
          combinedTotal: null,
          supplyMode: 'contractor_supplied',
          workTypeCode: 'OTD-PLASTER-MECH',
        }),
        makeLine({
          id: 'l_mat_standalone',
          code: 'М-1',
          description: 'Гипсовая штукатурная смесь (поставка подрядчика)',
          section: 'Отделка',
          front: 'Секция 1',
          originalUnit: 'т',
          normalizedUnit: 'т',
          rowType: 'material',
          quantity: '10',
          workUnitPrice: null,
          materialUnitPrice: '20000.00',
          workTotal: null,
          materialTotal: '200000.00',
          combinedTotal: null,
          supplyMode: 'contractor_supplied',
        }),
        makeLine({
          id: 'l_combined',
          code: 'К-1',
          description: 'Монтаж перегородок под ключ (работа + материал)',
          section: 'Перегородки',
          front: 'Секция 1',
          rowType: 'combined',
          quantity: '100',
          workUnitPrice: null,
          materialUnitPrice: null,
          workTotal: null,
          materialTotal: null,
          combinedTotal: '300000.00',
          supplyMode: 'contractor_supplied',
        }),
      ];

      const ev: EstimateVersion = {
        id: 'ev_f2',
        projectId: 'proj_p7',
        parentVersionId: null,
        sourceFileId: null,
        versionNumber: 1,
        status: 'confirmed',
        label: 'F2',
        comment: '',
        taxBasis: 'without_vat',
        profileSnapshot: null,
        lines,
        reconciliation: computeEstimateReconciliation(lines),
        diffFromParent: null,
        roundingRemainder: null,
        createdAt: '2027-01-01T00:00:00Z',
        confirmedAt: '2027-01-01T00:00:00Z',
      };

      expect(ev.reconciliation.computedContractTotal).toBe('1000000.00');

      const baseScn = makeScenario();
      const gen = store.generateOperationsFromEstimate(ev, baseScn.fronts, store.getState().catalog.resourcePools);
      const scn: ScenarioRecord = {
        ...baseScn,
        estimateVersionId: ev.id,
        resourcePools: store.getState().catalog.resourcePools,
        operations: gen.operations,
        dependencies: gen.dependencies,
      };
      const snap = calculateMvpScenario(scn, { estimateVersion: ev });

      // Total revenue MUST equal 1,000,000.00 (500k work + 200k standalone material + 300k combined)!
      expect(snap.economics.revenueTotal).toBe('1000000.00');
      expect(snap.economics.revenueMaterial).toBe('200000.00');
      expect(snap.economics.revenueCombined).toBe('300000.00');
      expect(snap.allocationAudit.unbalancedCount).toBe(0);

      // Combined contractor-supplied op MUST have null (missing) internalMaterialPurchaseCost, never silently '0.00'
      const combinedOp = gen.operations.find((o) => o.contractCombinedTotal === '300000.00')!;
      expect(combinedOp).toBeDefined();
      expect(combinedOp.internalMaterialPurchaseCost).toBeNull();
    } finally {
      store?.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('F4 & F7: Detects completely skipped estimate lines in allocationAudit and revenue mismatch', () => {
    const lines: EstimateLine[] = [
      makeLine({ id: 'l1', workTotal: '100000.00', quantity: '100', supplyMode: 'works_only' }),
      makeLine({ id: 'l2', workTotal: '250000.00', quantity: '250', supplyMode: 'works_only' }),
    ];
    const ev: EstimateVersion = {
      id: 'ev_f4',
      projectId: 'proj_p7',
      parentVersionId: null,
      sourceFileId: null,
      versionNumber: 1,
      status: 'confirmed',
      label: 'F4',
      comment: '',
      taxBasis: 'without_vat',
      profileSnapshot: null,
      lines,
      reconciliation: computeEstimateReconciliation(lines),
      diffFromParent: null,
      roundingRemainder: null,
      createdAt: '2027-01-01T00:00:00Z',
      confirmedAt: '2027-01-01T00:00:00Z',
    };

    // Only allocate l1; l2 is completely skipped!
    const scn = makeScenario({
      estimateVersionId: ev.id,
      operations: [
        makeOp({
          id: 'op1',
          volume: '100',
          contractWorkTotal: '100000.00',
          allocations: [
            {
              estimateLineId: 'l1',
              quantityShare: '100',
              contractWorkValue: '100000.00',
              contractMaterialValue: '0.00',
              contractCombinedValue: '0.00',
              role: 'work',
              conversionFactor: '1',
            },
          ],
        }),
      ],
    });

    const snap = calculateMvpScenario(scn, { estimateVersion: ev });
    expect(snap.allocationAudit.checkedLines).toBe(2);
    expect(snap.allocationAudit.unbalancedCount).toBe(1);
    expect(snap.diagnostics.some((d) => d.code === 'REVENUE_ESTIMATE_MISMATCH')).toBe(true);
    expect(snap.status).not.toBe('complete');
  });

  it('F5: Forbids marking a scenario variant feasible in fixed_budget mode when cost or margin is unknown', () => {
    const scn = makeScenario({
      operations: [
        makeOp({
          id: 'op_missing_rate',
          internalPieceRate: null,
          pieceRateSource: 'missing',
        }),
      ],
    });

    const explored = exploreScenarioVariants(scn, {
      mode: 'fixed_budget',
      targetMarginPct: '20',
      maxCostTotal: '500000',
      poolBounds: [{ poolId: 'p_piece', minCrews: 1, maxCrews: 2 }],
    });

    expect(explored.exploredCount).toBeGreaterThan(0);
    expect(explored.feasibleCount).toBe(0);
    expect(explored.candidates.every((c) => c.meetsTarget === false)).toBe(true);
    expect(explored.candidates.every((c) => c.costTotal === null && c.marginPct === null)).toBe(true);
  });

  it('F8 & F9: Accounts for permanent staff retention, paid idle time, and unused permanent staff separately from temporary staff', () => {
    // Feb 2027 (28 calendar days, 7-day workweek).
    // Permanent pool has 2 crews of 4 workers (8 workers total) @ 100,000/mo.
    // Only 1 crew works on op_sal for 14 days (Feb 1..14), while piecework op_long runs Feb 1..28.
    const permScn = makeScenario({
      workWeekDays: 7,
      resourcePools: [
        {
          id: 'p_perm',
          name: 'Постоянный штат',
          trade: 'ОВ/ВК',
          crewSize: 4,
          paymentMode: 'salary',
          staffingType: 'permanent_staff',
          availableCrews: 2,
          monthlySalaryPerWorker: '100000',
          defaultPieceRate: null,
          availabilityStart: null,
          availabilityEnd: null,
          applicableWorkTypeIds: [],
          notes: '',
        },
        {
          id: 'p_piece',
          name: 'Сделка',
          trade: 'Отделочники',
          crewSize: 4,
          paymentMode: 'piecework',
          staffingType: 'piecework',
          availableCrews: 1,
          monthlySalaryPerWorker: null,
          defaultPieceRate: '100',
          availabilityStart: null,
          availabilityEnd: null,
          applicableWorkTypeIds: [],
          notes: '',
        },
      ],
      operations: [
        makeOp({
          id: 'op_sal',
          trade: 'ОВ/ВК',
          frontId: 'f1',
          volume: '1400',
          normPerShift: '100',
          resourcePoolId: 'p_perm',
          assignedCrews: 1,
          paymentMode: 'salary',
          internalPieceRate: null,
          monthlySalaryPerWorker: '100000',
          contractWorkTotal: '900000.00',
        }),
        makeOp({
          id: 'op_long',
          trade: 'Отделочники',
          frontId: 'f2',
          volume: '2800',
          normPerShift: '100',
          resourcePoolId: 'p_piece',
          assignedCrews: 1,
          paymentMode: 'piecework',
          internalPieceRate: '100',
          contractWorkTotal: '500000.00',
        }),
      ],
    });

    const permSnap = calculateMvpScenario(permScn);
    // 2 permanent crews * 4 workers * 100,000 for full Feb (28/28) = 800,000.00
    expect(permSnap.economics.costSalary).toBe('800000.00');
    // 1 unused crew for full Feb = 400,000.00
    expect(permSnap.economics.costSalaryUnusedStaff).toBe('400000.00');
    // 1 used crew worked 14 days (200k productive) and sat idle 14 days (200k paid idle)
    expect(permSnap.economics.costSalaryPaidIdle).toBe('200000.00');

    // Now switch the pool to temporary_staff (hired only for actual mobilization Feb 1..14, 1 crew = 4 workers)
    const tempScn = structuredClone(permScn);
    tempScn.resourcePools[0].staffingType = 'temporary_staff';
    const tempSnap = calculateMvpScenario(tempScn);
    // 1 crew * 4 workers * 100,000 * (14/28) = 200,000.00
    expect(tempSnap.economics.costSalary).toBe('200000.00');
    expect(tempSnap.economics.costSalaryUnusedStaff).toBe('0.00');
    expect(tempSnap.economics.costSalaryPaidIdle).toBe('0.00');
  });

  it('F10: Rejects mixed VAT basis and supports configurable VAT rate (e.g. 22%)', () => {
    const lines: EstimateLine[] = [
      makeLine({ id: 'l1', taxBasis: 'without_vat', workTotal: '100000.00' }),
    ];
    const ev: EstimateVersion = {
      id: 'ev_vat',
      projectId: 'proj_p7',
      parentVersionId: null,
      sourceFileId: null,
      versionNumber: 1,
      status: 'confirmed',
      label: 'VAT',
      comment: '',
      taxBasis: 'without_vat',
      profileSnapshot: null,
      lines,
      reconciliation: computeEstimateReconciliation(lines),
      diffFromParent: null,
      roundingRemainder: null,
      createdAt: '2027-01-01T00:00:00Z',
      confirmedAt: '2027-01-01T00:00:00Z',
    };

    const mixedScn = makeScenario({
      taxBasis: 'with_vat',
      vatRatePct: '22',
      operations: [makeOp({ id: 'op1', contractWorkTotal: '100000.00' })],
    });
    const mixedSnap = calculateMvpScenario(mixedScn, { estimateVersion: ev });
    expect(mixedSnap.status).toBe('invalid');
    expect(mixedSnap.diagnostics.some((d) => d.code === 'MIXED_VAT_BASIS')).toBe(true);

    // Matching configurable 22% VAT basis works and does not hardcode 20%
    const matchedEv = { ...ev, taxBasis: 'with_vat' as const, vatRatePct: '22', lines: [{ ...lines[0], taxBasis: 'with_vat' as const }] };
    const okSnap = calculateMvpScenario(mixedScn, { estimateVersion: matchedEv });
    expect(okSnap.assumptions.join(' ')).toContain('22%');
    expect(okSnap.assumptions.join(' ')).not.toContain('20%');
  });
});

describe('P7 Stage 2 — Reproducing Scheduling & Multi-Front Defects', () => {
  it('S-P7-1: Auto-creates per-front technological dependencies when same work types exist on multiple fronts', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-p7-s1-'));
    let store: MvpDataStore | null = null;
    try {
      store = new MvpDataStore(tmpDir);
      const lines: EstimateLine[] = [
        makeLine({ id: 'p1', front: 'Секция 1', workTypeCode: 'OTD-PLASTER-MECH', description: 'Штукатурка С1' }),
        makeLine({ id: 'c1', front: 'Секция 1', workTypeCode: 'OTD-PUTTY-PAINT', description: 'Окраска С1' }),
        makeLine({ id: 'p2', front: 'Секция 2', workTypeCode: 'OTD-PLASTER-MECH', description: 'Штукатурка С2' }),
        makeLine({ id: 'c2', front: 'Секция 2', workTypeCode: 'OTD-PUTTY-PAINT', description: 'Окраска С2' }),
      ];
      const ev: EstimateVersion = {
        id: 'ev_mf',
        projectId: 'proj_p7',
        parentVersionId: null,
        sourceFileId: null,
        versionNumber: 1,
        status: 'confirmed',
        label: 'MF',
        comment: '',
        taxBasis: 'without_vat',
        profileSnapshot: null,
        lines,
        reconciliation: computeEstimateReconciliation(lines),
        diffFromParent: null,
        roundingRemainder: null,
        createdAt: '2027-01-01T00:00:00Z',
        confirmedAt: '2027-01-01T00:00:00Z',
      };

      const baseScn = makeScenario();
      const gen = store.generateOperationsFromEstimate(ev, baseScn.fronts, store.getState().catalog.resourcePools);

      expect(gen.operations.length).toBe(4);
      // Must generate TWO dependencies: one for Секция 1 and one for Секция 2!
      expect(gen.dependencies.length).toBe(2);
      for (const dep of gen.dependencies) {
        const pred = gen.operations.find((o) => o.id === dep.predecessorId)!;
        const succ = gen.operations.find((o) => o.id === dep.successorId)!;
        expect(pred.frontId).toBe(succ.frontId);
      }
    } finally {
      store?.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('S-P7-2: op.maxCrewsByFront does NOT wipe out remaining front.maxCrews slots for sibling operations on same front', () => {
    const scn = makeScenario({
      fronts: [{ id: 'f1', code: 'Ф-1', name: 'Секция 1', releaseDate: null, maxCrews: 3, zone: 'S1', notes: '' }],
      operations: [
        makeOp({ id: 'op1', frontId: 'f1', volume: '100', normPerShift: '100', maxCrewsByFront: 1, assignedCrews: 1 }),
        makeOp({ id: 'op2', frontId: 'f1', volume: '200', normPerShift: '100', maxCrewsByFront: 2, assignedCrews: 2 }),
      ],
    });

    const snap = calculateMvpScenario(scn);
    const r1 = snap.schedule.scheduledOperations.find((o) => o.operationId === 'op1')!;
    const r2 = snap.schedule.scheduledOperations.find((o) => o.operationId === 'op2')!;
    // Both must run on day 1 (1 crew + 2 crews = 3 crews <= front.maxCrews 3)!
    expect(r1.startDate).toBe('2027-02-01');
    expect(r2.startDate).toBe('2027-02-01');
    expect(snap.schedule.workFinishDate).toBe('2027-02-01');
  });

  it('S-P7-3: Supports schedules longer than 365 days without 1-year dailyLoad truncation', () => {
    const scn = makeScenario({
      contractualFinishDate: '2028-06-01',
      operations: [
        makeOp({
          id: 'op_long_420',
          volume: '42000',
          normPerShift: '100', // 420 shifts = 420 calendar days on 7-day week
          assignedCrews: 1,
        }),
      ],
    });

    const snap = calculateMvpScenario(scn);
    expect(snap.schedule.dailyLoadTruncated).toBe(false);
    expect(snap.schedule.dailyLoad.length).toBeGreaterThanOrEqual(420);
    expect((snap.schedule.monthlyLoadSummary ?? []).length).toBeGreaterThanOrEqual(14);
  });
});

describe('P7 Stage 3 — Transactional SQLite Storage, Migration, Backup/Restore, Immutability & Ownership', () => {
  it('Persists projects/scenarios into SQLite, survives restart, and supports verified backup/restore', async () => {
    const { createApiAppWithLifecycle } = await import('../src/server/app.js');
    const request = (await import('supertest')).default;
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-p7-sqlite-'));

    let app1Handle: ReturnType<typeof createApiAppWithLifecycle> | null = null;
    let app2Handle: ReturnType<typeof createApiAppWithLifecycle> | null = null;
    try {
      app1Handle = createApiAppWithLifecycle({ dataDir: tmpDir });
      const app1 = app1Handle.app;
      const health = await request(app1).get('/api/v1/health');
      expect(health.status).toBe(200);
      expect(health.body.storageMode).toBe('sqlite');

      // Create a second project
      const created = await request(app1).post('/api/v1/mvp/projects').send({
        name: 'Объект SQLite Тест',
        code: 'SQL-01',
        plannedStartDate: '2027-04-01',
        taxBasis: 'with_vat',
        vatRatePct: '22',
      });
      expect(created.status).toBe(201);
      const projectId = created.body.project.id as string;

      // Export backup
      const backupRes = await request(app1).get('/api/v1/mvp/storage/backup');
      expect(backupRes.status).toBe(200);
      expect(backupRes.body.format).toBe('buildplan-ai-backup-v2');
      expect(backupRes.body.scope).toBe('full');
      expect(backupRes.body.sha256).toHaveLength(64);

      // Close first handle before reopening on the same directory
      app1Handle.closeStorage();
      app1Handle = null;

      // Reopen a brand-new app instance on the same directory -> must read from buildplan.sqlite!
      expect(fs.existsSync(path.join(tmpDir, 'buildplan.sqlite'))).toBe(true);
      app2Handle = createApiAppWithLifecycle({ dataDir: tmpDir });
      const app2 = app2Handle.app;
      const boot2 = await request(app2).get('/api/v1/mvp/bootstrap');
      expect(boot2.status).toBe(200);
      expect(boot2.body.storageMode).toBe('sqlite');
      expect(boot2.body.projects.some((p: { id: string }) => p.id === projectId)).toBe(true);

      // Tampered backup checksum must be rejected
      const tampered = structuredClone(backupRes.body);
      tampered.data.projects[0].name = 'ПОДМЕНА';
      const badRestore = await request(app2).post('/api/v1/mvp/storage/restore').send(tampered);
      expect(badRestore.status).toBe(500);
      expect(badRestore.body.code).toBe('STORAGE_WRITE_ERROR');

      // Valid backup restores cleanly into a fresh directory
      const tmpDir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-p7-restore-'));
      let app3Handle: ReturnType<typeof createApiAppWithLifecycle> | null = null;
      try {
        app3Handle = createApiAppWithLifecycle({ dataDir: tmpDir2 });
        const app3 = app3Handle.app;
        const okRestore = await request(app3).post('/api/v1/mvp/storage/restore').send(backupRes.body);
        expect(okRestore.status).toBe(200);
        expect(okRestore.body.status).toBe('restored');
        const boot3 = await request(app3).get('/api/v1/mvp/bootstrap');
        expect(boot3.body.projects.some((p: { id: string }) => p.id === projectId)).toBe(true);
      } finally {
        app3Handle?.closeStorage();
        fs.rmSync(tmpDir2, { recursive: true, force: true });
      }
    } finally {
      app2Handle?.closeStorage();
      app1Handle?.closeStorage();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('Auto-migrates legacy mvp_state.json into SQLite while saving a pre-migration backup', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-p7-mig-'));
    const seedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-seed-'));
    let tempSeed: MvpDataStore | null = null;
    let migratedStore: MvpDataStore | null = null;
    try {
      // Seed a legacy mvp_state.json
      tempSeed = new MvpDataStore(seedDir);
      const legacyData = structuredClone(tempSeed.getState());
      legacyData.projects[0].name = 'Мигрированный объект из JSON';
      tempSeed.close();
      tempSeed = null;

      fs.writeFileSync(
        path.join(tmpDir, 'mvp_state.json'),
        JSON.stringify(legacyData, null, 2),
        'utf-8',
      );

      // Opening MvpDataStore on tmpDir must migrate mvp_state.json -> buildplan.sqlite
      migratedStore = new MvpDataStore(tmpDir);
      expect(migratedStore.getStorageMode()).toBe('sqlite');
      expect(migratedStore.getState().projects[0].name).toBe('Мигрированный объект из JSON');
      expect(fs.existsSync(path.join(tmpDir, 'buildplan.sqlite'))).toBe(true);
      const backupFiles = fs.readdirSync(path.join(tmpDir, 'backups'));
      expect(backupFiles.some((f) => f.includes('pre_sqlite_migration'))).toBe(true);
    } finally {
      tempSeed?.close();
      migratedStore?.close();
      fs.rmSync(seedDir, { recursive: true, force: true });
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('Never silently falls back to memory on write failure: returns HTTP 500 and rolls back state', async () => {
    const { createApiAppWithLifecycle } = await import('../src/server/app.js');
    const { MemoryMvpStorage } = await import('../src/server/storage/memoryStorage.js');
    const request = (await import('supertest')).default;

    const adapter = new MemoryMvpStorage();
    const { app, closeStorage } = createApiAppWithLifecycle({ storageAdapter: adapter });
    try {
      const before = await request(app).get('/api/v1/mvp/projects');
      const initialCount = before.body.projects.length;

      // Arm simulated write error
      adapter.setFailNextWrite(true);
      const failedCreate = await request(app).post('/api/v1/mvp/projects').send({
        name: 'Не должен сохраниться',
        plannedStartDate: '2027-05-01',
      });
      expect(failedCreate.status).toBe(500);
      expect(failedCreate.body.code).toBe('STORAGE_WRITE_ERROR');

      // Verify in-memory state was rolled back!
      const after = await request(app).get('/api/v1/mvp/projects');
      expect(after.body.projects.length).toBe(initialCount);
    } finally {
      closeStorage();
    }
  });

  it('Enforces immutability (frozen/baseline scenarios) and rejects cross-project ownership violations', async () => {
    const { createApiAppWithLifecycle } = await import('../src/server/app.js');
    const { MemoryMvpStorage } = await import('../src/server/storage/memoryStorage.js');
    const request = (await import('supertest')).default;

    const { app, closeStorage } = createApiAppWithLifecycle({ storageAdapter: new MemoryMvpStorage() });
    try {
    const boot = await request(app).get('/api/v1/mvp/bootstrap');
    const proj1Id = boot.body.projects[0].id as string;
    const ws1 = await request(app).get(`/api/v1/mvp/projects/${proj1Id}/workspace`);
    const baselineScenarioId = ws1.body.baselines[0].scenarioId as string;
    const originalBaselineFinish = ws1.body.baselines[0].snapshot.schedule.workFinishDate;

    // Deleting scenario referenced by baseline MUST return 409!
    const delBaselineScn = await request(app).delete(`/api/v1/mvp/scenarios/${baselineScenarioId}`);
    expect(delBaselineScn.status).toBe(409);
    expect(delBaselineScn.body.code).toBe('SCENARIO_REFERENCED_BY_BASELINE');

    // Freeze a non-baseline scenario -> editing/regenerating/deleting must return 409!
    const nonBaselineScn = ws1.body.scenarios.find((s: { id: string }) => s.id !== baselineScenarioId);
    const freezeRes = await request(app).post(`/api/v1/mvp/scenarios/${nonBaselineScn.id}/freeze`);
    expect(freezeRes.status).toBe(200);
    expect(freezeRes.body.isFrozen).toBe(true);

    const editFrozen = await request(app)
      .put(`/api/v1/mvp/scenarios/${nonBaselineScn.id}`)
      .send({ name: 'Попытка правки' });
    expect(editFrozen.status).toBe(409);

    const regenFrozen = await request(app)
      .post(`/api/v1/mvp/scenarios/${nonBaselineScn.id}/generate-from-estimate`)
      .send({});
    expect(regenFrozen.status).toBe(409);

    const delFrozen = await request(app).delete(`/api/v1/mvp/scenarios/${nonBaselineScn.id}`);
    expect(delFrozen.status).toBe(409);

    // Editing non-frozen baseline scenario does NOT alter the saved BaselineRecord snapshot!
    const editBaseScn = await request(app)
      .put(`/api/v1/mvp/scenarios/${baselineScenarioId}`)
      .send({ workWeekDays: 7 });
    expect(editBaseScn.status).toBe(200);
    const ws1After = await request(app).get(`/api/v1/mvp/projects/${proj1Id}/workspace`);
    expect(ws1After.body.baselines[0].snapshot.schedule.workFinishDate).toBe(originalBaselineFinish);

    // Cross-project ownership check: create Project 2 and try attaching Project 1's scenario/estimateVersion
    const p2Res = await request(app).post('/api/v1/mvp/projects').send({
      name: 'Второй проект',
      plannedStartDate: '2027-06-01',
    });
    const proj2Id = p2Res.body.project.id as string;

    const badPatch = await request(app)
      .patch(`/api/v1/mvp/projects/${proj2Id}`)
      .send({ activeScenarioId: baselineScenarioId });
    expect(badPatch.status).toBe(422);
    expect(badPatch.body.code).toBe('OWNERSHIP_VIOLATION');

      const badClone = await request(app)
        .post(`/api/v1/mvp/projects/${proj2Id}/scenarios`)
        .send({ cloneFromScenarioId: baselineScenarioId });
      expect(badClone.status).toBe(422);
      expect(badClone.body.code).toBe('OWNERSHIP_VIOLATION');
    } finally {
      closeStorage();
    }
  });
});

describe('P7 Stage 4 — OpenRouter Batching, Structure Suggestion & Catalog Learning', () => {
  it('Batches large estimates into chunks, marks all AI results unconfirmed_proposal, and merges dependency/grouping suggestions', async () => {
    const { classifyLinesWithOpenRouter } = await import('../src/server/ai/openRouterAdapter.js');
    const { MemoryMvpStorage } = await import('../src/server/storage/memoryStorage.js');
    const store = new MvpDataStore(undefined, { adapter: new MemoryMvpStorage() });
    const catalog = store.getState().catalog;

    const lines = Array.from({ length: 12 }, (_, idx) =>
      makeLine({
        id: `batch_l_${idx + 1}`,
        description: `Специальная отделка стен №${idx + 1}`,
      }),
    );

    const seenBatchSizes: number[] = [];
    const mockTransport = async (req: { userPayload: string }) => {
      const parsedPayload = JSON.parse(req.userPayload) as {
        estimate_lines: Array<{ line_id: string }>;
      };
      seenBatchSizes.push(parsedPayload.estimate_lines.length);

      const items = parsedPayload.estimate_lines.map((l) => ({
        line_id: l.line_id,
        row_type: 'work',
        section: 'Отделка',
        group_label: 'Штукатурные работы',
        work_type_code: 'OTD-PLASTER-MECH',
        proposed_work_type: null,
        norm_id: null,
        proposed_norm_per_shift: '75',
        proposed_crew_size: 4,
        proposed_piece_rate: '350',
        proposed_operation_label: 'Штукатурка по маякам',
        confidence: 'medium',
        rationale: 'Классифицировано по описанию.',
        needs_review: false,
      }));

      return {
        status: 200,
        bodyText: JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  items,
                  dependency_suggestions: [
                    {
                      predecessor_work_type_code: 'OTD-PLASTER-MECH',
                      successor_work_type_code: 'OTD-PUTTY-PAINT',
                      lag_days: 3,
                      lag_calendar: 'calendar',
                      rationale: 'Технологическая сушка штукатурки.',
                    },
                  ],
                  grouping_suggestions: [
                    {
                      group_label: 'Штукатурные работы',
                      section: 'Отделка',
                      line_ids: parsedPayload.estimate_lines.map((l) => l.line_id),
                      rationale: 'Однородные позиции.',
                    },
                  ],
                }),
              },
            },
          ],
        }),
      };
    };

    const res = await classifyLinesWithOpenRouter(
      lines,
      catalog,
      {
        baseUrl: 'https://openrouter.ai/api/v1',
        model: 'openai/gpt-4o-mini',
        timeoutSeconds: 15,
        consentGiven: true,
      },
      {
        apiKeyOverride: 'sk-test-fake-key',
        transport: mockTransport,
        batchSize: 5,
      },
    );

    expect(res.batchesProcessed).toBe(3);
    expect(seenBatchSizes).toEqual([5, 5, 2]);
    expect(res.items.length).toBe(12);
    expect(res.items.every((i) => i.confirmationStatus === 'unconfirmed_proposal')).toBe(true);
    expect(res.items.every((i) => i.needsReview === true)).toBe(true);
    expect(res.dependencySuggestions?.length).toBe(1); // deduplicated across batches!
    expect(res.groupingSuggestions?.length).toBe(3);
  });

  it('Suggests Excel sheet structure via local heuristic or OpenRouter (sending <= 15 rows only)', async () => {
    const { suggestEstimateStructureWithOpenRouter } = await import(
      '../src/server/ai/openRouterAdapter.js'
    );
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Смета');
    ws.addRow(['№', 'Наименование работ', 'Ед.', 'Кол-во', 'Сумма']);
    for (let i = 1; i <= 30; i += 1) {
      ws.addRow([i, `Работа №${i}`, 'м2', 100, 50000]);
    }
    const buf = Buffer.from(await wb.xlsx.writeBuffer());
    const insp = await inspectWorkbookBuffer(buf);

    // Local heuristic fallback
    const localRes = await suggestEstimateStructureWithOpenRouter(
      insp.sheets[0],
      {
        baseUrl: 'https://openrouter.ai/api/v1',
        model: 'openai/gpt-4o-mini',
        timeoutSeconds: 15,
        consentGiven: false,
      },
      { useOpenRouter: false },
    );
    expect(localRes.usedProvider).toBe('local_heuristic');
    expect(localRes.columns.description).toBe(2);

    // OpenRouter mode: verify <= 15 sample rows sent
    let sentRowCount = 0;
    const aiRes = await suggestEstimateStructureWithOpenRouter(
      insp.sheets[0],
      {
        baseUrl: 'https://openrouter.ai/api/v1',
        model: 'openai/gpt-4o-mini',
        timeoutSeconds: 15,
        consentGiven: true,
      },
      {
        useOpenRouter: true,
        apiKeyOverride: 'sk-test-key',
        transport: async (req) => {
          const payload = JSON.parse(req.userPayload) as { sample_rows: unknown[] };
          sentRowCount = payload.sample_rows.length;
          return {
            status: 200,
            bodyText: JSON.stringify({
              header_row_index: 1,
              data_start_row_index: 2,
              columns: {
                code: 1,
                description: 2,
                unit: 3,
                quantity: 4,
                workUnitPrice: null,
                materialUnitPrice: null,
                workTotal: 5,
                materialTotal: null,
                combinedTotal: null,
                section: null,
                front: null,
                supplyMode: null,
              },
              confidence: 'high',
              rationale: 'Строка 1 содержит заголовки.',
            }),
          };
        },
      },
    );
    expect(sentRowCount).toBeLessThanOrEqual(15);
    expect(aiRes.usedProvider).toBe('openrouter');
    expect(aiRes.columns.workTotal).toBe(5);
  });

  it('Learns user-confirmed mappings into SQLite catalog so future estimates match offline', async () => {
    const { createApiAppWithLifecycle } = await import('../src/server/app.js');
    const { matchLinesLocallyWithCatalog } = await import('../src/server/ai/openRouterAdapter.js');
    const request = (await import('supertest')).default;
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-p7-learn-'));

    let appHandle: ReturnType<typeof createApiAppWithLifecycle> | null = null;
    try {
      appHandle = createApiAppWithLifecycle({ dataDir: tmpDir });
      const app = appHandle.app;
      const learnRes = await request(app)
        .post('/api/v1/mvp/catalog/learn-mappings')
        .send({
          mappings: [
            {
              description: 'Устройство вентфасад из кассеты алюминиевые по подсистеме',
              newWorkTypeLabel: 'Монтаж вентилируемого фасада алюминиевого',
              section: 'Фасад',
              unit: 'м²',
              trade: 'Фасадчики',
              normPerShift: '45',
              crewSize: 4,
              pieceRate: '850',
              confirmedByUser: true,
            },
          ],
          dependencies: [
            {
              predecessorWorkTypeCode: 'OTD-PLASTER-MECH',
              successorWorkTypeCode: 'OTD-PUTTY-PAINT',
              lagDays: 2,
              lagCalendar: 'work',
              rationale: 'После закрытия контура фасада.',
              confirmedByUser: true,
            },
          ],
        });

      expect(learnRes.status).toBe(200);
      expect(learnRes.body.summary.addedWorkTypes).toBe(1);
      expect(learnRes.body.summary.addedNorms).toBe(1);
      expect(learnRes.body.summary.addedRates).toBe(1);

      // Re-fetch catalog and match an estimate line 100% offline!
      const boot = await request(app).get('/api/v1/mvp/bootstrap');
      const offline = matchLinesLocallyWithCatalog(
        [
          makeLine({
            id: 'fas_1',
            section: 'Фасад',
            description: 'Устройство вентфасад из кассеты алюминиевые по подсистеме',
            normalizedUnit: 'м²',
          }),
        ],
        boot.body.catalog,
      );
      expect(offline.items[0].workTypeCode).toMatch(/^USR-/);
      expect(offline.items[0].proposedNormPerShift).toBe('45');
      expect(offline.items[0].proposedPieceRate).toBe('850');
      expect(offline.items[0].confirmationStatus).toBe('confirmed');
    } finally {
      appHandle?.closeStorage();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('P7 Stage 5 — Export Hardening (Multi-year PDF pagination, VAT label, Zero Contract Leakage)', () => {
  it('Paginates multi-year schedules horizontally in PDF without truncating months and keeps contract exports free of internal costs', async () => {
    const { generatePdfExport, generateXlsxExport } = await import(
      '../src/server/export/exporters.js'
    );

    const scn = makeScenario({
      taxBasis: 'with_vat',
      vatRatePct: '22',
      contractualFinishDate: '2028-06-01',
      operations: [
        makeOp({
          id: 'op_18m',
          volume: '45000',
          normPerShift: '100',
          assignedCrews: 1,
          contractWorkTotal: '4500000.00',
          internalPieceRate: '300',
        }),
      ],
    });
    const snap = calculateMvpScenario(scn);
    const project = {
      id: 'proj_exp',
      code: 'EXP-1',
      name: 'ЖК Горизонт 2028',
      clientName: 'ООО Заказчик',
      contractorName: 'ООО Подрядчик',
      currency: 'RUB' as const,
      plannedStartDate: '2027-02-01',
      contractualFinishDate: '2028-06-01',
      workWeekDays: 7 as const,
      holidays: [],
      taxBasis: 'with_vat' as const,
      vatRatePct: '22',
      defaultSupplyMode: 'contractor_supplied' as const,
      archived: false,
      baselineId: null,
      activeEstimateVersionId: null,
      activeScenarioId: scn.id,
      activeBaselineId: null,
      createdAt: '2027-01-01T00:00:00Z',
      updatedAt: '2027-01-01T00:00:00Z',
    };

    const baseExportReq = {
      scale: 'months' as const,
      aggregationLevel: 'section' as const,
      includeContractSums: true,
      includeVolumes: true,
      includeMilestones: false,
      pageSize: 'A4' as const,
      orientation: 'landscape' as const,
      contractNumber: 'Д-2027/01',
      appendixTitle: 'Приложение №1',
      clientName: project.clientName,
      contractorName: project.contractorName,
      editionDate: '2027-02-01',
      notes: '',
      sourceType: 'baseline' as const,
    };

    // 1. Contract PDF on A4 (max 9 months per band) for 15+ months -> MUST produce >= 2 pages!
    const contractPdf = await generatePdfExport({
      project,
      snapshot: snap,
      isBaseline: true,
      request: {
        ...baseExportReq,
        mode: 'contract',
        format: 'pdf',
      },
    });
    expect(contractPdf.subarray(0, 5).toString('ascii')).toBe('%PDF-');
    // Count PDF page objects via "/Type /Page" (excluding /Pages)
    const pdfAscii = contractPdf.toString('latin1');
    const pageMatches = pdfAscii.match(/\/Type\s*\/Page\b(?!s)/g) ?? [];
    expect(pageMatches.length).toBeGreaterThanOrEqual(2);

    // 2. Contract XLSX must show configurable 22% VAT (not hardcoded 20%) and zero internal cost leakage
    const contractXlsx = await generateXlsxExport({
      project,
      snapshot: snap,
      isBaseline: true,
      request: {
        ...baseExportReq,
        mode: 'contract',
        format: 'xlsx',
      },
    });
    const wbContract = new ExcelJS.Workbook();
    await wbContract.xlsx.load(contractXlsx as unknown as ArrayBuffer);
    const contractText = wbContract.worksheets
      .flatMap((s) => {
        const vals: string[] = [];
        s.eachRow((r) => vals.push(String(r.values)));
        return vals;
      })
      .join(' ');
    expect(contractText).toContain('22%');
    expect(contractText).not.toContain('20%');
    expect(contractText.toLowerCase()).not.toContain('себестоимость');
    expect(contractText.toLowerCase()).not.toContain('маржа');
    expect(contractText.toLowerCase()).not.toContain('сдельный');

    // 3. Production XLSX must include Monthly Summary sheet + full 450+ days Daily Load sheet
    const prodXlsx = await generateXlsxExport({
      project,
      snapshot: snap,
      isBaseline: false,
      request: {
        ...baseExportReq,
        mode: 'production',
        format: 'xlsx',
        aggregationLevel: 'operation',
        includeContractSums: false,
        pageSize: 'A3',
        sourceType: 'scenario',
      },
    });
    const wbProd = new ExcelJS.Workbook();
    await wbProd.xlsx.load(prodXlsx as unknown as ArrayBuffer);
    const sheetNames = wbProd.worksheets.map((s) => s.name);
    expect(sheetNames).toContain('Помесячная численность');
    expect(sheetNames).toContain('Плановая численность');
    const dailySheet = wbProd.getWorksheet('Плановая численность')!;
    expect(dailySheet.rowCount).toBeGreaterThanOrEqual(450);

    // 4. Economics XLSX must include staffing breakdown & 22% VAT label
    const ecoXlsx = await generateXlsxExport({
      project,
      snapshot: snap,
      isBaseline: false,
      request: {
        ...baseExportReq,
        mode: 'economics',
        format: 'xlsx',
        sourceType: 'scenario',
      },
    });
    const wbEco = new ExcelJS.Workbook();
    await wbEco.xlsx.load(ecoXlsx as unknown as ArrayBuffer);
    const ecoText = wbEco.worksheets
      .flatMap((s) => {
        const vals: string[] = [];
        s.eachRow((r) => vals.push(String(r.values)));
        return vals;
      })
      .join(' ');
    expect(ecoText).toContain('22%');
    expect(ecoText).toContain('постоянный штат');
    expect(ecoText).toContain('оплачиваемый простой');
  });
});



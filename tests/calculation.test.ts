import { describe, expect, it } from 'vitest';
import type { P0CalculationInput } from '../src/shared/contracts.js';
import { calculateP0Operation } from '../src/server/calculation/engine.js';
import { computeProRataMonthFraction } from '../src/server/calculation/calendar.js';

function makeBaseInput(overrides: Partial<P0CalculationInput> = {}): P0CalculationInput {
  return {
    presetId: 'test-base',
    projectName: 'Синтетический тестовый объект',
    operationName: 'Штукатурка стен',
    trade: 'Отделочники',
    unit: 'м²',
    currency: 'RUB',
    taxBasis: 'without_vat',
    volume: '1000',
    normPerShift: '80',
    crewSize: 4,
    shiftHours: '8',
    efficiencyFactor: '1',
    assignedCrews: 1,
    maxCrewsByFront: 2,
    plannedStartDate: '2027-02-01',
    contractualFinishDate: '2027-02-10',
    materialDeliveryDate: null,
    workWeekDays: 5,
    holidays: [],
    paymentMode: 'piecework',
    internalPieceRate: '450',
    monthlySalaryPerWorker: '120000',
    salaryAssignmentDaysOverride: null,
    contractWorkUnitRate: '1000',
    supplyMode: 'works_only',
    contractMaterialTotal: null,
    internalMaterialPurchaseCost: null,
    fixedOverhead: '0',
    monthlyOverhead: '0',
    otherDirectCost: '0',
    reservePct: '0',
    targetMarginPct: '20',
    ...overrides,
  };
}

describe('BuildPlan AI P0 Calculation Core — Acceptance Math & Calendar', () => {
  it('C01 & S01: 1000 m2, 4 workers, 80 m2/shift, 8h -> 0.4 ph/m2, 400 ph, 13 shifts (Feb 17) vs 7 shifts (Feb 9)', () => {
    const oneCrew = calculateP0Operation(makeBaseInput({ assignedCrews: 1 }));
    expect(oneCrew.schedule.personHoursPerUnit).toBe('0.4');
    expect(oneCrew.schedule.totalProductivePersonHours).toBe('400');
    expect(oneCrew.schedule.workShifts).toBe(13);
    expect(oneCrew.schedule.workStartDate).toBe('2027-02-01');
    expect(oneCrew.schedule.workFinishDate).toBe('2027-02-17');
    expect(oneCrew.schedule.peakHeadcount).toBe(4);

    const twoCrews = calculateP0Operation(makeBaseInput({ assignedCrews: 2 }));
    expect(twoCrews.schedule.personHoursPerUnit).toBe('0.4');
    expect(twoCrews.schedule.totalProductivePersonHours).toBe('400');
    expect(twoCrews.schedule.workShifts).toBe(7);
    expect(twoCrews.schedule.workStartDate).toBe('2027-02-01');
    expect(twoCrews.schedule.workFinishDate).toBe('2027-02-09');
    expect(twoCrews.schedule.peakHeadcount).toBe(8);
  });

  it('C02: Piecework 450 RUB/m2 on 1000 m2 is 450 000 RUB for both 1 and 2 identical crews', () => {
    const oneCrew = calculateP0Operation(makeBaseInput({ assignedCrews: 1, internalPieceRate: '450' }));
    const twoCrews = calculateP0Operation(makeBaseInput({ assignedCrews: 2, internalPieceRate: '450' }));

    expect(oneCrew.economics.costPiecework).toBe('450000.00');
    expect(twoCrews.economics.costPiecework).toBe('450000.00');
    expect(oneCrew.schedule.workShifts).toBe(13);
    expect(twoCrews.schedule.workShifts).toBe(7);
  });

  it('C03: 4 salaried workers at 120 000 RUB/month -> 480 000 RUB full Feb 2027, 240 000 RUB for 14/28 days', () => {
    expect(computeProRataMonthFraction('2027-02-01', '2027-02-28').toFixed(4)).toBe('1.0000');
    expect(computeProRataMonthFraction('2027-02-01', '2027-02-14').toFixed(4)).toBe('0.5000');

    const fullMonth = calculateP0Operation(
      makeBaseInput({
        paymentMode: 'salary',
        monthlySalaryPerWorker: '120000',
        crewSize: 4,
        assignedCrews: 1,
        salaryAssignmentDaysOverride: 28,
        contractualFinishDate: '2027-02-28',
      }),
    );
    expect(fullMonth.economics.costSalary).toBe('480000.00');
    expect(fullMonth.economics.costPiecework).toBe('0.00');

    const halfMonth = calculateP0Operation(
      makeBaseInput({
        paymentMode: 'salary',
        monthlySalaryPerWorker: '120000',
        crewSize: 4,
        assignedCrews: 1,
        salaryAssignmentDaysOverride: 14,
        contractualFinishDate: '2027-02-28',
      }),
    );
    expect(halfMonth.economics.costSalary).toBe('240000.00');
  });

  it('C05: R=45M, C=35M, m=20% -> profit 10M, margin 22.22%, required price 43.75M', () => {
    const snap = calculateP0Operation(
      makeBaseInput({
        volume: '1000',
        contractWorkUnitRate: '45000',
        internalPieceRate: '35000',
        reservePct: '0',
        targetMarginPct: '20',
        contractualFinishDate: '2027-03-01',
      }),
    );
    expect(snap.status).toBe('complete');
    expect(snap.economics.revenueTotal).toBe('45000000.00');
    expect(snap.economics.costTotal).toBe('35000000.00');
    expect(snap.economics.profit).toBe('10000000.00');
    expect(snap.economics.marginPct).toBe('22.22');
    expect(snap.economics.requiredContractPrice).toBe('43750000.00');
  });

  it('C06: R=45M, C before reserve=35M, reserve=5% -> reserve 1.75M, C=36.75M, profit 8.25M, margin 18.33%', () => {
    const snap = calculateP0Operation(
      makeBaseInput({
        volume: '1000',
        contractWorkUnitRate: '45000',
        internalPieceRate: '35000',
        reservePct: '5',
        targetMarginPct: '20',
        contractualFinishDate: '2027-03-01',
      }),
    );
    expect(snap.economics.costBaseBeforeReserve).toBe('35000000.00');
    expect(snap.economics.costReserve).toBe('1750000.00');
    expect(snap.economics.costTotal).toBe('36750000.00');
    expect(snap.economics.profit).toBe('8250000.00');
    expect(snap.economics.marginPct).toBe('18.33');
  });

  it('C07: 12 000 m * 250 RUB contract, 140 RUB/m piece -> R=3M, C_piece=1.68M, contribution=1.32M', () => {
    const snap = calculateP0Operation(
      makeBaseInput({
        unit: 'м',
        volume: '12000',
        normPerShift: '400',
        assignedCrews: 2,
        maxCrewsByFront: 3,
        contractWorkUnitRate: '250',
        internalPieceRate: '140',
        contractualFinishDate: '2027-03-31',
      }),
    );
    expect(snap.economics.revenueWork).toBe('3000000.00');
    expect(snap.economics.costPiecework).toBe('1680000.00');
    expect(snap.economics.grossContributionBeforeOverhead).toBe('1320000.00');
  });

  it('C08: Customer-supplied material excluded from revenue and purchase cost; delivery milestone constrains start', () => {
    const snap = calculateP0Operation(
      makeBaseInput({
        volume: '1000',
        contractWorkUnitRate: '2000',
        supplyMode: 'customer_supplied',
        contractMaterialTotal: '1000000',
        internalMaterialPurchaseCost: null,
        materialDeliveryDate: '2027-02-08',
        assignedCrews: 2,
        contractualFinishDate: '2027-02-28',
      }),
    );
    expect(snap.status).toBe('complete');
    expect(snap.economics.revenueTotal).toBe('2000000.00');
    expect(snap.economics.revenueMaterial).toBe('0.00');
    expect(snap.economics.costMaterial).toBe('0.00');
    expect(snap.economics.informationalCustomerMaterial).toBe('1000000.00');
    expect(snap.schedule.workStartDate).toBe('2027-02-08');
  });

  it('C09: Unknown purchase cost or norm yields preliminary status, never silently substitutes zero', () => {
    const missingPurchase = calculateP0Operation(
      makeBaseInput({
        supplyMode: 'contractor_supplied',
        contractMaterialTotal: '250000',
        internalMaterialPurchaseCost: null,
        assignedCrews: 2,
      }),
    );
    expect(missingPurchase.status).toBe('preliminary');
    expect(missingPurchase.isComplete).toBe(false);
    expect(missingPurchase.economics.costMaterial).toBeNull();
    expect(missingPurchase.economics.costTotal).toBeNull();
    expect(missingPurchase.economics.profit).toBeNull();
    expect(missingPurchase.missingFields.map((f) => f.field)).toContain(
      'internalMaterialPurchaseCost',
    );

    const missingNorm = calculateP0Operation(makeBaseInput({ normPerShift: null }));
    expect(missingNorm.status).toBe('preliminary');
    expect(missingNorm.schedule.workShifts).toBeNull();
    expect(missingNorm.schedule.workFinishDate).toBeNull();
    expect(missingNorm.missingFields.map((f) => f.field)).toContain('normPerShift');
  });

  it('C11: Zero revenue leaves margin undefined; target margin 100% triggers validation error', () => {
    const zeroRev = calculateP0Operation(
      makeBaseInput({
        contractWorkUnitRate: '0',
        assignedCrews: 2,
      }),
    );
    expect(zeroRev.economics.revenueTotal).toBe('0.00');
    expect(zeroRev.economics.marginPct).toBeNull();
    expect(zeroRev.diagnostics.some((d) => d.code === 'MARGIN_UNDEFINED_ZERO_REVENUE')).toBe(true);

    const margin100 = calculateP0Operation(makeBaseInput({ targetMarginPct: '100' }));
    expect(margin100.status).toBe('invalid');
    expect(margin100.diagnostics.some((d) => d.code === 'INVALID_TARGET_MARGIN')).toBe(true);
  });

  it('S04, S05, S06: Front limit caps crews, zero norm returns invalid diagnostic, deadline delay measured in calendar days', () => {
    // S04: front allows only 1 crew even when 2 are assigned
    const frontCapped = calculateP0Operation(
      makeBaseInput({
        assignedCrews: 2,
        maxCrewsByFront: 1,
        contractualFinishDate: '2027-02-10',
      }),
    );
    expect(frontCapped.schedule.effectiveCrews).toBe(1);
    expect(frontCapped.schedule.frontLimited).toBe(true);
    expect(frontCapped.schedule.workShifts).toBe(13);
    expect(frontCapped.schedule.workFinishDate).toBe('2027-02-17');
    expect(frontCapped.schedule.calendarDelayDays).toBe(7);
    expect(frontCapped.schedule.meetsDeadline).toBe(false);
    expect(frontCapped.status).toBe('infeasible');

    // S05: zero norm -> invalid diagnostic, no division by zero
    const zeroNorm = calculateP0Operation(makeBaseInput({ normPerShift: '0' }));
    expect(zeroNorm.status).toBe('invalid');
    expect(zeroNorm.diagnostics.some((d) => d.code === 'INVALID_NORM')).toBe(true);

    // S06: with 2 crews and front limit 2 -> meets Feb 10 deadline on Feb 9
    const onTime = calculateP0Operation(
      makeBaseInput({
        assignedCrews: 2,
        maxCrewsByFront: 2,
        contractualFinishDate: '2027-02-10',
      }),
    );
    expect(onTime.schedule.workFinishDate).toBe('2027-02-09');
    expect(onTime.schedule.calendarDelayDays).toBe(-1);
    expect(onTime.schedule.meetsDeadline).toBe(true);
    expect(onTime.status).toBe('complete');
  });

  it('Decimal precision & determinism: avoids binary floating-point drift and keeps identical inputHash', () => {
    const input = makeBaseInput({
      volume: '3',
      contractWorkUnitRate: '0.1',
      internalPieceRate: '0.05',
      fixedOverhead: '0.2',
      assignedCrews: 2,
    });
    const first = calculateP0Operation(input, { calculatedAt: '2027-01-01T00:00:00.000Z' });
    const second = calculateP0Operation(
      { ...input, requestSeq: 99 },
      { calculatedAt: '2027-01-02T00:00:00.000Z' },
    );
    expect(first.economics.revenueWork).toBe('0.30');
    expect(first.economics.costPiecework).toBe('0.15');
    expect(first.economics.costTotal).toBe('0.35');
    expect(first.economics.profit).toBe('-0.05');
    expect(first.inputHash).toBe(second.inputHash);
  });
});

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  DemoPreset,
  P0CalculationInput,
  SavedP0Scenario,
} from '../../shared/contracts.js';
import { calculateP0Operation } from '../calculation/engine.js';

export const SYNTHETIC_DEMO_PRESETS: DemoPreset[] = [
  {
    id: 'plastering-c01',
    name: 'Отделка: Механизированная штукатурка стен',
    subtitle: 'ЖК «Северный», секция 2 (синтетический объект)',
    description:
      'Базовый контрольный пример (C01, C02, S01, S06): 1 000 м², бригада 4 чел., норма 80 м²/смену, старт 01.02.2027, договорной срок 10.02.2027. С 1 бригадой — просрочка 7 кал. дн., с 2 бригадами — сдача в срок.',
    acceptanceTags: ['C01', 'C02', 'S01', 'S06'],
    input: {
      presetId: 'plastering-c01',
      projectName: 'ЖК «Северный», секция 2 (демо-объект)',
      operationName: 'Механизированная штукатурка стен',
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
      contractWorkUnitRate: '850',
      supplyMode: 'contractor_supplied',
      contractMaterialTotal: '220000',
      internalMaterialPurchaseCost: '180000',
      fixedOverhead: '45000',
      monthlyOverhead: '60000',
      otherDirectCost: '0',
      reservePct: '5',
      targetMarginPct: '20',
    },
  },
  {
    id: 'cabling-c07',
    name: 'ЭОМ: Прокладка кабельных линий (давальческие материалы)',
    subtitle: 'БЦ «Меридиан», этаж 3 (синтетический объект)',
    description:
      'Контрольный пример (C07, C08): 12 000 м кабеля, сдельная ставка 140 ₽/м, договорная 250 ₽/м, давальческие материалы на 1 000 000 ₽ исключены из выручки и закупки, веха поставки 08.02.2027.',
    acceptanceTags: ['C07', 'C08'],
    input: {
      presetId: 'cabling-c07',
      projectName: 'БЦ «Меридиан», этаж 3 (демо-объект)',
      operationName: 'Прокладка кабельных линий по лоткам',
      trade: 'Электромонтажники',
      unit: 'м',
      currency: 'RUB',
      taxBasis: 'without_vat',
      volume: '12000',
      normPerShift: '400',
      crewSize: 3,
      shiftHours: '8',
      efficiencyFactor: '1',
      assignedCrews: 2,
      maxCrewsByFront: 3,
      plannedStartDate: '2027-02-01',
      contractualFinishDate: '2027-03-05',
      materialDeliveryDate: '2027-02-08',
      workWeekDays: 5,
      holidays: [],
      paymentMode: 'piecework',
      internalPieceRate: '140',
      monthlySalaryPerWorker: '135000',
      salaryAssignmentDaysOverride: null,
      contractWorkUnitRate: '250',
      supplyMode: 'customer_supplied',
      contractMaterialTotal: '1000000',
      internalMaterialPurchaseCost: null,
      fixedOverhead: '120000',
      monthlyOverhead: '150000',
      otherDirectCost: '35000',
      reservePct: '5',
      targetMarginPct: '25',
    },
  },
  {
    id: 'staff-node-c03',
    name: 'ОВ/ВК: Монтаж тепловых узлов штатной бригадой',
    subtitle: 'Производственный корпус №4 (синтетический объект)',
    description:
      'Контрольный пример (C03): 4 штатных работника по 120 000 ₽/мес., занятость весь февраль 2027 (20 рабочих смен, 28 календарных дней) → точный расчёт ФОТ 480 000 ₽ пропорционально календарным дням.',
    acceptanceTags: ['C03'],
    input: {
      presetId: 'staff-node-c03',
      projectName: 'Производственный корпус №4 (демо-объект)',
      operationName: 'Монтаж и обвязка узлов учёта тепла',
      trade: 'Монтажники ОВ/ВК',
      unit: 'узел',
      currency: 'RUB',
      taxBasis: 'without_vat',
      volume: '100',
      normPerShift: '5',
      crewSize: 4,
      shiftHours: '8',
      efficiencyFactor: '1',
      assignedCrews: 1,
      maxCrewsByFront: 2,
      plannedStartDate: '2027-02-01',
      contractualFinishDate: '2027-02-28',
      materialDeliveryDate: null,
      workWeekDays: 5,
      holidays: [],
      paymentMode: 'salary',
      internalPieceRate: null,
      monthlySalaryPerWorker: '120000',
      salaryAssignmentDaysOverride: 28,
      contractWorkUnitRate: '11500',
      supplyMode: 'works_only',
      contractMaterialTotal: null,
      internalMaterialPurchaseCost: null,
      fixedOverhead: '60000',
      monthlyOverhead: '90000',
      otherDirectCost: '20000',
      reservePct: '5',
      targetMarginPct: '20',
    },
  },
];

export class P0ScenarioStore {
  private readonly filePath: string | null;
  private storageMode: 'file' | 'memory' = 'memory';
  private scenarios: SavedP0Scenario[] = [];

  constructor(dataDir?: string) {
    const resolvedDir = dataDir?.trim()
      ? path.resolve(dataDir.trim())
      : path.resolve(process.cwd(), 'data');

    this.filePath = path.join(resolvedDir, 'p0_scenarios.json');
    this.initStorage(resolvedDir);
  }

  private initStorage(dirPath: string): void {
    if (!this.filePath) {
      return;
    }
    try {
      fs.mkdirSync(dirPath, { recursive: true });
      if (fs.existsSync(this.filePath)) {
        const raw = fs.readFileSync(this.filePath, 'utf-8');
        const parsed = JSON.parse(raw) as SavedP0Scenario[];
        if (Array.isArray(parsed)) {
          this.scenarios = parsed;
        }
      }
      this.storageMode = 'file';
    } catch {
      this.storageMode = 'memory';
    }
  }

  private persist(): void {
    if (this.storageMode !== 'file' || !this.filePath) {
      return;
    }
    try {
      const tmpPath = `${this.filePath}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(this.scenarios, null, 2), 'utf-8');
      fs.renameSync(tmpPath, this.filePath);
    } catch {
      this.storageMode = 'memory';
    }
  }

  getStorageMode(): 'file' | 'memory' {
    return this.storageMode;
  }

  list(): SavedP0Scenario[] {
    return [...this.scenarios];
  }

  save(name: string, input: P0CalculationInput): SavedP0Scenario {
    const cleanName = name.trim().slice(0, 120) || 'Сценарий без названия';
    const snapshot = calculateP0Operation(input);
    const saved: SavedP0Scenario = {
      id: `scn_${crypto.randomUUID().slice(0, 8)}`,
      name: cleanName,
      savedAt: snapshot.calculatedAt,
      input: structuredClone(input),
      snapshot,
    };
    this.scenarios = [saved, ...this.scenarios].slice(0, 30);
    this.persist();
    return saved;
  }

  remove(id: string): boolean {
    const before = this.scenarios.length;
    this.scenarios = this.scenarios.filter((s) => s.id !== id);
    if (this.scenarios.length !== before) {
      this.persist();
      return true;
    }
    return false;
  }
}

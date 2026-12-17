import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  BaselineRecord,
  CatalogState,
  EstimateLine,
  EstimateVersion,
  ExportArtifactRecord,
  ImportProfile,
  OperationDependency,
  ProjectRecord,
  ResourcePoolRecord,
  ScenarioOperation,
  ScenarioRecord,
  SourceFileRecord,
  WorkFront,
} from '../../shared/mvpContracts.js';
import type { OpenRouterRuntimeConfig } from '../ai/openRouterAdapter.js';
import { calculateMvpScenario } from '../calculation/mvpEngine.js';
import { computeEstimateReconciliation } from '../calculation/scenarioSolver.js';

export interface PersistedMvpDatabase {
  schemaVersion: number;
  projects: ProjectRecord[];
  sourceFiles: SourceFileRecord[];
  estimateVersions: EstimateVersion[];
  scenarios: ScenarioRecord[];
  baselines: BaselineRecord[];
  exports: ExportArtifactRecord[];
  catalog: CatalogState;
  importProfiles: ImportProfile[];
  openRouter: OpenRouterRuntimeConfig;
}

function buildDefaultCatalog(): CatalogState {
  return {
    workTypes: [
      {
        id: 'wt_eom_cable_small',
        code: 'EOM-CABLE-SMALL',
        section: 'ЭОМ',
        label: 'Прокладка кабельных линий малого сечения',
        baseUnit: 'м',
        aliases: ['ввгнг', 'кабель 3х1,5', 'кабель 3х2,5', 'прокладка кабельных линий'],
        trade: 'Электромонтажники',
        description: 'Прокладка кабелей сечением до 6 мм² по лоткам и в гофре',
        active: true,
      },
      {
        id: 'wt_eom_cable_heavy',
        code: 'EOM-CABLE-HEAVY',
        section: 'ЭОМ',
        label: 'Прокладка силового кабеля большого сечения',
        baseUnit: 'м',
        aliases: ['силового кабеля', 'большого сечения', '5х50', '5х35'],
        trade: 'Электромонтажники',
        description: 'Прокладка тяжёлого силового кабеля в стояках и электрощитовых',
        active: true,
      },
      {
        id: 'wt_ov_heat_node',
        code: 'OV-HEAT-NODE',
        section: 'ОВ/ВК',
        label: 'Монтаж и обвязка узлов учёта тепла',
        baseUnit: 'узел',
        aliases: ['узлов учёта тепла', 'тепловых узлов', 'обвязка узлов'],
        trade: 'Монтажники ОВ/ВК',
        description: 'Сборка, монтаж и подключение этажных тепловых узлов',
        active: true,
      },
      {
        id: 'wt_ov_hydro_test',
        code: 'OV-HYDRO-TEST',
        section: 'ОВ/ВК',
        label: 'Гидравлические испытания и сдача узлов',
        baseUnit: 'узел',
        aliases: ['гидравлические испытания', 'опрессовка'],
        trade: 'Монтажники ОВ/ВК',
        description: 'Опрессовка и сдача узлов учёта тепла',
        active: true,
      },
      {
        id: 'wt_otd_plaster',
        code: 'OTD-PLASTER-MECH',
        section: 'Отделка',
        label: 'Механизированная штукатурка стен',
        baseUnit: 'м²',
        aliases: ['механизированная штукатурка', 'штукатурка стен'],
        trade: 'Отделочники',
        description: 'Гипсовая штукатурка стен механизированным способом',
        active: true,
      },
      {
        id: 'wt_otd_paint',
        code: 'OTD-PUTTY-PAINT',
        section: 'Отделка',
        label: 'Шпатлёвка и окраска стен МОП',
        baseUnit: 'м²',
        aliases: ['шпатлёвка и окраска', 'окраска стен', 'шпаклевка'],
        trade: 'Отделочники',
        description: 'Шпатлевание в 2 слоя, шлифовка и окраска стен',
        active: true,
      },
    ],
    norms: [
      {
        id: 'norm_eom_small',
        workTypeId: 'wt_eom_cable_small',
        label: 'Кабель малого сечения по лоткам (бригада 3 чел.)',
        method: 'По готовым лоткам',
        crewSize: 3,
        normMode: 'per_shift',
        quantityPerShift: '400',
        personHoursPerUnit: '0.06',
        shiftHours: '8',
        unit: 'м',
        source: 'confirmed',
        effectiveFrom: '2026-01-01',
        effectiveTo: null,
        notes: 'Подтверждённая внутренняя норма подрядчика',
      },
      {
        id: 'norm_eom_heavy',
        workTypeId: 'wt_eom_cable_heavy',
        label: 'Силовой кабель 5х50 в стояках (бригада 3 чел.)',
        method: 'Тяжёлая протяжка с лебёдкой',
        crewSize: 3,
        normMode: 'per_shift',
        quantityPerShift: '80',
        personHoursPerUnit: '0.3',
        shiftHours: '8',
        unit: 'м',
        source: 'confirmed',
        effectiveFrom: '2026-01-01',
        effectiveTo: null,
        notes: 'Отдельная норма для тяжёлого сечения',
      },
      {
        id: 'norm_ov_node',
        workTypeId: 'wt_ov_heat_node',
        label: 'Монтаж узлов учёта тепла (штатная бригада 4 чел.)',
        method: 'Сборка на этаже',
        crewSize: 4,
        normMode: 'per_shift',
        quantityPerShift: '5',
        personHoursPerUnit: '6.4',
        shiftHours: '8',
        unit: 'узел',
        source: 'confirmed',
        effectiveFrom: '2026-01-01',
        effectiveTo: null,
        notes: 'Норма для штатного звена ОВ/ВК',
      },
      {
        id: 'norm_ov_test',
        workTypeId: 'wt_ov_hydro_test',
        label: 'Гидравлические испытания (штатная бригада 4 чел.)',
        method: 'Поэтажная опрессовка',
        crewSize: 4,
        normMode: 'per_shift',
        quantityPerShift: '10',
        personHoursPerUnit: '3.2',
        shiftHours: '8',
        unit: 'узел',
        source: 'confirmed',
        effectiveFrom: '2026-01-01',
        effectiveTo: null,
        notes: 'Выполняется тем же штатным звеном после монтажа',
      },
      {
        id: 'norm_otd_plaster',
        workTypeId: 'wt_otd_plaster',
        label: 'Механизированная штукатурка (бригада 4 чел.)',
        method: 'Станция PFT G4',
        crewSize: 4,
        normMode: 'per_shift',
        quantityPerShift: '80',
        personHoursPerUnit: '0.4',
        shiftHours: '8',
        unit: 'м²',
        source: 'confirmed',
        effectiveFrom: '2026-01-01',
        effectiveTo: null,
        notes: 'Контрольный норматив C01 (1000 м² -> 13 смен 1 бригадой)',
      },
      {
        id: 'norm_otd_paint',
        workTypeId: 'wt_otd_paint',
        label: 'Шпатлёвка и окраска (бригада 4 чел.)',
        method: 'Безвоздушная окраска',
        crewSize: 4,
        normMode: 'per_shift',
        quantityPerShift: '100',
        personHoursPerUnit: '0.32',
        shiftHours: '8',
        unit: 'м²',
        source: 'confirmed',
        effectiveFrom: '2026-01-01',
        effectiveTo: null,
        notes: 'Технологическая пауза 2 рабочих дня после штукатурки на высыхание',
      },
    ],
    resourcePools: [
      {
        id: 'pool_eom',
        name: 'Бригады ЭОМ (сделка)',
        trade: 'Электромонтажники',
        crewSize: 3,
        paymentMode: 'piecework',
        availableCrews: 2,
        monthlySalaryPerWorker: null,
        defaultPieceRate: '140',
        availabilityStart: null,
        availabilityEnd: null,
        applicableWorkTypeIds: ['wt_eom_cable_small', 'wt_eom_cable_heavy'],
        notes: 'Сдельные бригады электромонтажников по 3 чел.',
      },
      {
        id: 'pool_ov_staff',
        name: 'Штатное звено ОВ/ВК',
        trade: 'Монтажники ОВ/ВК',
        crewSize: 4,
        paymentMode: 'salary',
        availableCrews: 1,
        monthlySalaryPerWorker: '120000',
        defaultPieceRate: null,
        availabilityStart: null,
        availabilityEnd: null,
        applicableWorkTypeIds: ['wt_ov_heat_node', 'wt_ov_hydro_test'],
        notes: '4 штатных специалиста, полная стоимость с начислениями 120 000 ₽/мес.',
      },
      {
        id: 'pool_otd',
        name: 'Бригады отделочников (сделка)',
        trade: 'Отделочники',
        crewSize: 4,
        paymentMode: 'piecework',
        availableCrews: 2,
        monthlySalaryPerWorker: null,
        defaultPieceRate: '450',
        availabilityStart: null,
        availabilityEnd: null,
        applicableWorkTypeIds: ['wt_otd_plaster', 'wt_otd_paint'],
        notes: 'Сдельные отделочные звенья по 4 чел.',
      },
    ],
    rates: [
      {
        id: 'rate_eom_small',
        targetType: 'work_type',
        targetId: 'wt_eom_cable_small',
        label: 'Сделка: кабель малого сечения',
        rateType: 'piece_per_unit',
        amount: '115.00',
        unit: 'м',
        includedCharges: 'Сдельная выплата бригаде',
        effectiveFrom: '2026-01-01',
        effectiveTo: null,
        source: 'confirmed',
        notes: '',
      },
      {
        id: 'rate_eom_heavy',
        targetType: 'work_type',
        targetId: 'wt_eom_cable_heavy',
        label: 'Сделка: силовой кабель 5х50',
        rateType: 'piece_per_unit',
        amount: '380.00',
        unit: 'м',
        includedCharges: 'Сдельная выплата бригаде',
        effectiveFrom: '2026-01-01',
        effectiveTo: null,
        source: 'confirmed',
        notes: '',
      },
      {
        id: 'rate_ov_salary',
        targetType: 'resource_pool',
        targetId: 'pool_ov_staff',
        label: 'Полная стоимость штатного монтажника ОВ/ВК',
        rateType: 'salary_month',
        amount: '120000.00',
        unit: 'чел./мес.',
        includedCharges: 'Оклад + страховые взносы и НДФЛ',
        effectiveFrom: '2026-01-01',
        effectiveTo: null,
        source: 'confirmed',
        notes: '',
      },
      {
        id: 'rate_otd_plaster',
        targetType: 'work_type',
        targetId: 'wt_otd_plaster',
        label: 'Сделка: механизированная штукатурка',
        rateType: 'piece_per_unit',
        amount: '450.00',
        unit: 'м²',
        includedCharges: 'Сдельная выплата бригаде',
        effectiveFrom: '2026-01-01',
        effectiveTo: null,
        source: 'confirmed',
        notes: '',
      },
      {
        id: 'rate_otd_paint',
        targetType: 'work_type',
        targetId: 'wt_otd_paint',
        label: 'Сделка: шпатлёвка и окраска',
        rateType: 'piece_per_unit',
        amount: '340.00',
        unit: 'м²',
        includedCharges: 'Сдельная выплата бригаде',
        effectiveFrom: '2026-01-01',
        effectiveTo: null,
        source: 'confirmed',
        notes: '',
      },
    ],
    dependencyTemplates: [
      {
        id: 'dt_ov_test',
        predecessorWorkTypeCode: 'OV-HEAT-NODE',
        successorWorkTypeCode: 'OV-HYDRO-TEST',
        relation: 'FS',
        lagDays: 0,
        lagCalendar: 'work',
        rationale: 'Испытания выполняются сразу после монтажа узлов',
        source: 'confirmed',
      },
      {
        id: 'dt_otd_dry',
        predecessorWorkTypeCode: 'OTD-PLASTER-MECH',
        successorWorkTypeCode: 'OTD-PUTTY-PAINT',
        relation: 'FS',
        lagDays: 2,
        lagCalendar: 'work',
        rationale: 'Технологическая сушка штукатурного слоя 2 рабочих дня перед шпатлёвкой',
        source: 'confirmed',
      },
    ],
  };
}

function buildSeededDatabase(): PersistedMvpDatabase {
  const now = '2026-12-16T12:00:00.000Z';
  const catalog = buildDefaultCatalog();
  const projectId = 'proj_severny_k2';
  const evId = 'ev_severny_v1';
  const scnBaseId = 'scn_severny_base';
  const scnFastId = 'scn_severny_fast';
  const scnTightId = 'scn_severny_tight';

  const lines: EstimateLine[] = [
    {
      id: 'ln_eom_1',
      logicalLineKey: 'эом|эом-01|прокладка кабельных линий ввгнгаls 3х15 по лоткам',
      sourceSheet: 'Смета КП',
      sourceRow: 7,
      code: 'ЭОМ-01',
      description: 'Прокладка кабельных линий ВВГнг(А)-LS 3х1,5 по лоткам',
      originalUnit: 'м',
      normalizedUnit: 'м',
      section: 'ЭОМ',
      front: 'Секция 1',
      rowType: 'work',
      quantity: '6500',
      workUnitPrice: '180.00',
      materialUnitPrice: '0.00',
      workTotal: '1170000.00',
      materialTotal: '0.00',
      combinedTotal: null,
      supplyMode: 'customer_supplied',
      taxBasis: 'without_vat',
      hasFormula: false,
      missingCachedValue: false,
      mismatchWarning: null,
      confidence: 'high',
      workTypeCode: 'EOM-CABLE-SMALL',
      groupLabel: 'Кабельные линии',
      notes: '',
    },
    {
      id: 'ln_eom_2',
      logicalLineKey: 'эом|эом-02|прокладка кабельных линий ввгнгаls 3х25 по лоткам',
      sourceSheet: 'Смета КП',
      sourceRow: 8,
      code: 'ЭОМ-02',
      description: 'Прокладка кабельных линий ВВГнг(А)-LS 3х2,5 по лоткам',
      originalUnit: 'м',
      normalizedUnit: 'м',
      section: 'ЭОМ',
      front: 'Секция 1',
      rowType: 'work',
      quantity: '5500',
      workUnitPrice: '210.00',
      materialUnitPrice: '0.00',
      workTotal: '1155000.00',
      materialTotal: '0.00',
      combinedTotal: null,
      supplyMode: 'customer_supplied',
      taxBasis: 'without_vat',
      hasFormula: false,
      missingCachedValue: false,
      mismatchWarning: null,
      confidence: 'high',
      workTypeCode: 'EOM-CABLE-SMALL',
      groupLabel: 'Кабельные линии',
      notes: '',
    },
    {
      id: 'ln_eom_3',
      logicalLineKey: 'эом|эом-03|прокладка силового кабеля большого сечения 5х50 в стояках',
      sourceSheet: 'Смета КП',
      sourceRow: 9,
      code: 'ЭОМ-03',
      description: 'Прокладка силового кабеля большого сечения 5х50 в стояках',
      originalUnit: 'м',
      normalizedUnit: 'м',
      section: 'ЭОМ',
      front: 'Электрощитовая',
      rowType: 'work',
      quantity: '800',
      workUnitPrice: '650.00',
      materialUnitPrice: '0.00',
      workTotal: '520000.00',
      materialTotal: '0.00',
      combinedTotal: null,
      supplyMode: 'customer_supplied',
      taxBasis: 'without_vat',
      hasFormula: false,
      missingCachedValue: false,
      mismatchWarning: null,
      confidence: 'high',
      workTypeCode: 'EOM-CABLE-HEAVY',
      groupLabel: 'Кабельные линии',
      notes: '',
    },
    {
      id: 'ln_eom_m1',
      logicalLineKey: 'эом|эом-м1|кабель силовой поставка заказчика давальческий материал',
      sourceSheet: 'Смета КП',
      sourceRow: 10,
      code: 'ЭОМ-М1',
      description: 'Кабель силовой (поставка заказчика — давальческий материал)',
      originalUnit: 'компл',
      normalizedUnit: 'компл',
      section: 'ЭОМ',
      front: 'Секция 1',
      rowType: 'material',
      quantity: '1',
      workUnitPrice: '0.00',
      materialUnitPrice: '1000000.00',
      workTotal: '0.00',
      materialTotal: '1000000.00',
      combinedTotal: null,
      supplyMode: 'customer_supplied',
      taxBasis: 'without_vat',
      hasFormula: false,
      missingCachedValue: false,
      mismatchWarning: null,
      confidence: 'high',
      workTypeCode: null,
      groupLabel: 'Кабельные линии',
      notes: 'Информационная стоимость заказчика, не включается в выручку и закупки подрядчика',
    },
    {
      id: 'ln_ov_1',
      logicalLineKey: 'оввк|ов-01|монтаж и обвязка узлов учёта тепла на этажах',
      sourceSheet: 'Смета КП',
      sourceRow: 13,
      code: 'ОВ-01',
      description: 'Монтаж и обвязка узлов учёта тепла на этажах',
      originalUnit: 'узел',
      normalizedUnit: 'узел',
      section: 'ОВ/ВК',
      front: 'Секция 1',
      rowType: 'work',
      quantity: '60',
      workUnitPrice: '11500.00',
      materialUnitPrice: '0.00',
      workTotal: '690000.00',
      materialTotal: '0.00',
      combinedTotal: null,
      supplyMode: 'works_only',
      taxBasis: 'without_vat',
      hasFormula: false,
      missingCachedValue: false,
      mismatchWarning: null,
      confidence: 'high',
      workTypeCode: 'OV-HEAT-NODE',
      groupLabel: 'Тепловые узлы',
      notes: '',
    },
    {
      id: 'ln_ov_2',
      logicalLineKey: 'оввк|ов-02|гидравлические испытания и сдача тепловых узлов',
      sourceSheet: 'Смета КП',
      sourceRow: 14,
      code: 'ОВ-02',
      description: 'Гидравлические испытания и сдача тепловых узлов',
      originalUnit: 'узел',
      normalizedUnit: 'узел',
      section: 'ОВ/ВК',
      front: 'Секция 1',
      rowType: 'work',
      quantity: '60',
      workUnitPrice: '3500.00',
      materialUnitPrice: '0.00',
      workTotal: '210000.00',
      materialTotal: '0.00',
      combinedTotal: null,
      supplyMode: 'works_only',
      taxBasis: 'without_vat',
      hasFormula: false,
      missingCachedValue: false,
      mismatchWarning: null,
      confidence: 'high',
      workTypeCode: 'OV-HYDRO-TEST',
      groupLabel: 'Тепловые узлы',
      notes: '',
    },
    {
      id: 'ln_otd_1',
      logicalLineKey: 'отделка|отд-01|механизированная штукатурка стен гипсовой смесью',
      sourceSheet: 'Смета КП',
      sourceRow: 16,
      code: 'ОТД-01',
      description: 'Механизированная штукатурка стен гипсовой смесью',
      originalUnit: 'м2',
      normalizedUnit: 'м²',
      section: 'Отделка',
      front: 'Секция 2',
      rowType: 'work',
      quantity: '1000',
      workUnitPrice: '850.00',
      materialUnitPrice: '220.00',
      workTotal: '850000.00',
      materialTotal: '220000.00',
      combinedTotal: null,
      supplyMode: 'contractor_supplied',
      taxBasis: 'without_vat',
      hasFormula: false,
      missingCachedValue: false,
      mismatchWarning: null,
      confidence: 'high',
      workTypeCode: 'OTD-PLASTER-MECH',
      groupLabel: 'Отделка стен МОП',
      notes: '',
    },
    {
      id: 'ln_otd_2',
      logicalLineKey: 'отделка|отд-02|шпатлёвка и окраска стен моп в 2 слоя',
      sourceSheet: 'Смета КП',
      sourceRow: 17,
      code: 'ОТД-02',
      description: 'Шпатлёвка и окраска стен МОП в 2 слоя',
      originalUnit: 'м2',
      normalizedUnit: 'м²',
      section: 'Отделка',
      front: 'Секция 2',
      rowType: 'work',
      quantity: '1000',
      workUnitPrice: '620.00',
      materialUnitPrice: '190.00',
      workTotal: '620000.00',
      materialTotal: '190000.00',
      combinedTotal: null,
      supplyMode: 'contractor_supplied',
      taxBasis: 'without_vat',
      hasFormula: false,
      missingCachedValue: false,
      mismatchWarning: null,
      confidence: 'high',
      workTypeCode: 'OTD-PUTTY-PAINT',
      groupLabel: 'Отделка стен МОП',
      notes: '',
    },
  ];

  const estimateVersion: EstimateVersion = {
    id: evId,
    projectId,
    parentVersionId: null,
    sourceFileId: null,
    versionNumber: 1,
    status: 'confirmed',
    label: 'Версия 1 (КП базовое, синтетическая смета)',
    comment: 'Синтетический пример с ЭОМ (давальческий кабель), штатным звеном ОВ/ВК и отделкой',
    taxBasis: 'without_vat',
    profileSnapshot: null,
    lines,
    reconciliation: computeEstimateReconciliation(lines),
    diffFromParent: null,
    roundingRemainder: null,
    createdAt: now,
    confirmedAt: now,
  };

  const fronts: WorkFront[] = [
    {
      id: 'fr_sec1',
      code: 'Ф-1',
      name: 'Секция 1 (этажи 1–6)',
      releaseDate: '2027-02-01',
      maxCrews: 3,
      zone: 'Секция 1',
      notes: 'Готов с начала проекта',
    },
    {
      id: 'fr_panel',
      code: 'Ф-ЭЩ',
      name: 'Электрощитовая',
      releaseDate: '2027-02-08',
      maxCrews: 1,
      zone: 'Подвал / стояки',
      notes: 'Стеснённые условия — не более 1 бригады',
    },
    {
      id: 'fr_sec2',
      code: 'Ф-2',
      name: 'Секция 2 (МОП)',
      releaseDate: '2027-02-01',
      maxCrews: 2,
      zone: 'Секция 2',
      notes: 'Максимум 2 бригады отделочников',
    },
  ];

  const milestones = [
    {
      id: 'ms_cable_delivery',
      name: 'Поставка давальческого кабеля заказчиком',
      date: '2027-02-08',
      kind: 'material_delivery' as const,
      responsibleParty: 'Заказчик',
      notes: 'Веха поставки сохраняется в графике, стоимость не включается в выручку подрядчика (C08)',
    },
    {
      id: 'ms_sec2_ready',
      name: 'Передача фронта Секции 2 под отделку',
      date: '2027-02-03',
      kind: 'front_release' as const,
      responsibleParty: 'Генподрядчик',
      notes: 'Доступно с 03.02.2027',
    },
  ];

  const baseOperations: ScenarioOperation[] = [
    {
      id: 'op_eom_small',
      code: 'ЭОМ-01/02',
      section: 'ЭОМ',
      groupLabel: 'Кабельные линии',
      label: 'Прокладка кабеля малого сечения (3х1,5 и 3х2,5)',
      workTypeId: 'wt_eom_cable_small',
      trade: 'Электромонтажники',
      frontId: 'fr_sec1',
      unit: 'м',
      volume: '12000',
      allocations: [
        {
          estimateLineId: 'ln_eom_1',
          quantityShare: '6500',
          contractWorkValue: '1170000.00',
          contractMaterialValue: '0.00',
          contractCombinedValue: '0.00',
          role: 'work',
          conversionFactor: '1',
        },
        {
          estimateLineId: 'ln_eom_2',
          quantityShare: '5500',
          contractWorkValue: '1155000.00',
          contractMaterialValue: '0.00',
          contractCombinedValue: '0.00',
          role: 'work',
          conversionFactor: '1',
        },
      ],
      normPerShift: '400',
      normSource: 'confirmed',
      crewSize: 3,
      shiftHours: '8',
      efficiencyFactor: '1',
      maxCrewsByFront: 2,
      resourcePoolId: 'pool_eom',
      assignedCrews: 2,
      paymentMode: 'piecework',
      internalPieceRate: '115',
      pieceRateSource: 'confirmed',
      monthlySalaryPerWorker: null,
      supplyMode: 'customer_supplied',
      contractWorkTotal: '2325000.00',
      contractMaterialTotal: '0.00',
      contractCombinedTotal: '0.00',
      informationalCustomerMaterial: '1000000.00',
      internalMaterialPurchaseCost: '0.00',
      materialCostSource: 'confirmed',
      milestoneIds: ['ms_cable_delivery'],
      notes: 'Объединены две однородные линии малого сечения; тяжёлый кабель вынесен отдельно (I02)',
    },
    {
      id: 'op_eom_heavy',
      code: 'ЭОМ-03',
      section: 'ЭОМ',
      groupLabel: 'Кабельные линии',
      label: 'Прокладка силового кабеля 5х50 в стояках',
      workTypeId: 'wt_eom_cable_heavy',
      trade: 'Электромонтажники',
      frontId: 'fr_panel',
      unit: 'м',
      volume: '800',
      allocations: [
        {
          estimateLineId: 'ln_eom_3',
          quantityShare: '800',
          contractWorkValue: '520000.00',
          contractMaterialValue: '0.00',
          contractCombinedValue: '0.00',
          role: 'work',
          conversionFactor: '1',
        },
      ],
      normPerShift: '80',
      normSource: 'confirmed',
      crewSize: 3,
      shiftHours: '8',
      efficiencyFactor: '1',
      maxCrewsByFront: 1,
      resourcePoolId: 'pool_eom',
      assignedCrews: 1,
      paymentMode: 'piecework',
      internalPieceRate: '380',
      pieceRateSource: 'confirmed',
      monthlySalaryPerWorker: null,
      supplyMode: 'customer_supplied',
      contractWorkTotal: '520000.00',
      contractMaterialTotal: '0.00',
      contractCombinedTotal: '0.00',
      informationalCustomerMaterial: null,
      internalMaterialPurchaseCost: '0.00',
      materialCostSource: 'confirmed',
      milestoneIds: ['ms_cable_delivery'],
      notes: 'Отдельная трудоёмкость для большого сечения; фронт ограничен 1 бригадой',
    },
    {
      id: 'op_ov_mount',
      code: 'ОВ-01',
      section: 'ОВ/ВК',
      groupLabel: 'Тепловые узлы',
      label: 'Монтаж и обвязка узлов учёта тепла',
      workTypeId: 'wt_ov_heat_node',
      trade: 'Монтажники ОВ/ВК',
      frontId: 'fr_sec1',
      unit: 'узел',
      volume: '60',
      allocations: [
        {
          estimateLineId: 'ln_ov_1',
          quantityShare: '60',
          contractWorkValue: '690000.00',
          contractMaterialValue: '0.00',
          contractCombinedValue: '0.00',
          role: 'work',
          conversionFactor: '1',
        },
      ],
      normPerShift: '5',
      normSource: 'confirmed',
      crewSize: 4,
      shiftHours: '8',
      efficiencyFactor: '1',
      maxCrewsByFront: 1,
      resourcePoolId: 'pool_ov_staff',
      assignedCrews: 1,
      paymentMode: 'salary',
      internalPieceRate: null,
      pieceRateSource: 'confirmed',
      monthlySalaryPerWorker: '120000',
      supplyMode: 'works_only',
      contractWorkTotal: '690000.00',
      contractMaterialTotal: '0.00',
      contractCombinedTotal: '0.00',
      informationalCustomerMaterial: null,
      internalMaterialPurchaseCost: '0.00',
      materialCostSource: 'confirmed',
      milestoneIds: [],
      notes: 'Выполняется штатным звеном ОВ/ВК (4 чел.)',
    },
    {
      id: 'op_ov_test',
      code: 'ОВ-02',
      section: 'ОВ/ВК',
      groupLabel: 'Тепловые узлы',
      label: 'Гидравлические испытания и сдача узлов',
      workTypeId: 'wt_ov_hydro_test',
      trade: 'Монтажники ОВ/ВК',
      frontId: 'fr_sec1',
      unit: 'узел',
      volume: '60',
      allocations: [
        {
          estimateLineId: 'ln_ov_2',
          quantityShare: '60',
          contractWorkValue: '210000.00',
          contractMaterialValue: '0.00',
          contractCombinedValue: '0.00',
          role: 'work',
          conversionFactor: '1',
        },
      ],
      normPerShift: '10',
      normSource: 'confirmed',
      crewSize: 4,
      shiftHours: '8',
      efficiencyFactor: '1',
      maxCrewsByFront: 1,
      resourcePoolId: 'pool_ov_staff',
      assignedCrews: 1,
      paymentMode: 'salary',
      internalPieceRate: null,
      pieceRateSource: 'confirmed',
      monthlySalaryPerWorker: '120000',
      supplyMode: 'works_only',
      contractWorkTotal: '210000.00',
      contractMaterialTotal: '0.00',
      contractCombinedTotal: '0.00',
      informationalCustomerMaterial: null,
      internalMaterialPurchaseCost: '0.00',
      materialCostSource: 'confirmed',
      milestoneIds: [],
      notes: 'Последовательно за монтажом тем же штатным звеном без двойного учёта ФОТ (C04)',
    },
    {
      id: 'op_otd_plaster',
      code: 'ОТД-01',
      section: 'Отделка',
      groupLabel: 'Отделка стен МОП',
      label: 'Механизированная штукатурка стен',
      workTypeId: 'wt_otd_plaster',
      trade: 'Отделочники',
      frontId: 'fr_sec2',
      unit: 'м²',
      volume: '1000',
      allocations: [
        {
          estimateLineId: 'ln_otd_1',
          quantityShare: '1000',
          contractWorkValue: '850000.00',
          contractMaterialValue: '220000.00',
          contractCombinedValue: '0.00',
          role: 'work',
          conversionFactor: '1',
        },
      ],
      normPerShift: '80',
      normSource: 'confirmed',
      crewSize: 4,
      shiftHours: '8',
      efficiencyFactor: '1',
      maxCrewsByFront: 2,
      resourcePoolId: 'pool_otd',
      assignedCrews: 2,
      paymentMode: 'piecework',
      internalPieceRate: '450',
      pieceRateSource: 'confirmed',
      monthlySalaryPerWorker: null,
      supplyMode: 'contractor_supplied',
      contractWorkTotal: '850000.00',
      contractMaterialTotal: '220000.00',
      contractCombinedTotal: '0.00',
      informationalCustomerMaterial: null,
      internalMaterialPurchaseCost: '185000.00',
      materialCostSource: 'confirmed',
      milestoneIds: ['ms_sec2_ready'],
      notes: 'Материалы подрядчика (закупочная себестоимость 185 000 ₽)',
    },
    {
      id: 'op_otd_paint',
      code: 'ОТД-02',
      section: 'Отделка',
      groupLabel: 'Отделка стен МОП',
      label: 'Шпатлёвка и окраска стен МОП',
      workTypeId: 'wt_otd_paint',
      trade: 'Отделочники',
      frontId: 'fr_sec2',
      unit: 'м²',
      volume: '1000',
      allocations: [
        {
          estimateLineId: 'ln_otd_2',
          quantityShare: '1000',
          contractWorkValue: '620000.00',
          contractMaterialValue: '190000.00',
          contractCombinedValue: '0.00',
          role: 'work',
          conversionFactor: '1',
        },
      ],
      normPerShift: '100',
      normSource: 'confirmed',
      crewSize: 4,
      shiftHours: '8',
      efficiencyFactor: '1',
      maxCrewsByFront: 2,
      resourcePoolId: 'pool_otd',
      assignedCrews: 2,
      paymentMode: 'piecework',
      internalPieceRate: '340',
      pieceRateSource: 'confirmed',
      monthlySalaryPerWorker: null,
      supplyMode: 'contractor_supplied',
      contractWorkTotal: '620000.00',
      contractMaterialTotal: '190000.00',
      contractCombinedTotal: '0.00',
      informationalCustomerMaterial: null,
      internalMaterialPurchaseCost: '155000.00',
      materialCostSource: 'confirmed',
      milestoneIds: [],
      notes: 'После сушки штукатурки (лаг 2 раб. дн.)',
    },
  ];

  const baseDeps: OperationDependency[] = [
    {
      id: 'dep_ov_1_2',
      predecessorId: 'op_ov_mount',
      successorId: 'op_ov_test',
      relation: 'FS',
      lagDays: 0,
      lagCalendar: 'work',
      source: 'confirmed',
      rationale: 'Испытания после монтажа всех узлов',
    },
    {
      id: 'dep_otd_1_2',
      predecessorId: 'op_otd_plaster',
      successorId: 'op_otd_paint',
      relation: 'FS',
      lagDays: 2,
      lagCalendar: 'work',
      source: 'confirmed',
      rationale: 'Технологический перерыв 2 раб. дня на высыхание штукатурки',
    },
  ];

  const baseScenario: ScenarioRecord = {
    id: scnBaseId,
    projectId,
    estimateVersionId: evId,
    parentScenarioId: null,
    name: 'Базовый расчёт (2 бриг. ЭОМ, 1 штат ОВ, 2 бриг. Отделка)',
    mode: 'fixed_resources',
    isFrozen: false,
    plannedStartDate: '2027-02-01',
    contractualFinishDate: '2027-03-19',
    workWeekDays: 5,
    holidays: ['2027-02-23', '2027-03-08'],
    taxBasis: 'without_vat',
    fixedOverhead: '180000',
    monthlyOverhead: '240000',
    otherDirectCost: '65000',
    reservePct: '5',
    targetMarginPct: '20',
    fronts,
    milestones,
    resourcePools: structuredClone(catalog.resourcePools),
    operations: baseOperations,
    dependencies: baseDeps,
    latestSnapshot: null,
    createdAt: now,
    updatedAt: now,
  };
  baseScenario.latestSnapshot = calculateMvpScenario(baseScenario, {
    calculatedAt: now,
    estimateVersion,
  });

  // Scenario 2: Accelerated (+1 EOM crew, 6-day work week)
  const fastScenario: ScenarioRecord = structuredClone(baseScenario);
  fastScenario.id = scnFastId;
  fastScenario.parentScenarioId = scnBaseId;
  fastScenario.name = 'Ускоренный (6-дневка + 3 бригады ЭОМ)';
  fastScenario.mode = 'fixed_deadline';
  fastScenario.workWeekDays = 6;
  fastScenario.resourcePools = fastScenario.resourcePools.map((p) =>
    p.id === 'pool_eom' ? { ...p, availableCrews: 3 } : p,
  );
  fastScenario.latestSnapshot = calculateMvpScenario(fastScenario, {
    calculatedAt: now,
    estimateVersion,
  });

  // Scenario 3: Deficit scenario (only 1 crew in EOM & 1 crew in OTD -> shows delay & deficit)
  const tightScenario: ScenarioRecord = structuredClone(baseScenario);
  tightScenario.id = scnTightId;
  tightScenario.parentScenarioId = scnBaseId;
  tightScenario.name = 'Стресс-тест нехватки людей (по 1 бригаде ЭОМ и Отделки)';
  tightScenario.mode = 'fixed_resources';
  tightScenario.resourcePools = tightScenario.resourcePools.map((p) =>
    p.id === 'pool_eom' || p.id === 'pool_otd' ? { ...p, availableCrews: 1 } : p,
  );
  tightScenario.latestSnapshot = calculateMvpScenario(tightScenario, {
    calculatedAt: now,
    estimateVersion,
  });

  const baselineId = 'base_severny_1';
  const baseline: BaselineRecord = {
    id: baselineId,
    projectId,
    scenarioId: scnBaseId,
    title: 'Базовый план №1 (к договору подряда)',
    approvedAt: now,
    snapshot: structuredClone(baseScenario.latestSnapshot),
  };

  const project: ProjectRecord = {
    id: projectId,
    name: 'ЖК «Северный», корпус 2 — Инженерные и отделочные работы',
    code: 'СЕВ-К2',
    clientName: 'ООО «Северный Девелопмент» (синтетический)',
    contractorName: 'ООО «ИнжСтройПодряд» (синтетический)',
    currency: 'RUB',
    taxBasis: 'without_vat',
    defaultSupplyMode: 'contractor_supplied',
    plannedStartDate: '2027-02-01',
    contractualFinishDate: '2027-03-19',
    workWeekDays: 5,
    holidays: ['2027-02-23', '2027-03-08'],
    archived: false,
    activeEstimateVersionId: evId,
    activeScenarioId: scnBaseId,
    baselineId,
    createdAt: now,
    updatedAt: now,
  };

  return {
    schemaVersion: 1,
    projects: [project],
    sourceFiles: [],
    estimateVersions: [estimateVersion],
    scenarios: [baseScenario, fastScenario, tightScenario],
    baselines: [baseline],
    exports: [],
    catalog,
    importProfiles: [],
    openRouter: {
      baseUrl: process.env.OPENROUTER_BASE_URL?.trim() || 'https://openrouter.ai/api/v1',
      model: process.env.OPENROUTER_MODEL?.trim() || '',
      timeoutSeconds: Number(process.env.OPENROUTER_TIMEOUT_SECONDS || 30) || 30,
      consentGiven: false,
    },
  };
}

export class MvpDataStore {
  private readonly baseDir: string;
  private readonly uploadsDir: string;
  private readonly dbFilePath: string;
  private storageMode: 'file' | 'memory' = 'memory';
  private db: PersistedMvpDatabase;

  constructor(dataDir?: string) {
    this.baseDir = dataDir?.trim()
      ? path.resolve(dataDir.trim())
      : path.resolve(process.cwd(), 'data');
    this.uploadsDir = path.join(this.baseDir, 'uploads');
    this.dbFilePath = path.join(this.baseDir, 'mvp_state.json');
    this.db = buildSeededDatabase();
    this.init();
  }

  private init(): void {
    try {
      fs.mkdirSync(this.baseDir, { recursive: true });
      fs.mkdirSync(this.uploadsDir, { recursive: true });
      if (fs.existsSync(this.dbFilePath)) {
        const raw = fs.readFileSync(this.dbFilePath, 'utf-8');
        const parsed = JSON.parse(raw) as PersistedMvpDatabase;
        if (parsed && Array.isArray(parsed.projects) && parsed.catalog) {
          this.db = parsed;
        }
      } else {
        this.storageMode = 'file';
        this.persist();
      }
      this.storageMode = 'file';
    } catch {
      this.storageMode = 'memory';
    }
  }

  persist(): void {
    if (this.storageMode !== 'file') return;
    try {
      const tmpPath = `${this.dbFilePath}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(this.db, null, 2), 'utf-8');
      fs.renameSync(tmpPath, this.dbFilePath);
    } catch {
      this.storageMode = 'memory';
    }
  }

  getStorageMode(): 'file' | 'memory' {
    return this.storageMode;
  }

  getState(): PersistedMvpDatabase {
    return this.db;
  }

  /**
   * Store an immutable copy of an uploaded Excel file inside confined uploadsDir.
   */
  saveImmutableSourceFile(
    projectId: string,
    originalName: string,
    buffer: Buffer,
    sha256: string,
    sheetNames: string[],
  ): SourceFileRecord {
    const id = `src_${crypto.randomUUID().slice(0, 8)}`;
    const safeExt = originalName.toLowerCase().endsWith('.xlsm') ? '.xlsm' : '.xlsx';
    const fileName = `${id}_${sha256.slice(0, 12)}${safeExt}`;
    const resolvedPath = path.resolve(this.uploadsDir, fileName);

    // Path confinement check
    if (!resolvedPath.startsWith(this.uploadsDir + path.sep)) {
      throw new Error('Недопустимый путь сохранения исходного файла.');
    }

    if (this.storageMode === 'file') {
      fs.mkdirSync(this.uploadsDir, { recursive: true });
      if (!fs.existsSync(resolvedPath)) {
        fs.writeFileSync(resolvedPath, buffer);
      }
    }

    const record: SourceFileRecord = {
      id,
      projectId,
      originalName: originalName.replace(/[^\p{L}\p{N}._ -]/gu, '_').slice(0, 160),
      sha256,
      sizeBytes: buffer.length,
      sheetNames,
      storedRelativePath: fileName,
      importedAt: new Date().toISOString(),
    };

    // Also keep in-memory fallback map for memory-only test runs
    this.memoryFileBuffers.set(id, Buffer.from(buffer));
    this.db.sourceFiles.unshift(record);
    this.persist();
    return record;
  }

  private readonly memoryFileBuffers = new Map<string, Buffer>();

  readSourceFileBuffer(sourceFileId: string): Buffer | null {
    const mem = this.memoryFileBuffers.get(sourceFileId);
    if (mem) return mem;

    const record = this.db.sourceFiles.find((f) => f.id === sourceFileId);
    if (!record) return null;

    const resolvedPath = path.resolve(this.uploadsDir, record.storedRelativePath);
    if (!resolvedPath.startsWith(this.uploadsDir + path.sep)) {
      return null;
    }
    if (fs.existsSync(resolvedPath)) {
      return fs.readFileSync(resolvedPath);
    }
    return null;
  }

  /**
   * Generate operations from a confirmed/draft EstimateVersion using the catalog (auto-substitution P2).
   * Groups homogeneous work lines with same workTypeCode + front + unit while preserving 100% conservation!
   */
  generateOperationsFromEstimate(
    estimateVersion: EstimateVersion,
    fronts: WorkFront[],
    resourcePools: ResourcePoolRecord[],
  ): { operations: ScenarioOperation[]; dependencies: OperationDependency[] } {
    const catalog = this.db.catalog;
    const workLines = estimateVersion.lines.filter(
      (l) => l.rowType === 'work' || l.rowType === 'combined',
    );
    const matLines = estimateVersion.lines.filter((l) => l.rowType === 'material');

    // Group compatible work lines: same section + group/workType + front + normalizedUnit + supplyMode
    const grouped = new Map<string, EstimateLine[]>();
    for (const line of workLines) {
      const groupKey = line.workTypeCode
        ? `${line.section}|${line.workTypeCode}|${line.front}|${line.normalizedUnit}|${line.supplyMode}`
        : `single|${line.id}`;
      const arr = grouped.get(groupKey) ?? [];
      arr.push(line);
      grouped.set(groupKey, arr);
    }

    const frontByName = new Map(fronts.map((f) => [f.name.toLowerCase(), f]));
    const operations: ScenarioOperation[] = [];
    const opByWorkTypeCode = new Map<string, string>();

    let idx = 1;
    for (const groupLines of grouped.values()) {
      const first = groupLines[0];
      const wt = first.workTypeCode
        ? catalog.workTypes.find((w) => w.code === first.workTypeCode) ?? null
        : null;
      const norm = wt
        ? catalog.norms.find((n) => n.workTypeId === wt.id && n.source === 'confirmed') ??
          catalog.norms.find((n) => n.workTypeId === wt.id) ??
          null
        : null;
      const pool = wt
        ? resourcePools.find((p) => p.applicableWorkTypeIds.includes(wt.id)) ??
          resourcePools.find((p) => p.trade === wt.trade) ??
          null
        : null;
      const pieceRateRecord = wt
        ? catalog.rates.find(
            (r) => r.targetType === 'work_type' && r.targetId === wt.id && r.rateType === 'piece_per_unit',
          ) ?? null
        : null;

      let frontMatch = first.front
        ? frontByName.get(first.front.toLowerCase()) ??
          fronts.find((f) => f.name.toLowerCase().includes(first.front.toLowerCase())) ??
          null
        : fronts[0] ?? null;
      if (!frontMatch && fronts.length > 0) frontMatch = fronts[0];

      let totalVol = 0;
      let totalWork = 0;
      let totalMat = 0;
      let totalComb = 0;
      let infoCustMat = 0;

      const allocations = groupLines.map((l) => {
        const q = Number(l.quantity ?? 0) || 0;
        const w = Number(l.workTotal ?? 0) || 0;
        const m = Number(l.materialTotal ?? 0) || 0;
        const c = Number(l.combinedTotal ?? 0) || 0;
        totalVol += q;
        totalWork += w;
        if (l.supplyMode === 'customer_supplied') {
          infoCustMat += m;
        } else {
          totalMat += m;
        }
        totalComb += c;
        return {
          estimateLineId: l.id,
          quantityShare: l.quantity ?? '0',
          contractWorkValue: l.workTotal ?? '0.00',
          contractMaterialValue: l.supplyMode === 'customer_supplied' ? '0.00' : (l.materialTotal ?? '0.00'),
          contractCombinedValue: l.combinedTotal ?? '0.00',
          role: l.rowType === 'combined' ? ('combined' as const) : ('work' as const),
          conversionFactor: '1',
        };
      });

      const opId = `op_gen_${crypto.randomUUID().slice(0, 6)}`;
      if (wt) opByWorkTypeCode.set(wt.code, opId);

      const paymentMode = pool?.paymentMode ?? 'piecework';
      const internalPieceRate =
        paymentMode === 'piecework' ? (pieceRateRecord?.amount ?? pool?.defaultPieceRate ?? null) : null;

      operations.push({
        id: opId,
        code: groupLines.length === 1 ? first.code || `ОП-${idx}` : `${first.code}+`,
        section: first.section || wt?.section || 'Общий раздел',
        groupLabel: first.groupLabel || wt?.label || first.section || 'Группа работ',
        label:
          groupLines.length === 1
            ? first.description
            : `${wt?.label ?? first.description} (${groupLines.length} поз.)`,
        workTypeId: wt?.id ?? null,
        trade: wt?.trade ?? pool?.trade ?? 'Монтажники',
        frontId: frontMatch?.id ?? null,
        unit: first.normalizedUnit || first.originalUnit || 'шт',
        volume: String(Number(totalVol.toFixed(3))),
        allocations,
        normPerShift: norm?.quantityPerShift ?? null,
        normSource: norm ? norm.source : 'missing',
        crewSize: norm?.crewSize ?? pool?.crewSize ?? 4,
        shiftHours: norm?.shiftHours ?? '8',
        efficiencyFactor: '1',
        maxCrewsByFront: frontMatch?.maxCrews ?? null,
        resourcePoolId: pool?.id ?? null,
        assignedCrews: Math.max(1, Math.min(pool?.availableCrews ?? 1, frontMatch?.maxCrews ?? 2)),
        paymentMode,
        internalPieceRate,
        pieceRateSource: internalPieceRate !== null ? 'confirmed' : 'missing',
        monthlySalaryPerWorker: pool?.monthlySalaryPerWorker ?? null,
        supplyMode: first.supplyMode,
        contractWorkTotal: totalWork.toFixed(2),
        contractMaterialTotal: totalMat.toFixed(2),
        contractCombinedTotal: totalComb.toFixed(2),
        informationalCustomerMaterial: infoCustMat > 0 ? infoCustMat.toFixed(2) : null,
        // Never substitute contract material price as internal purchase cost automatically (C09 / IMPORT_AI.md)!
        internalMaterialPurchaseCost:
          first.supplyMode === 'contractor_supplied' && totalMat > 0 ? null : '0.00',
        materialCostSource:
          first.supplyMode === 'contractor_supplied' && totalMat > 0 ? 'missing' : 'confirmed',
        milestoneIds: [],
        notes:
          first.supplyMode === 'contractor_supplied' && totalMat > 0
            ? 'Укажите закупочную себестоимость материалов (цена заказчика не подставляется автоматически)'
            : '',
      });
      idx += 1;
    }

    // Link standalone customer-supplied materials as informational value onto first matching section op
    for (const ml of matLines) {
      const targetOp = operations.find((o) => o.section === ml.section);
      if (targetOp && ml.supplyMode === 'customer_supplied') {
        const prev = Number(targetOp.informationalCustomerMaterial ?? 0);
        const add = Number(ml.materialTotal ?? 0);
        targetOp.informationalCustomerMaterial = (prev + add).toFixed(2);
      }
    }

    // Auto-apply dependency templates from catalog
    const dependencies: OperationDependency[] = [];
    for (const dt of catalog.dependencyTemplates) {
      const predId = opByWorkTypeCode.get(dt.predecessorWorkTypeCode);
      const succId = opByWorkTypeCode.get(dt.successorWorkTypeCode);
      if (predId && succId && predId !== succId) {
        dependencies.push({
          id: `dep_gen_${crypto.randomUUID().slice(0, 6)}`,
          predecessorId: predId,
          successorId: succId,
          relation: 'FS',
          lagDays: dt.lagDays,
          lagCalendar: dt.lagCalendar,
          source: dt.source,
          rationale: dt.rationale,
        });
      }
    }

    return { operations, dependencies };
  }
}

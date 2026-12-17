export type TaxBasis = 'without_vat' | 'with_vat' | 'with_vat_20';

export type PaymentMode = 'piecework' | 'salary';

export type StaffingType = 'permanent_staff' | 'temporary_staff' | 'piecework';

export type SupplyMode = 'contractor_supplied' | 'customer_supplied' | 'works_only' | 'mixed';

export type WorkWeekMode = 5 | 6 | 7;

export type CalculationStatus = 'complete' | 'preliminary' | 'infeasible' | 'invalid';

export interface P0CalculationInput {
  presetId: string;
  projectName: string;
  operationName: string;
  trade: string;
  unit: string;
  currency: 'RUB';
  taxBasis: TaxBasis;
  vatRatePct?: string;
  /** Volume of work in operation units (Decimal string >= 0) */
  volume: string;
  /** Norm output per shift for one reference crew (Decimal string > 0, or null if unknown) */
  normPerShift: string | null;
  /** Headcount in one reference crew (integer >= 1) */
  crewSize: number;
  /** Shift duration in hours (Decimal string > 0) */
  shiftHours: string;
  /** Productivity/condition coefficient (Decimal string > 0) */
  efficiencyFactor: string;
  /** Number of identical crews assigned to operation (integer >= 1) */
  assignedCrews: number;
  /** Maximum crews permitted on the work front (integer >= 1 or null if unlimited) */
  maxCrewsByFront: number | null;
  /** Planned start calendar date (ISO YYYY-MM-DD) */
  plannedStartDate: string;
  /** Target contractual finish calendar date (ISO YYYY-MM-DD or null) */
  contractualFinishDate: string | null;
  /** Material delivery / front release milestone date (ISO YYYY-MM-DD or null) */
  materialDeliveryDate: string | null;
  /** Working days per week: 5 (Mon-Fri), 6 (Mon-Sat), 7 (Mon-Sun) */
  workWeekDays: WorkWeekMode;
  /** Holiday exclusion dates (ISO YYYY-MM-DD) */
  holidays: string[];
  /** Labor payment model */
  paymentMode: PaymentMode;
  /** Internal piecework rate per unit (Decimal string >= 0, or null if unknown) */
  internalPieceRate: string | null;
  /** Full monthly internal cost per salaried worker (Decimal string >= 0, or null if unknown) */
  monthlySalaryPerWorker: string | null;
  /** Optional explicit calendar days in month for salaried retention (null = use scheduled span) */
  salaryAssignmentDaysOverride: number | null;
  /** Contractual unit rate for works (Decimal string >= 0, or null if unknown) */
  contractWorkUnitRate: string | null;
  /** Material supply mode */
  supplyMode: SupplyMode;
  /** Contractual material sum (or informational value if customer_supplied) */
  contractMaterialTotal: string | null;
  /** Internal contractor purchase cost for materials (null if unknown when contractor_supplied) */
  internalMaterialPurchaseCost: string | null;
  /** Fixed project overhead (Decimal string >= 0) */
  fixedOverhead: string;
  /** Time-based monthly overhead pro-rated by calendar days (Decimal string >= 0) */
  monthlyOverhead: string;
  /** Other explicit direct costs (mobilization, housing, etc.; Decimal string >= 0) */
  otherDirectCost: string;
  /** Reserve percentage on cost base before reserve (Decimal string >= 0) */
  reservePct: string;
  /** Target contract margin percentage (Decimal string, 0 <= m < 100) */
  targetMarginPct: string;
  /** Optional client request sequence number for stale-response protection */
  requestSeq?: number;
}

export interface MissingFieldInfo {
  field: string;
  label: string;
}

export interface DiagnosticMessage {
  code: string;
  severity: 'error' | 'warning' | 'info';
  field?: string;
  message: string;
}

export interface ScheduledDayLoad {
  date: string;
  isWorkday: boolean;
  isMilestoneWait: boolean;
  activeCrews: number;
  headcount: number;
  plannedVolume: string;
  productiveHours: string;
}

export interface P0ScheduleResult {
  effectiveCrews: number;
  frontLimited: boolean;
  peakHeadcount: number;
  effectiveOutputPerShift: string | null;
  personHoursPerUnit: string | null;
  totalProductivePersonHours: string | null;
  workShifts: number | null;
  workStartDate: string | null;
  workFinishDate: string | null;
  calendarDurationDays: number | null;
  contractualFinishDate: string | null;
  calendarDelayDays: number | null;
  meetsDeadline: boolean | null;
  dailyLoad: ScheduledDayLoad[];
  dailyLoadTruncated: boolean;
}

export interface P0EconomicsResult {
  currency: 'RUB';
  taxBasis: TaxBasis;
  vatRatePct?: string;
  revenueWork: string | null;
  revenueMaterial: string | null;
  revenueTotal: string | null;
  informationalCustomerMaterial: string | null;
  costPiecework: string | null;
  costSalary: string | null;
  costMaterial: string | null;
  costOverheadFixed: string;
  costOverheadTime: string | null;
  costOverheadTotal: string | null;
  costOther: string;
  costBaseBeforeReserve: string | null;
  costReserve: string | null;
  costTotal: string | null;
  knownCostSubtotal: string;
  grossContributionBeforeOverhead: string | null;
  profit: string | null;
  marginPct: string | null;
  markupPct: string | null;
  requiredContractPrice: string | null;
  priceDeltaToTarget: string | null;
  roundingRule: string;
}

export interface P0CalculationSnapshot {
  engineVersion: string;
  inputHash: string;
  calculatedAt: string;
  requestSeq: number | null;
  status: CalculationStatus;
  statusLabel: string;
  isComplete: boolean;
  missingFields: MissingFieldInfo[];
  diagnostics: DiagnosticMessage[];
  assumptions: string[];
  schedule: P0ScheduleResult;
  economics: P0EconomicsResult;
}

export interface DemoPreset {
  id: string;
  name: string;
  subtitle: string;
  description: string;
  acceptanceTags: string[];
  input: P0CalculationInput;
}

export interface SavedP0Scenario {
  id: string;
  name: string;
  savedAt: string;
  input: P0CalculationInput;
  snapshot: P0CalculationSnapshot;
}

export interface HealthResponse {
  status: 'ok';
  app: string;
  phase: string;
  engineVersion: string;
  storageMode: 'sqlite' | 'file' | 'memory';
  runtimeEnvironment?: 'local' | 'cloud_preview';
  instanceId?: string;
  nodeVersion?: string;
  timestamp: string;
}

export interface DemoBootstrapResponse {
  presets: DemoPreset[];
  defaultPresetId: string;
  initialSnapshot: P0CalculationSnapshot;
  savedScenarios: SavedP0Scenario[];
}

export interface ApiErrorResponse {
  code: string;
  message: string;
  fields?: Array<{ field: string; message: string }>;
}

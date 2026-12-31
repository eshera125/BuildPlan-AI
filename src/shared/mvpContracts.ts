import type {
  CalculationStatus,
  DiagnosticMessage,
  MissingFieldInfo,
  PaymentMode,
  StaffingType,
  SupplyMode,
  TaxBasis,
  WorkWeekMode,
} from './contracts.js';

export type DataSourceStatus =
  | 'confirmed'
  | 'estimated_from_analog'
  | 'ai_suggested'
  | 'missing';

export type EstimateRowType =
  | 'section'
  | 'work'
  | 'material'
  | 'combined'
  | 'subtotal'
  | 'adjustment'
  | 'note'
  | 'ignored';

export type ScenarioMode = 'fixed_resources' | 'fixed_deadline' | 'fixed_budget';

export type LagCalendarMode = 'work' | 'calendar';

export type MilestoneKind = 'front_release' | 'material_delivery' | 'acceptance' | 'custom';

export type ExportMode = 'contract' | 'production' | 'economics' | 'normalized_estimate';
export type ExportFormat = 'xlsx' | 'pdf';
export type ExportScale = 'days' | 'weeks' | 'months';
export type PageSize = 'A3' | 'A4';
export type PageOrientation = 'landscape' | 'portrait';
export type AggregationLevel = 'section' | 'group' | 'operation';

export interface ProjectRecord {
  id: string;
  name: string;
  code: string;
  clientName: string;
  contractorName: string;
  currency: 'RUB';
  taxBasis: TaxBasis;
  vatRatePct?: string;
  defaultSupplyMode: SupplyMode;
  plannedStartDate: string;
  contractualFinishDate: string | null;
  workWeekDays: WorkWeekMode;
  holidays: string[];
  archived: boolean;
  activeEstimateVersionId: string | null;
  activeScenarioId: string | null;
  baselineId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SourceFileRecord {
  id: string;
  projectId: string;
  originalName: string;
  sha256: string;
  sizeBytes: number;
  sheetNames: string[];
  storedRelativePath: string;
  importedAt: string;
}

export interface ColumnMapping {
  code: number | null;
  description: number | null;
  unit: number | null;
  quantity: number | null;
  workUnitPrice: number | null;
  materialUnitPrice: number | null;
  workTotal: number | null;
  materialTotal: number | null;
  combinedTotal: number | null;
  section: number | null;
  front: number | null;
  supplyMode: number | null;
}

export interface ImportProfile {
  id: string;
  name: string;
  sheetName: string;
  headerRowIndex: number; // 1-based Excel row index
  dataStartRowIndex: number; // 1-based Excel row index
  dataEndRowIndex: number | null;
  includeHiddenRows: boolean;
  priceVariant: 'primary' | 'was' | 'became';
  columns: ColumnMapping;
  createdAt: string;
}

export interface RawSheetRowPreview {
  rowNumber: number;
  isHidden: boolean;
  values: Array<string | null>;
  formulas: Array<string | null>;
  missingCachedCells: number[];
}

export interface SheetPreview {
  name: string;
  totalRows: number;
  totalColumns: number;
  hiddenRowCount: number;
  mergedCellCount: number;
  formulaCellCount: number;
  missingCachedValueCount: number;
  headersPreview: string[];
  rows: RawSheetRowPreview[];
  suggestedProfile: Omit<ImportProfile, 'id' | 'name' | 'createdAt'>;
  hasWasBecameColumns: boolean;
  wasBecameMapping?: {
    was: Partial<ColumnMapping>;
    became: Partial<ColumnMapping>;
  };
}

export interface WorkbookPreviewResponse {
  sourceFile: SourceFileRecord;
  sheets: SheetPreview[];
  warnings: string[];
}

export interface EstimateLine {
  id: string;
  logicalLineKey: string;
  sourceSheet: string;
  sourceRow: number;
  code: string;
  description: string;
  originalUnit: string;
  normalizedUnit: string;
  section: string;
  front: string;
  rowType: EstimateRowType;
  quantity: string | null;
  workUnitPrice: string | null;
  materialUnitPrice: string | null;
  workTotal: string | null;
  materialTotal: string | null;
  combinedTotal: string | null;
  supplyMode: SupplyMode;
  taxBasis: TaxBasis;
  hasFormula: boolean;
  missingCachedValue: boolean;
  mismatchWarning: string | null;
  confidence: 'high' | 'medium' | 'low' | 'manual';
  workTypeCode: string | null;
  groupLabel: string | null;
  notes: string;
}

export interface EstimateReconciliation {
  totalSourceRows: number;
  includedMoneyRows: number;
  excludedRows: number;
  subtotalRowsCount: number;
  computedWorkTotal: string;
  computedMaterialTotal: string;
  computedCombinedTotal: string;
  computedContractTotal: string;
  customerSuppliedInfoTotal: string;
  reportedSubtotalsSum: string | null;
  mismatchCount: number;
  missingCachedCount: number;
  warnings: string[];
}

export interface EstimateVersionDiff {
  parentVersionId: string;
  addedKeys: string[];
  removedKeys: string[];
  changedLines: Array<{
    logicalLineKey: string;
    description: string;
    oldQuantity: string | null;
    newQuantity: string | null;
    oldTotal: string | null;
    newTotal: string | null;
  }>;
  ambiguousMatches: Array<{
    newLineId: string;
    description: string;
    candidateKeys: string[];
  }>;
}

export interface EstimateVersion {
  id: string;
  /** Replaced when draft lines or reconciliation change; version id itself is stable. */
  linesRevision?: string;
  projectId: string;
  parentVersionId: string | null;
  sourceFileId: string | null;
  versionNumber: number;
  status: 'draft' | 'confirmed';
  label: string;
  comment: string;
  taxBasis: TaxBasis;
  vatRatePct?: string;
  profileSnapshot: Omit<ImportProfile, 'id' | 'createdAt'> | null;
  lines: EstimateLine[];
  reconciliation: EstimateReconciliation;
  diffFromParent: EstimateVersionDiff | null;
  roundingRemainder: string | null;
  actualContractDelta?: string | null;
  createdAt: string;
  confirmedAt: string | null;
}

// --- P2 Catalog Entities ---

export interface WorkTypeRecord {
  id: string;
  code: string;
  section: string;
  label: string;
  baseUnit: string;
  aliases: string[];
  trade: string;
  description: string;
  active: boolean;
}

export interface NormRecord {
  id: string;
  workTypeId: string;
  label: string;
  method: string;
  crewSize: number;
  normMode: 'per_shift' | 'hours_per_unit';
  quantityPerShift: string | null;
  personHoursPerUnit: string | null;
  shiftHours: string;
  unit: string;
  source: DataSourceStatus;
  effectiveFrom: string;
  effectiveTo: string | null;
  notes: string;
}

export interface ResourcePoolRecord {
  id: string;
  name: string;
  trade: string;
  crewSize: number;
  paymentMode: PaymentMode;
  /** Distinguishes permanent staff retained across the project, temporary mobilized staff, and piecework */
  staffingType?: StaffingType;
  /** For permanent staff: 'project_span' (default) retains across full project; 'assigned_span' retains only across pool's assigned ops */
  retentionMode?: 'project_span' | 'assigned_span';
  availableCrews: number;
  monthlySalaryPerWorker: string | null;
  defaultPieceRate: string | null;
  availabilityStart: string | null;
  availabilityEnd: string | null;
  /** Optional explicit staff retention/mobilization period independent of operation start/finish dates */
  retentionStart?: string | null;
  retentionEnd?: string | null;
  applicableWorkTypeIds: string[];
  notes: string;
}

export interface RateRecord {
  id: string;
  targetType: 'work_type' | 'resource_pool';
  targetId: string;
  label: string;
  rateType: 'piece_per_unit' | 'salary_month' | 'material_purchase';
  amount: string;
  unit: string;
  includedCharges: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  source: DataSourceStatus;
  notes: string;
}

export interface DependencyTemplateRecord {
  id: string;
  predecessorWorkTypeCode: string;
  successorWorkTypeCode: string;
  relation: 'FS';
  lagDays: number;
  lagCalendar: LagCalendarMode;
  rationale: string;
  source: DataSourceStatus;
}

export interface CatalogState {
  workTypes: WorkTypeRecord[];
  norms: NormRecord[];
  resourcePools: ResourcePoolRecord[];
  rates: RateRecord[];
  dependencyTemplates: DependencyTemplateRecord[];
}

// --- P3 Scheduling & Operations ---

export interface WorkFront {
  id: string;
  code: string;
  name: string;
  releaseDate: string | null;
  availableUntil?: string | null;
  blockedPeriods?: Array<{ startDate: string; endDate: string; reason?: string }>;
  maxCrews: number | null;
  zone: string;
  notes: string;
}

export interface Milestone {
  id: string;
  name: string;
  date: string;
  kind: MilestoneKind;
  responsibleParty: string;
  notes: string;
}

export interface LineAllocation {
  estimateLineId: string;
  quantityShare: string; // Allocated quantity in operation unit
  contractWorkValue: string;
  contractMaterialValue: string;
  contractCombinedValue: string;
  role: 'work' | 'material' | 'combined';
  conversionFactor: string; // e.g. '1' or '100'
}

export interface ScenarioOperation {
  id: string;
  code: string;
  section: string;
  groupLabel: string;
  label: string;
  workTypeId: string | null;
  trade: string;
  frontId: string | null;
  unit: string;
  volume: string;
  /** True when source estimate line(s) had unknown quantity (null) or missing cached Excel formula — never treated as confirmed 0 */
  volumeUnknown?: boolean;
  allocations: LineAllocation[];
  normPerShift: string | null;
  normSource: DataSourceStatus;
  crewSize: number;
  shiftHours: string;
  efficiencyFactor: string;
  maxCrewsByFront: number | null;
  resourcePoolId: string | null;
  assignedCrews: number;
  paymentMode: PaymentMode;
  internalPieceRate: string | null;
  pieceRateSource: DataSourceStatus;
  monthlySalaryPerWorker: string | null;
  supplyMode: SupplyMode;
  contractWorkTotal: string;
  contractMaterialTotal: string;
  contractCombinedTotal: string;
  informationalCustomerMaterial: string | null;
  internalMaterialPurchaseCost: string | null;
  materialCostSource: DataSourceStatus;
  milestoneIds: string[];
  notes: string;
}

export interface OperationDependency {
  id: string;
  predecessorId: string;
  successorId: string;
  relation: 'FS';
  lagDays: number;
  lagCalendar: LagCalendarMode;
  source: DataSourceStatus;
  rationale: string;
}

export interface ScenarioRecord {
  id: string;
  projectId: string;
  estimateVersionId: string | null;
  parentScenarioId: string | null;
  name: string;
  mode: ScenarioMode;
  isFrozen: boolean;
  plannedStartDate: string;
  contractualFinishDate: string | null;
  workWeekDays: WorkWeekMode;
  holidays: string[];
  taxBasis: TaxBasis;
  vatRatePct?: string;
  fixedOverhead: string;
  monthlyOverhead: string;
  /** Optional explicit overhead accrual period independent of operation start/finish dates */
  overheadStartDate?: string | null;
  overheadEndDate?: string | null;
  otherDirectCost: string;
  reservePct: string;
  targetMarginPct: string;
  fronts: WorkFront[];
  milestones: Milestone[];
  resourcePools: ResourcePoolRecord[];
  operations: ScenarioOperation[];
  dependencies: OperationDependency[];
  latestSnapshot: MvpCalculationSnapshot | null;
  createdAt: string;
  updatedAt: string;
}

// --- Calculation Snapshot (Single Source of Truth for UI & Exports) ---

export interface WorkInterval {
  startDate: string;
  endDate: string;
  shifts: number;
}

export interface ScheduledOperationResult {
  operationId: string;
  code: string;
  section: string;
  groupLabel: string;
  label: string;
  trade: string;
  frontId: string | null;
  frontName: string;
  unit: string;
  volume: string;
  resourcePoolId: string | null;
  resourcePoolName: string;
  paymentMode: PaymentMode;
  assignedCrews: number;
  effectiveCrews: number;
  crewSize: number;
  headcount: number;
  effectiveOutputPerShift: string | null;
  personHoursPerUnit: string | null;
  totalProductivePersonHours: string | null;
  workShifts: number | null;
  startDate: string | null;
  finishDate: string | null;
  calendarDurationDays: number | null;
  workIntervals: WorkInterval[];
  activeMonths: string[]; // ['2027-02', '2027-03']
  workDates: string[];
  idleDaysInsideSpan: number;
  frontLimited: boolean;
  poolLimited: boolean;
  delayedByMilestone: string | null;
  delayedByPredecessor: string | null;
  contractRevenue: string;
  costPiecework: string | null;
  allocatedSalaryCost: string | null;
  costMaterial: string | null;
  normSource: DataSourceStatus;
  status: CalculationStatus;
  notes: string;
}

export interface GroupScheduleRollup {
  key: string;
  level: 'section' | 'group';
  section: string;
  label: string;
  operationIds: string[];
  startDate: string | null;
  finishDate: string | null;
  activeMonths: string[];
  occupiedMonthIntervals: Array<{ month: string; workDays: number; isPartial: boolean }>;
  totalWorkShifts: number;
  unit: string | null; // null if heterogeneous units!
  totalVolume: string | null; // null if heterogeneous units!
  contractRevenue: string;
  internalDirectCost: string | null;
}

export interface DailyProjectLoad {
  date: string;
  isWorkday: boolean;
  totalHeadcount: number;
  availableHeadcount: number;
  deficitHeadcount: number;
  byTrade: Record<string, number>;
  byPool: Record<string, number>;
  activeOperationIds: string[];
}

export interface MonthlyProjectLoadSummary {
  month: string;
  workDays: number;
  peakHeadcount: number;
  avgHeadcount: string;
  maxDeficit: number;
  byTradePeak: Record<string, number>;
}

export interface MvpScheduleSnapshot {
  plannedStartDate: string;
  workStartDate: string | null;
  workFinishDate: string | null;
  contractualFinishDate: string | null;
  calendarDurationDays: number | null;
  totalWorkShifts: number;
  calendarDelayDays: number | null;
  meetsDeadline: boolean | null;
  peakHeadcount: number;
  peakHeadcountDate: string | null;
  totalAvailableHeadcount: number;
  maxDeficitHeadcount: number;
  totalProductivePersonHours: string;
  scheduledOperations: ScheduledOperationResult[];
  sectionRollups: GroupScheduleRollup[];
  groupRollups: GroupScheduleRollup[];
  milestones: Milestone[];
  dailyLoad: DailyProjectLoad[];
  monthlyLoadSummary?: MonthlyProjectLoadSummary[];
  dailyLoadTruncated: boolean;
  monthsAxis: string[]; // ['2027-02', '2027-03', ...]
}

export interface SectionEconomicsSummary {
  section: string;
  revenueWork: string;
  revenueMaterial: string;
  revenueCombined: string;
  revenueTotal: string;
  costPiecework: string | null;
  allocatedSalaryCost: string | null;
  costMaterial: string | null;
  directCostTotal: string | null;
}

export interface MvpEconomicsSnapshot {
  currency: 'RUB';
  taxBasis: TaxBasis;
  vatRatePct?: string;
  revenueWork: string;
  revenueMaterial: string;
  revenueCombined: string;
  revenueTotal: string;
  informationalCustomerMaterial: string;
  costPiecework: string | null;
  costSalary: string | null;
  costSalaryPermanent?: string | null;
  costSalaryTemporary?: string | null;
  costSalaryPaidIdle?: string | null;
  costSalaryUnusedStaff?: string | null;
  costSalaryUnallocatedIdle: string | null;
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
  estimateContractTotal?: string | null;
  revenueReconciliationDiff?: string | null;
  isRevenueReconciled?: boolean;
  bySection: SectionEconomicsSummary[];
  roundingRule: string;
}

export interface AllocationAuditItem {
  estimateLineId: string;
  logicalLineKey: string;
  expectedQuantity: string;
  allocatedQuantity: string;
  expectedValue: string;
  allocatedValue: string;
  isBalanced: boolean;
  status?: 'balanced' | 'unallocated' | 'imbalanced';
}

/** Immutable projection of the linked estimate, sufficient to render normalized XLSX. */
export interface NormalizedEstimateSnapshot {
  versionId: string;
  /** Absence in an older snapshot is not proof of matching calculation inputs. */
  linesRevision?: string;
  label: string;
  lines: Array<Pick<EstimateLine,
    'sourceSheet' | 'sourceRow' | 'code' | 'section' | 'rowType' | 'description' |
    'normalizedUnit' | 'originalUnit' | 'quantity' | 'workUnitPrice' | 'workTotal' |
    'materialTotal' | 'combinedTotal' | 'supplyMode' | 'logicalLineKey'>>;
}

export interface MvpCalculationSnapshot {
  id: string;
  scenarioId: string;
  projectId: string;
  estimateVersionId: string | null;
  /** Absent in legacy snapshots: never substitute the current mutable estimate. */
  normalizedEstimate?: NormalizedEstimateSnapshot | null;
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
  schedule: MvpScheduleSnapshot;
  economics: MvpEconomicsSnapshot;
  allocationAudit: {
    checkedLines: number;
    unbalancedCount: number;
    unallocatedCount?: number;
    estimateContractTotal?: string | null;
    allocatedContractTotal?: string | null;
    isRevenueReconciled?: boolean;
    items: AllocationAuditItem[];
  };
}

export interface BaselineRecord {
  id: string;
  projectId: string;
  scenarioId: string;
  title: string;
  approvedAt: string;
  snapshot: MvpCalculationSnapshot;
}

export interface ApproveBaselineRequest {
  scenarioId: string;
  snapshotId: string;
  title?: string;
  confirmPreliminary?: boolean;
}

// --- P4 Scenario Solver ---

export interface PoolSearchBound {
  poolId: string;
  minCrews: number;
  maxCrews: number;
}

export interface ScenarioExploreRequest {
  mode: ScenarioMode;
  targetFinishDate?: string | null;
  targetMarginPct?: string | null;
  maxCostTotal?: string | null;
  poolBounds: PoolSearchBound[];
  allowedWorkWeeks?: WorkWeekMode[];
  maxVariants?: number;
}

export interface ScenarioVariantCandidate {
  id: string;
  label: string;
  poolCrews: Record<string, number>;
  workWeekDays?: WorkWeekMode;
  poolSummary: string;
  status: CalculationStatus;
  workFinishDate: string | null;
  calendarDelayDays: number | null;
  meetsDeadline: boolean | null;
  peakHeadcount: number;
  revenueTotal: string;
  costTotal: string | null;
  profit: string | null;
  marginPct: string | null;
  meetsTarget: boolean;
  /** Separates confirmed feasible variants from preliminary (incomplete data) and infeasible ones */
  feasibilityStatus?: 'confirmed' | 'preliminary' | 'infeasible';
  reason: string;
}

export interface ScenarioExploreResponse {
  mode: ScenarioMode;
  exploredCount: number;
  feasibleCount: number;
  confirmedFeasibleCount?: number;
  preliminaryFeasibleCount?: number;
  bestCandidate: ScenarioVariantCandidate | null;
  candidates: ScenarioVariantCandidate[];
  disclaimer: string;
}

// --- P4 Price Adjustment ---

export interface PriceAdjustmentRequest {
  label: string;
  comment?: string;
  lineIds: string[];
  mode: 'target_delta' | 'percent';
  /** Positive or negative RUB delta when mode === 'target_delta', or pct when mode === 'percent' */
  value: string;
  targetField: 'work' | 'material' | 'combined' | 'work_and_material';
}

// --- P5 Export ---

export interface ExportRequest {
  mode: ExportMode;
  format: ExportFormat;
  scale: ExportScale;
  pageSize: PageSize;
  orientation: PageOrientation;
  aggregationLevel: AggregationLevel;
  includeVolumes: boolean;
  includeContractSums: boolean;
  includeMilestones: boolean;
  contractNumber: string;
  appendixTitle: string;
  clientName: string;
  contractorName: string;
  editionDate: string;
  notes: string;
  sourceType: 'scenario' | 'baseline';
  /** Required for scenario exports: the exact saved snapshot displayed in preview. */
  snapshotId?: string;
}

export interface ExportArtifactRecord {
  id: string;
  projectId: string;
  snapshotId: string;
  mode: ExportMode;
  format: ExportFormat;
  fileName: string;
  sha256: string;
  createdAt: string;
  isBaseline: boolean;
}

// --- P1/P2 AI Classification & Settings ---

export interface OpenRouterPublicSettings {
  apiKeyConfigured: boolean;
  baseUrl: string;
  model: string;
  timeoutSeconds: number;
  consentGiven: boolean;
}

export interface AiClassificationItem {
  lineId: string;
  rowType: EstimateRowType;
  section: string;
  groupLabel: string;
  workTypeCode: string | null;
  proposedWorkType: string | null;
  normId: string | null;
  proposedNormPerShift: string | null;
  proposedCrewSize: number | null;
  proposedPieceRate?: string | null;
  proposedOperationLabel?: string | null;
  confirmationStatus?: 'confirmed' | 'unconfirmed_proposal';
  confidence: 'high' | 'medium' | 'low';
  rationale: string;
  needsReview: boolean;
  source: 'catalog_rule' | 'openrouter_ai';
}

export interface AiDependencySuggestion {
  predecessorWorkTypeCode: string;
  successorWorkTypeCode: string;
  lagDays: number;
  lagCalendar: LagCalendarMode;
  rationale: string;
  source: 'catalog_rule' | 'openrouter_ai';
}

export interface AiGroupingSuggestion {
  groupLabel: string;
  section: string;
  lineIds: string[];
  rationale: string;
  source: 'catalog_rule' | 'openrouter_ai';
}

export interface AiClassificationResponse {
  usedProvider: 'local_catalog' | 'openrouter' | 'hybrid';
  model: string | null;
  batchesProcessed?: number;
  items: AiClassificationItem[];
  dependencySuggestions?: AiDependencySuggestion[];
  groupingSuggestions?: AiGroupingSuggestion[];
  unmatchedLineIds: string[];
  warnings: string[];
}

export interface AiStructureSuggestionResponse {
  usedProvider: 'local_heuristic' | 'openrouter';
  model: string | null;
  sheetName: string;
  headerRowIndex: number;
  dataStartRowIndex: number;
  columns: ColumnMapping;
  confidence: 'high' | 'medium' | 'low';
  rationale: string;
  warnings: string[];
}

export interface MvpBootstrapResponse {
  projects: ProjectRecord[];
  activeProjectId: string | null;
  catalog: CatalogState;
  importProfiles: ImportProfile[];
  openRouterSettings: OpenRouterPublicSettings;
  engineVersion: string;
  storageMode: 'sqlite' | 'file' | 'memory';
  runtimeEnvironment?: 'local' | 'cloud_preview';
}

export interface ProjectWorkspaceResponse {
  project: ProjectRecord;
  sourceFiles: SourceFileRecord[];
  estimateVersions: EstimateVersion[];
  scenarios: ScenarioRecord[];
  baselines: BaselineRecord[];
  exports: ExportArtifactRecord[];
}

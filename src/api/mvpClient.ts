import type { ApiErrorResponse, SupplyMode, TaxBasis } from '../shared/contracts';
import { estimateLinesRevision } from '../shared/variantEstimateRevision';
import type {
  AiClassificationResponse,
  AiStructureSuggestionResponse,
  ApproveBaselineRequest,
  BaselineRecord,
  CatalogState,
  EstimateLine,
  EstimateVersion,
  ExportRequest,
  ImportProfile,
  MvpBootstrapResponse,
  OpenRouterPublicSettings,
  PriceAdjustmentRequest,
  ProjectRecord,
  ProjectWorkspaceResponse,
  ScenarioExploreRequest,
  ScenarioExploreResponse,
  ScenarioRecord,
  WorkbookPreviewResponse,
} from '../shared/mvpContracts';

export class MvpApiError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'MvpApiError';
    this.status = status;
    this.code = code;
  }
}

async function parseJson<T>(res: Response): Promise<T> {
  if (!res.ok) {
    let payload: ApiErrorResponse | null = null;
    try {
      payload = (await res.json()) as ApiErrorResponse;
    } catch {
      // non-json error body
    }
    throw new MvpApiError(
      res.status,
      payload?.code ?? 'HTTP_ERROR',
      payload?.message ?? `Ошибка сервера (HTTP ${res.status}).`,
    );
  }
  if (res.status === 204) {
    return undefined as T;
  }
  return (await res.json()) as T;
}

export async function fetchMvpBootstrap(signal?: AbortSignal): Promise<MvpBootstrapResponse> {
  const res = await fetch('/api/v1/mvp/bootstrap', { signal });
  return parseJson<MvpBootstrapResponse>(res);
}

export async function fetchProjectWorkspace(
  projectId: string,
  signal?: AbortSignal,
): Promise<ProjectWorkspaceResponse> {
  const res = await fetch(`/api/v1/mvp/projects/${encodeURIComponent(projectId)}/workspace`, {
    signal, cache: 'no-store', // A revision check must reach the local server.
  });
  return parseJson<ProjectWorkspaceResponse>(res);
}

export async function rememberOpenedProject(projectId: string): Promise<void> {
  const res = await fetch('/api/v1/mvp/settings/active-project', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ projectId }),
  });
  return parseJson<void>(res);
}

export async function createProject(payload: {
  name: string;
  code?: string;
  clientName?: string;
  contractorName?: string;
  taxBasis: TaxBasis;
  vatRatePct?: string;
  defaultSupplyMode: SupplyMode;
  plannedStartDate: string;
  contractualFinishDate: string | null;
  workWeekDays: 5 | 6 | 7;
}): Promise<{ project: ProjectRecord; scenario: ScenarioRecord }> {
  const res = await fetch('/api/v1/mvp/projects', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return parseJson(res);
}

export async function patchProject(
  projectId: string,
  patch: Partial<ProjectRecord>,
): Promise<ProjectRecord> {
  const res = await fetch(`/api/v1/mvp/projects/${encodeURIComponent(projectId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  return parseJson(res);
}

export async function uploadEstimateWorkbook(
  projectId: string,
  file: File,
): Promise<WorkbookPreviewResponse> {
  const form = new FormData();
  form.append('file', file);
  const res = await fetch(
    `/api/v1/mvp/projects/${encodeURIComponent(projectId)}/import/upload`,
    {
      method: 'POST',
      body: form,
    },
  );
  return parseJson(res);
}

export async function suggestEstimateStructure(
  projectId: string,
  payload: { sourceFileId: string; sheetName?: string; useOpenRouter: boolean },
): Promise<AiStructureSuggestionResponse> {
  const res = await fetch(
    `/api/v1/mvp/projects/${encodeURIComponent(projectId)}/import/suggest-structure`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
  );
  return parseJson(res);
}

export async function confirmEstimateImport(
  projectId: string,
  payload: {
    sourceFileId: string;
    label: string;
    comment?: string;
    taxBasis: TaxBasis;
    vatRatePct?: string;
    defaultSupplyMode: SupplyMode;
    parentVersionId?: string | null;
    saveProfileName?: string;
    profile: Omit<ImportProfile, 'id' | 'createdAt'>;
  },
): Promise<EstimateVersion> {
  const res = await fetch(
    `/api/v1/mvp/projects/${encodeURIComponent(projectId)}/import/confirm`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
  );
  return parseJson(res);
}

// One channel per window; keep its original estimate channel name for already
// open clients. Send only revision hints, never draft values or results.
export type WorkspaceChange = { projectId: string } & (
  { versionId: string; revision: string } | { scenarioId: string; snapshotId: string | null; isFrozen: boolean }
);
let workspaceChanges: BroadcastChannel | undefined;
export function workspaceChangeChannel() {
  try {
    if (typeof BroadcastChannel !== 'undefined') return workspaceChanges ??= new BroadcastChannel('buildplan-estimate-lines');
  } catch { /* Optional; the server always checks the revision. */ }
  return null;
}

function announceChange(change: WorkspaceChange) {
  try { workspaceChangeChannel()?.postMessage(change); }
  catch { /* A committed write is still successful; other windows also check on focus. */ }
}

async function readSavedScenario(response: Response): Promise<ScenarioRecord> {
  const saved = await parseJson<ScenarioRecord>(response);
  announceChange({ projectId: saved.projectId, scenarioId: saved.id,
    snapshotId: saved.latestSnapshot?.id ?? null, isFrozen: saved.isFrozen });
  return saved;
}

export async function updateDraftEstimateLines(
  versionId: string,
  lines: EstimateLine[],
): Promise<EstimateVersion> {
  const res = await fetch(
    `/api/v1/mvp/estimate-versions/${encodeURIComponent(versionId)}/lines`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lines }),
    },
  );
  const saved = await parseJson<EstimateVersion>(res);
  announceChange({ projectId: saved.projectId, versionId: saved.id, revision: estimateLinesRevision(saved) });
  return saved;
}

export async function confirmEstimateVersion(versionId: string): Promise<EstimateVersion> {
  const res = await fetch(
    `/api/v1/mvp/estimate-versions/${encodeURIComponent(versionId)}/confirm`,
    { method: 'POST' },
  );
  return parseJson(res);
}

export async function createAdjustedPriceVersion(
  versionId: string,
  payload: PriceAdjustmentRequest,
): Promise<EstimateVersion> {
  const res = await fetch(
    `/api/v1/mvp/estimate-versions/${encodeURIComponent(versionId)}/adjust-prices`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
  );
  return parseJson(res);
}

export async function classifyEstimateVersion(
  versionId: string,
  options: {
    useOpenRouter?: boolean;
    mode?: 'local' | 'openrouter' | 'hybrid';
    lineIds?: string[];
  },
): Promise<AiClassificationResponse> {
  const res = await fetch(
    `/api/v1/mvp/estimate-versions/${encodeURIComponent(versionId)}/classify`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(options),
    },
  );
  return parseJson(res);
}

export async function saveCatalog(catalog: CatalogState): Promise<CatalogState> {
  const res = await fetch('/api/v1/mvp/catalog', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(catalog),
  });
  return parseJson(res);
}

export async function learnCatalogMappings(payload: {
  mappings: Array<{
    description: string;
    workTypeCode?: string | null;
    newWorkTypeLabel?: string | null;
    section?: string;
    unit?: string;
    trade?: string;
    normPerShift?: string | null;
    crewSize?: number | null;
    pieceRate?: string | null;
    confirmedByUser: boolean;
  }>;
  dependencies?: Array<{
    predecessorWorkTypeCode: string;
    successorWorkTypeCode: string;
    lagDays: number;
    lagCalendar: 'work' | 'calendar';
    rationale: string;
    confirmedByUser: boolean;
  }>;
}): Promise<{
  catalog: CatalogState;
  summary: {
    addedWorkTypes: number;
    addedAliases: number;
    addedNorms: number;
    addedRates: number;
    addedDeps: number;
  };
}> {
  const res = await fetch('/api/v1/mvp/catalog/learn-mappings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return parseJson(res);
}

export async function createScenario(
  projectId: string,
  payload: {
    name?: string;
    cloneFromScenarioId?: string;
    estimateVersionId?: string;
    generateFromEstimate?: boolean;
  },
): Promise<ScenarioRecord> {
  const res = await fetch(`/api/v1/mvp/projects/${encodeURIComponent(projectId)}/scenarios`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return parseJson(res);
}

export async function updateScenario(
  scenarioId: string,
  scenario: Partial<ScenarioRecord> & { requestSeq?: number; editorSessionId?: string; snapshotId?: string },
  signal?: AbortSignal,
): Promise<ScenarioRecord> {
  const res = await fetch(`/api/v1/mvp/scenarios/${encodeURIComponent(scenarioId)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(scenario),
    signal,
  });
  return readSavedScenario(res);
}

export async function freezeScenario(scenarioId: string): Promise<ScenarioRecord> {
  const res = await fetch(`/api/v1/mvp/scenarios/${encodeURIComponent(scenarioId)}/freeze`, {
    method: 'POST',
  });
  return readSavedScenario(res);
}

export async function generateScenarioFromEstimate(
  scenarioId: string,
  estimateVersionId: string,
): Promise<ScenarioRecord> {
  const res = await fetch(
    `/api/v1/mvp/scenarios/${encodeURIComponent(scenarioId)}/generate-from-estimate`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ estimateVersionId }),
    },
  );
  return readSavedScenario(res);
}

export async function deleteScenario(scenarioId: string): Promise<void> {
  const res = await fetch(`/api/v1/mvp/scenarios/${encodeURIComponent(scenarioId)}`, {
    method: 'DELETE',
  });
  return parseJson(res);
}

export async function exploreScenario(
  scenarioId: string,
  payload: ScenarioExploreRequest & { snapshotId: string },
): Promise<ScenarioExploreResponse & { snapshotId: string }> {
  const res = await fetch(`/api/v1/mvp/scenarios/${encodeURIComponent(scenarioId)}/explore`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return parseJson(res);
}

export async function approveProjectBaseline(
  projectId: string,
  payload: ApproveBaselineRequest,
): Promise<BaselineRecord> {
  const res = await fetch(`/api/v1/mvp/projects/${encodeURIComponent(projectId)}/baselines`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return parseJson(res);
}

export async function downloadProjectExport(
  projectId: string,
  payload: ExportRequest & { scenarioId?: string; baselineId?: string },
): Promise<{ blob: Blob; fileName: string; sha256: string | null; snapshotId: string | null }> {
  const res = await fetch(`/api/v1/mvp/projects/${encodeURIComponent(projectId)}/export`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    await parseJson(res);
  }
  const blob = await res.blob();
  const disp = res.headers.get('Content-Disposition') ?? '';
  const match = disp.match(/filename="([^"]+)"/);
  const fileName = match?.[1] ?? `BuildPlan_Export.${payload.format}`;
  const sha256 = res.headers.get('X-Export-Sha256');
  return { blob, fileName, sha256, snapshotId: res.headers.get('X-Export-Snapshot-Id') };
}

export async function saveOpenRouterSettings(payload: {
  baseUrl: string;
  model: string;
  timeoutSeconds: number;
  consentGiven: boolean;
}): Promise<OpenRouterPublicSettings> {
  const res = await fetch('/api/v1/mvp/settings/openrouter', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return parseJson(res);
}

export async function downloadStorageBackup(
  scope: 'full' | 'database_only' = 'full',
): Promise<{ blob: Blob; fileName: string }> {
  const res = await fetch(`/api/v1/mvp/storage/backup?scope=${encodeURIComponent(scope)}`);
  if (!res.ok) {
    await parseJson(res);
  }
  const blob = await res.blob();
  const disp = res.headers.get('Content-Disposition') ?? '';
  const match = disp.match(/filename="([^"]+)"/);
  const fileName = match?.[1] ?? 'BuildPlan_Backup.json';
  return { blob, fileName };
}

export async function restoreStorageBackup(envelope: unknown): Promise<{
  status: string;
  scope?: string;
  projectsCount: number;
  scenariosCount: number;
  estimateVersionsCount: number;
  baselinesCount: number;
  restoredFilesCount?: number;
}> {
  const res = await fetch('/api/v1/mvp/storage/restore', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(envelope),
  });
  return parseJson(res);
}

export async function restoreStorageBackupFile(file: File): Promise<{
  status: string;
  scope?: string;
  projectsCount: number;
  scenariosCount: number;
  estimateVersionsCount: number;
  baselinesCount: number;
  restoredFilesCount?: number;
}> {
  const form = new FormData();
  form.append('file', file);
  const res = await fetch('/api/v1/mvp/storage/restore', {
    method: 'POST',
    body: form,
  });
  return parseJson(res);
}

export function triggerBlobDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

import type { EstimateVersion, ScenarioRecord } from './mvpContracts.js';

// An untouched version needs no extra stored marker. Only *new calculations*
// may record this initial value; never infer one for a historical snapshot.
export const estimateLinesRevision = (version: EstimateVersion) => version.linesRevision ?? version.id;

export function variantEstimateIsCurrent(scenario: ScenarioRecord, version: EstimateVersion | null): boolean {
  const snap = scenario.latestSnapshot;
  if (!snap || snap.scenarioId !== scenario.id || snap.projectId !== scenario.projectId
    || snap.estimateVersionId !== scenario.estimateVersionId) return false;
  if (!scenario.estimateVersionId) return !version;
  return !!version && version.projectId === scenario.projectId && version.id === scenario.estimateVersionId
    && snap.normalizedEstimate?.versionId === version.id
    && snap.normalizedEstimate.linesRevision === estimateLinesRevision(version);
}

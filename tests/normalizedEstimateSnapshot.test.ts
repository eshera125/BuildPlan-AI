import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ExcelJS from 'exceljs';
import request from 'supertest';
import { expect, it } from 'vitest';
import type { EstimateLine, ExportArtifactRecord } from '../src/shared/mvpContracts.js';
import { createApiAppWithLifecycle } from '../src/server/app.js';
import { MvpDataStore } from '../src/server/services/mvpStore.js';
import { MemoryMvpStorage } from '../src/server/storage/memoryStorage.js';

const API = '/api/v1/mvp';

async function workbookText(buffer: Buffer, expectedDescription: string, excludedDescription: string): Promise<string> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  expect(wb.worksheets).toHaveLength(1);
  expect(wb.worksheets[0].name).toBe('Нормализованная смета');
  const cells: string[] = [];
  const descriptions: string[] = [];
  wb.worksheets[0].eachRow((row) => {
    row.eachCell((cell) => cells.push(cell.text));
    descriptions.push(row.getCell(6).text);
  });
  expect(descriptions).toContain(expectedDescription);
  expect(descriptions).not.toContain(excludedDescription);
  return cells.join('\n');
}

it('U04: normalized scenario and baseline rows stay immutable across draft edits, recalculation and SQLite restart', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-normalized-export-'));
  let running = createApiAppWithLifecycle({ dataDir: dir });
  try {
    const projectRes = await request(running.app).post(`${API}/projects`).send({
      name: 'Синтетический объект — проверка редакции сметы', code: 'NORM',
      plannedStartDate: '2027-02-01', contractualFinishDate: '2027-04-30',
      taxBasis: 'without_vat', defaultSupplyMode: 'contractor_supplied', workWeekDays: 5,
    });
    expect(projectRes.status).toBe(201);
    const projectId = projectRes.body.project.id as string;
    const scenarioId = projectRes.body.scenario.id as string;
    const sample = await request(running.app).get(`${API}/sample-estimate.xlsx`).buffer(true)
      .parse((res, callback) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => callback(null, Buffer.concat(chunks)));
      });
    expect(sample.status).toBe(200);
    const upload = await request(running.app).post(`${API}/projects/${projectId}/import/upload`)
      .attach('file', sample.body as Buffer, 'synthetic.xlsx');
    expect(upload.status).toBe(201);
    const version = await request(running.app).post(`${API}/projects/${projectId}/import/confirm`).send({
      sourceFileId: upload.body.sourceFile.id, label: 'Синтетическая смета №1',
      taxBasis: 'without_vat', defaultSupplyMode: 'contractor_supplied',
      profile: { ...upload.body.sheets[0].suggestedProfile, name: 'Synthetic' },
    });
    expect(version.status).toBe(201);
    expect(version.body.status).toBe('draft');
    const versionId = version.body.id as string;
    const lines = version.body.lines as EstimateLine[];
    const linePath = `${API}/estimate-versions/${versionId}/lines`;
    const initialLines = lines.map((line, i) => i === 0 ? { ...line, description: 'SYNTHETIC-OLD-111' } : line);
    expect((await request(running.app).put(linePath).send({ lines: initialLines })).status).toBe(200);
    const scenarioPath = `${API}/scenarios/${scenarioId}`;
    const generated = await request(running.app).post(`${scenarioPath}/generate-from-estimate`).send({ estimateVersionId: versionId });
    expect(generated.status).toBe(200);
    expect(generated.body.latestSnapshot.normalizedEstimate.versionId).toBe(versionId);
    const previousSnapshotId = generated.body.latestSnapshot.id as string;
    const resaved = await request(running.app).put(scenarioPath).send({ targetMarginPct: '26' });
    expect(resaved.status).toBe(200);
    const originalScenarioId = resaved.body.latestSnapshot.id as string;
    expect(originalScenarioId).not.toBe(previousSnapshotId);
    const workspacePath = `${API}/projects/${projectId}/workspace`;
    const baselinePath = `${API}/projects/${projectId}/baselines`;
    const beforeApproval = (await request(running.app).get(workspacePath)).body;
    expect(beforeApproval.baselines).toHaveLength(0);
    const missingApproval = await request(running.app).post(baselinePath)
      .send({ scenarioId, confirmPreliminary: true });
    expect(missingApproval.status).toBe(422);
    const staleApproval = await request(running.app).post(baselinePath)
      .send({ scenarioId, snapshotId: previousSnapshotId, confirmPreliminary: true });
    expect(staleApproval.status).toBe(409);
    expect(staleApproval.body).toMatchObject({ code: 'SNAPSHOT_CONFLICT', requestedSnapshotId: previousSnapshotId, currentSnapshotId: originalScenarioId });
    expect((await request(running.app).get(workspacePath)).body).toMatchObject({ baselines: [], project: { baselineId: null } });
    const baseline = await request(running.app).post(`${API}/projects/${projectId}/baselines`)
      .send({ scenarioId, snapshotId: originalScenarioId, title: 'План для теста', confirmPreliminary: true });
    expect(baseline.status).toBe(201);
    expect(baseline.body.snapshot).toEqual(resaved.body.latestSnapshot);
    const baselineId = baseline.body.id as string;
    const baseSnapshotId = baseline.body.snapshot.id as string;
    const exportPath = `${API}/projects/${projectId}/export`;
    const exportPayload = { mode: 'normalized_estimate', format: 'xlsx' };
    const scenarioPayload = { ...exportPayload, sourceType: 'scenario', scenarioId, snapshotId: originalScenarioId };
    const baselinePayload = { ...exportPayload, sourceType: 'baseline', baselineId };
    const exportAndCheck = async (
      payload: Record<string, string>, snapshotId: string, marker: string, absentMarker: string, method: 'get' | 'post',
    ) => {
      const req = method === 'get' ? request(running.app).get(exportPath).query(payload) : request(running.app).post(exportPath).send(payload);
      const res = await req.buffer(true).parse((response, callback) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () => callback(null, Buffer.concat(chunks)));
      });
      expect(res.status).toBe(200);
      expect(res.headers['x-export-snapshot-id']).toBe(snapshotId);
      const text = await workbookText(res.body as Buffer, marker, absentMarker);
      expect(text).toContain(snapshotId);
      expect(text).toContain('Синтетическая смета №1');
      expect(text).toContain(marker);
      expect(text).not.toContain(absentMarker);
      if (payload.sourceType === 'scenario') expect(text).toContain('ПРОЕКТ');
      const history = (await request(running.app).get(workspacePath)).body.exports as ExportArtifactRecord[];
      expect(history[0]).toMatchObject({ id: res.headers['x-export-artifact-id'], snapshotId, mode: 'normalized_estimate' });
      return text;
    };
    const scenarioBefore = await exportAndCheck(scenarioPayload, originalScenarioId, 'SYNTHETIC-OLD-111', 'SYNTHETIC-NEW-777', 'post');
    const baselineBefore = await exportAndCheck(baselinePayload, baseSnapshotId, 'SYNTHETIC-OLD-111', 'SYNTHETIC-NEW-777', 'get');

    // Frozen scenario is separate, and its first approval occurs only after its
    // linked draft estimate has been edited. This must preserve the viewed rows.
    const clone = await request(running.app).post(`${API}/projects/${projectId}/scenarios`)
      .send({ cloneFromScenarioId: scenarioId, name: 'Замороженная проверочная редакция' });
    expect(clone.status).toBe(201);
    const frozenId = clone.body.id as string;
    const freeze = await request(running.app).post(`${API}/scenarios/${frozenId}/freeze`);
    expect(freeze.status).toBe(200);
    const frozenSnapshot = freeze.body.latestSnapshot;
    expect(frozenSnapshot.normalizedEstimate.lines[0].description).toBe('SYNTHETIC-OLD-111');

    const editedLines = initialLines.map((line, i) => i === 0 ? { ...line, description: 'SYNTHETIC-NEW-777' } : line);
    expect((await request(running.app).put(linePath).send({ lines: editedLines })).status).toBe(200);
    const frozenApproval = await request(running.app).post(baselinePath).send({
      scenarioId: frozenId, snapshotId: frozenSnapshot.id, title: 'Утверждение после правки сметы', confirmPreliminary: true,
    });
    expect(frozenApproval.status).toBe(201);
    expect(frozenApproval.body.snapshot).toEqual(frozenSnapshot);
    await exportAndCheck({ ...baselinePayload, baselineId: frozenApproval.body.id }, frozenSnapshot.id,
      'SYNTHETIC-OLD-111', 'SYNTHETIC-NEW-777', 'get');
    expect(await exportAndCheck(scenarioPayload, originalScenarioId, 'SYNTHETIC-OLD-111', 'SYNTHETIC-NEW-777', 'get')).toBe(scenarioBefore);
    expect(await exportAndCheck(baselinePayload, baseSnapshotId, 'SYNTHETIC-OLD-111', 'SYNTHETIC-NEW-777', 'post')).toBe(baselineBefore);

    // Recalculate with the same estimateVersionId: only the new snapshot sees edited rows.
    const recalc = await request(running.app).put(scenarioPath).send({ targetMarginPct: '27' });
    expect(recalc.status).toBe(200);
    const latestId = recalc.body.latestSnapshot.id as string;
    expect(latestId).not.toBe(originalScenarioId);
    const historyBeforeConflict = (await request(running.app).get(workspacePath)).body.exports;
    const stale = await request(running.app).post(exportPath).send(scenarioPayload);
    expect(stale.status).toBe(409);
    expect(stale.body).toMatchObject({ code: 'SNAPSHOT_CONFLICT', requestedSnapshotId: originalScenarioId, currentSnapshotId: latestId });
    expect(stale.headers['x-export-artifact-id']).toBeUndefined();
    expect((await request(running.app).get(workspacePath)).body.exports).toEqual(historyBeforeConflict);

    running.closeStorage();
    running = createApiAppWithLifecycle({ dataDir: dir });
    await exportAndCheck({ ...scenarioPayload, snapshotId: latestId }, latestId, 'SYNTHETIC-NEW-777', 'SYNTHETIC-OLD-111', 'post');
    expect(await exportAndCheck(baselinePayload, baseSnapshotId, 'SYNTHETIC-OLD-111', 'SYNTHETIC-NEW-777', 'get')).toBe(baselineBefore);
  } finally {
    running.closeStorage();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

it('U04: legacy snapshots without captured lines never substitute the current estimate, ordinary baseline exports still work', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-legacy-normalized-'));
  const adapter = new MemoryMvpStorage();
  const seed = new MvpDataStore(dir, { adapter });
  const data = seed.getState();
  const baseline = data.baselines[0];
  const scenario = data.scenarios.find((s) => s.id === baseline.scenarioId)!;
  expect(scenario.latestSnapshot?.normalizedEstimate).toBeTruthy();
  delete scenario.latestSnapshot!.normalizedEstimate;
  delete baseline.snapshot.normalizedEstimate;
  seed.persist();
  seed.close();
  const { app, closeStorage } = createApiAppWithLifecycle({ dataDir: dir, storageAdapter: adapter });
  try {
    const exportPath = `${API}/projects/${scenario.projectId}/export`;
    const workspacePath = `${API}/projects/${scenario.projectId}/workspace`;
    const historyBefore = (await request(app).get(workspacePath)).body.exports;
    const payload = { mode: 'normalized_estimate', format: 'xlsx' };
    const legacyScenario = await request(app).post(exportPath).send({ ...payload, sourceType: 'scenario', scenarioId: scenario.id, snapshotId: scenario.latestSnapshot!.id });
    const legacyBaseline = await request(app).get(exportPath).query({ ...payload, sourceType: 'baseline', baselineId: baseline.id });
    for (const response of [legacyScenario, legacyBaseline]) {
      expect(response.status).toBe(409);
      expect(response.body.code).toBe('NORMALIZED_ESTIMATE_SNAPSHOT_UNAVAILABLE');
      expect(response.headers['x-export-artifact-id']).toBeUndefined();
    }
    const legacyApproval = await request(app).post(`${API}/projects/${scenario.projectId}/baselines`).send({
      scenarioId: scenario.id, snapshotId: scenario.latestSnapshot!.id, confirmPreliminary: true,
    });
    expect(legacyApproval.status).toBe(409);
    expect(legacyApproval.body.code).toBe('NORMALIZED_ESTIMATE_SNAPSHOT_UNAVAILABLE');
    expect((await request(app).get(workspacePath)).body.baselines).toHaveLength(1);
    expect((await request(app).get(workspacePath)).body.exports).toEqual(historyBefore);
    const gantt = await request(app).post(exportPath).send({ ...payload, mode: 'contract', sourceType: 'baseline', baselineId: baseline.id });
    expect(gantt.status).toBe(200);
    expect(gantt.headers['x-export-snapshot-id']).toBe(baseline.snapshot.id);
  } finally {
    closeStorage();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

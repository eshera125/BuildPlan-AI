import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { expect, it } from 'vitest';
import { createApiAppWithLifecycle } from '../src/server/app.js';
import { MvpDataStore } from '../src/server/services/mvpStore.js';
import type { ScenarioRecord } from '../src/shared/mvpContracts.js';

it('U02: another edit invalidates both a pinned search and the candidate write without changing the new revision', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'buildplan-explorer-snapshot-'));
  const { app, closeStorage } = createApiAppWithLifecycle({ dataDir: dir });
  try {
    const api = request(app);
    const boot = await api.get('/api/v1/mvp/bootstrap').expect(200);
    const workspace = '/api/v1/mvp/projects/' + boot.body.activeProjectId + '/workspace';
    const before = (await api.get(workspace).expect(200)).body.scenarios as ScenarioRecord[];
    const a = before.find(s => !s.isFrozen && s.latestSnapshot)!;
    const scenario = '/api/v1/mvp/scenarios/' + a.id;
    const search = { snapshotId: a.latestSnapshot!.id, mode: 'fixed_resources', poolBounds: [], maxVariants: 1 };
    const explored = await api.post(scenario + '/explore').send(search).expect(200);
    expect(explored.body.snapshotId).toBe(search.snapshotId);
    const b = (await api.put(scenario).send({ fixedOverhead: '950000' }).expect(200)).body as ScenarioRecord;
    expect(b.latestSnapshot!.id).not.toBe(search.snapshotId);
    for (const conflict of [
      await api.post(scenario + '/explore').send(search).expect(409),
      await api.put(scenario).send({ snapshotId: search.snapshotId, workWeekDays: 7 }).expect(409),
    ]) {
      expect(conflict.body).toMatchObject({
        code: 'SNAPSHOT_CONFLICT', requestedSnapshotId: search.snapshotId, currentSnapshotId: b.latestSnapshot!.id,
      });
    }
    const persisted = (await api.get(workspace).expect(200)).body.scenarios as ScenarioRecord[];
    expect(persisted.find(s => s.id === a.id)).toEqual(b);
  } finally {
    closeStorage();
    rmSync(dir, { recursive: true, force: true });
  }
});

it('U02: legacy linked snapshots cannot certify the current estimate; explicit recalculation unlocks pinned search without rewriting history', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'buildplan-legacy-estimate-revision-'));
  let handle: ReturnType<typeof createApiAppWithLifecycle> | undefined;
  try {
    const seed = new MvpDataStore(dir);
    let historical: ScenarioRecord;
    try {
      const sc = seed.getState().scenarios.find(s => !s.isFrozen && s.latestSnapshot?.normalizedEstimate)!;
      delete sc.latestSnapshot!.normalizedEstimate!.linesRevision; // historical serialized shape
      seed.persist();
      historical = structuredClone(sc);
    } finally { seed.close(); }
    handle = createApiAppWithLifecycle({ dataDir: dir });
    const api = request(handle.app);
    const url = '/api/v1/mvp/scenarios/' + historical.id;
    const workspace = '/api/v1/mvp/projects/' + historical.projectId + '/workspace';
    const snapshotId = historical.latestSnapshot!.id;
    const query = { mode: 'fixed_resources', poolBounds: [], maxVariants: 1 };
    for (const response of [await api.post(url + '/explore').send({ ...query, snapshotId }).expect(409),
      await api.put(url).send({ snapshotId, workWeekDays: 7 }).expect(409)]) {
      expect(response.body.code).toBe('ESTIMATE_REVISION_CONFLICT');
    }
    const unpinned = await api.post(url + '/explore').send(query).expect(200);
    expect(unpinned.body.snapshotId).toBeNull(); // not a second result attributed to the old snapshot
    const read = (await api.get(workspace).expect(200)).body.scenarios as ScenarioRecord[];
    expect(read.find(s => s.id === historical.id)).toEqual(historical);
    const refreshed = (await api.put(url).send({}).expect(200)).body as ScenarioRecord;
    expect(refreshed.latestSnapshot!.id).not.toBe(snapshotId);
    expect(refreshed.resourcePools).toEqual(historical.resourcePools);
    const result = await api.post(url + '/explore').send({ ...query, snapshotId: refreshed.latestSnapshot!.id }).expect(200);
    expect(result.body.snapshotId).toBe(refreshed.latestSnapshot!.id);
  } finally {
    handle?.closeStorage();
    rmSync(dir, { recursive: true, force: true });
  }
});

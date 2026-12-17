import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { createApiAppWithLifecycle } from '../src/server/app.js';
import { SYNTHETIC_DEMO_PRESETS } from '../src/server/services/demoService.js';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'buildplan-p0-test-'));
const { app, closeStorage } = createApiAppWithLifecycle({ dataDir: tempDir });

afterAll(() => {
  closeStorage();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

describe('BuildPlan AI P0 REST API (/api/v1)', () => {
  it('GET /api/v1/health returns ok status without exposing secrets', async () => {
    const res = await request(app).get('/api/v1/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
    expect(res.body.app).toBe('BuildPlan AI');
    expect(res.body.phase).toBe('MVP Hardened (P0–P7.2)');
    expect(res.body.engineVersion).toBeTruthy();
    expect(JSON.stringify(res.body)).not.toContain('OPENROUTER_API_KEY');
  });

  it('GET /api/v1/demo/p0 returns synthetic presets and initial calculation snapshot', async () => {
    const res = await request(app).get('/api/v1/demo/p0');
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.presets)).toBe(true);
    expect(res.body.presets.length).toBeGreaterThanOrEqual(3);
    expect(res.body.defaultPresetId).toBe('plastering-c01');
    expect(res.body.initialSnapshot.schedule.workShifts).toBe(13);
    expect(res.body.initialSnapshot.schedule.workFinishDate).toBe('2027-02-17');
  });

  it('POST /api/v1/demo/p0/calculate computes deterministically and echoes requestSeq', async () => {
    const presetInput = {
      ...SYNTHETIC_DEMO_PRESETS[0].input,
      assignedCrews: 2,
      requestSeq: 42,
    };
    const res = await request(app).post('/api/v1/demo/p0/calculate').send(presetInput);
    expect(res.status).toBe(200);
    expect(res.body.requestSeq).toBe(42);
    expect(res.body.status).toBe('complete');
    expect(res.body.schedule.workShifts).toBe(7);
    expect(res.body.schedule.workFinishDate).toBe('2027-02-09');
    expect(res.body.schedule.peakHeadcount).toBe(8);
  });

  it('POST /api/v1/demo/p0/calculate rejects malformed schema with 422', async () => {
    const res = await request(app)
      .post('/api/v1/demo/p0/calculate')
      .send({ volume: '1000', crewSize: 0 });
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('VALIDATION_ERROR');
    expect(Array.isArray(res.body.fields)).toBe(true);
  });

  it('POST/GET/DELETE /api/v1/demo/p0/scenarios saves immutable snapshots in isolated test storage', async () => {
    const createRes = await request(app)
      .post('/api/v1/demo/p0/scenarios')
      .send({
        name: '2 бригады — в срок',
        input: {
          ...SYNTHETIC_DEMO_PRESETS[0].input,
          assignedCrews: 2,
        },
      });
    expect(createRes.status).toBe(201);
    const createdId = createRes.body.id as string;
    expect(createdId).toMatch(/^scn_/);
    expect(createRes.body.snapshot.schedule.workFinishDate).toBe('2027-02-09');

    const listRes = await request(app).get('/api/v1/demo/p0/scenarios');
    expect(listRes.status).toBe(200);
    expect(listRes.body.scenarios.some((s: { id: string }) => s.id === createdId)).toBe(true);

    const delRes = await request(app).delete(`/api/v1/demo/p0/scenarios/${createdId}`);
    expect(delRes.status).toBe(204);
  });
});

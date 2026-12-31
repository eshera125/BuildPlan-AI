import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { expect, it } from 'vitest';
import { createApiAppWithLifecycle } from '../src/server/app.js';

const api = '/api/v1/mvp';
it('U02: only explicit navigation sets the resumed project, not reads, failed choices or archival', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'buildplan-selection-'));
  let running = createApiAppWithLifecycle({ dataDir: dir });
  const boot = async () => (await request(running.app).get(api + '/bootstrap').expect(200)).body.activeProjectId as string;
  const pick = (id: string) => request(running.app).put(api + '/settings/active-project').send({ projectId: id });
  try {
    const first = await boot();
    const created = await request(running.app).post(api + '/projects')
      .send({ name: 'Синтетический объект для проверки открытия', plannedStartDate: '2027-01-02' }).expect(201);
    const second = created.body.project.id as string;
    expect(await boot()).toBe(second); // Old databases without a preference retain their fallback.
    await pick(first).expect(204);
    await request(running.app).get(api + '/projects/' + second + '/workspace').expect(200);
    await pick('does-not-exist').expect(404);
    await pick(' ').expect(422);
    running.closeStorage();
    running = createApiAppWithLifecycle({ dataDir: dir });
    expect(await boot()).toBe(first);
    await request(running.app).patch(api + '/projects/' + first).send({ archived: true }).expect(200);
    expect(await boot()).toBe(second);
    await pick(second).expect(204);
    await pick(first).expect(204); // Viewing an archived project doesn't replace the active choice.
    expect(await boot()).toBe(second);
  } finally {
    running.closeStorage();
    rmSync(dir, { recursive: true, force: true });
  }
});

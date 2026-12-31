// U05. Uses production import/recalculation endpoints on loopback + disposable SQLite, never user data.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ExcelJS from 'exceljs';
import request from 'supertest';
import { createApiAppWithLifecycle } from '../src/server/app.js';
import { calculateMvpScenario } from '../src/server/calculation/mvpEngine.js';
import type { EstimateVersion, MvpCalculationSnapshot, ScenarioRecord } from '../src/shared/mvpContracts.js';

const rowCount = 2000, opCount = 200, warmups = 3, repetitions = 30, targetP95Ms = 2000;
const root = fileURLToPath(new URL('../', import.meta.url));
const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true }).trim();
const gitSha = git('rev-parse', 'HEAD'), dirty = Boolean(git('status', '--porcelain'));
const book = new ExcelJS.Workbook();
const sheet = book.addWorksheet('U05');
sheet.addRow(['Код', 'Наименование', 'Ед.', 'Объём', 'Цена работ', 'Стоимость работ', 'Раздел', 'Фронт']);
for (let i = 0; i < rowCount; i++) {
  const group = Math.floor(i / 10);
  sheet.addRow(['U05-' + (i + 1), 'Прокладка кабельных линий ВВГнг', 'м', 80, 250, 20000,
    'ЭОМ-' + (1 + Math.floor(group / 10)), 'Фронт-' + (1 + group % 10)]);
}
const buffer = Buffer.from(await book.xlsx.writeBuffer()); // fixture generation outside all timings

function verify(snap: MvpCalculationSnapshot) {
  assert.equal(snap.status, 'complete');
  assert.equal(snap.schedule.scheduledOperations.length, opCount);
  assert.equal(snap.allocationAudit.checkedLines, rowCount);
  assert.equal(snap.allocationAudit.unbalancedCount, 0);
  assert.equal(snap.economics.profit, '21600000.00');
}
const ms = (value: number) => Number(value.toFixed(3));
function metrics(samples: number[]) {
  const sorted = [...samples].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  const p95 = sorted[Math.ceil(0.95 * sorted.length) - 1];
  return { sampleMs: samples.map(ms), medianMs: ms(median), p95Ms: ms(p95), meetsTarget: p95 <= targetP95Ms };
}
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-u05-'));
try {
  const live = createApiAppWithLifecycle({ dataDir: dir, backupsDir: path.join(dir, 'backups'), runtimeEnvironment: 'local' });
  const server = http.createServer(live.app);
  try {
    await new Promise<void>((ok, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', ok); });
    const api = request(server), prefix = '/api/v1/mvp';
    const project = (await api.post(prefix + '/projects').send({ name: 'U05 synthetic', code: 'U05',
      plannedStartDate: '2027-02-01', contractualFinishDate: '2027-12-31', workWeekDays: 5,
      taxBasis: 'without_vat', defaultSupplyMode: 'works_only' }).expect(201)).body;
    const projectUrl = prefix + '/projects/' + project.project.id, scenarioUrl = prefix + '/scenarios/' + project.scenario.id;
    const t0 = performance.now();
    const uploaded = (await api.post(projectUrl + '/import/upload').attach('file', buffer, 'u05.xlsx').expect(201)).body;
    const t1 = performance.now();
    const draft = (await api.post(projectUrl + '/import/confirm').send({ sourceFileId: uploaded.sourceFile.id,
      label: 'U05 synthetic', profile: { ...uploaded.sheets[0].suggestedProfile, name: 'U05' },
      taxBasis: 'without_vat', defaultSupplyMode: 'works_only' }).expect(201)).body as EstimateVersion;
    const t2 = performance.now();
    assert.equal(draft.lines.length, rowCount);
    assert.equal(draft.reconciliation.computedContractTotal, '40000000.00');
    // Simulated explicit acceptance of the synthetic estimate; outside the import and calculation samples.
    const estimateVersion = (await api.post(prefix + '/estimate-versions/' + draft.id + '/confirm').expect(200)).body as EstimateVersion;
    const generated = (await api.post(scenarioUrl + '/generate-from-estimate')
      .send({ estimateVersionId: draft.id }).expect(200)).body as ScenarioRecord;
    assert.equal(generated.operations.length, opCount);
    assert(generated.operations.every(o => o.allocations.length === 10 && o.volume === '800'));
    const usedFronts = new Set(generated.operations.map(o => o.frontId));
    const fronts = generated.fronts.filter(f => usedFronts.has(f.id));
    const resourcePools = generated.resourcePools.filter(p => p.id === 'pool_eom').map(p => ({ ...p, availableCrews: 6 }));
    const scenario = (await api.put(scenarioUrl).send({ fronts, resourcePools, reservePct: '0' }).expect(200)).body as ScenarioRecord;
    verify(scenario.latestSnapshot!);
    const apiTimes: number[] = [], engineTimes: number[] = [], seenIds = new Set<string>();
    for (let seq = 1; seq <= warmups + repetitions; seq++) {
      const t = performance.now();
      const saved = (await api.put(scenarioUrl).send({ editorSessionId: 'u05-run', requestSeq: seq, resourcePools })
        .expect(200)).body as ScenarioRecord;
      apiTimes.push(performance.now() - t); // core + real SQLite persistence + serialized JSON round trip
      const snap = saved.latestSnapshot!;
      verify(snap); assert.equal(snap.requestSeq, seq); assert(!seenIds.has(snap.id)); seenIds.add(snap.id);
      const e = performance.now();
      const engineSnap = calculateMvpScenario(scenario, { estimateVersion, requestSeq: seq });
      engineTimes.push(performance.now() - e); // independent measurement: same operations and linked 2k source lines
      verify(engineSnap);
    }
    const e2e = metrics(apiTimes.slice(warmups)), engine = metrics(engineTimes.slice(warmups));
    const isTarget = process.platform === 'win32' && process.arch === 'x64' &&
      Number(os.release().split('.')[2]) >= 22000 && process.version === 'v22.14.0';
    console.log(JSON.stringify({ dateUtc: new Date().toISOString(), gitSha, dirty,
      host: { os: os.version(), release: os.release(), arch: process.arch, cpu: os.cpus()[0].model,
        logicalCpus: os.cpus().length, ramBytes: os.totalmem(), node: process.version, isTarget },
      xlsxDataRows: draft.lines.length, xlsxBytes: buffer.length, operations: generated.operations.length,
      fronts: fronts.length, allocationLinks: rowCount, importMs: ms(t2 - t0), uploadMs: ms(t1 - t0), parseAndSaveMs: ms(t2 - t1),
      warmups, repetitions, p95Method: 'nearest-rank', targetP95Ms,
      recalcApi: { warmupMs: apiTimes.slice(0, warmups).map(ms), ...e2e },
      engine: { warmupMs: engineTimes.slice(0, warmups).map(ms), ...engine },
    }, null, 2));
    if (!e2e.meetsTarget || !engine.meetsTarget) process.exitCode = 1;
  } finally {
    try { if (server.listening) await new Promise<void>((ok, fail) => server.close(err => err ? fail(err) : ok())); }
    finally { live.closeStorage(); }
  }
} finally { fs.rmSync(dir, { recursive: true, force: true }); }

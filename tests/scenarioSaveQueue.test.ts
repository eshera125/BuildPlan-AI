import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScenarioRecord } from '../src/shared/mvpContracts';
import { calculateMvpScenario } from '../src/server/calculation/mvpEngine';
import { ScenarioSaveQueue, type ScenarioSaveState } from '../src/utils/scenarioSaveQueue';

const original: ScenarioRecord = {
  id: 'scenario_A', projectId: 'project_A', estimateVersionId: null, parentScenarioId: null,
  name: 'Тестовый сценарий', mode: 'fixed_resources', isFrozen: false,
  plannedStartDate: '2027-02-01', contractualFinishDate: null, workWeekDays: 5, holidays: [],
  taxBasis: 'without_vat', fixedOverhead: '0', monthlyOverhead: '0', otherDirectCost: '0',
  reservePct: '0', targetMarginPct: '12', fronts: [], milestones: [], resourcePools: [],
  operations: [], dependencies: [], latestSnapshot: null, createdAt: '', updatedAt: '',
};
original.latestSnapshot = calculateMvpScenario(original);

function harness() {
  type Patch = Partial<ScenarioRecord> & { requestSeq: number; editorSessionId: string };
  const requests: { patch: Patch; signal: AbortSignal; ok: () => void; fail: () => void }[] = [];
  const states: ScenarioSaveState[] = [];
  const accepted: ScenarioRecord[] = [];
  const writer = new ScenarioSaveQueue((id, patch, signal) => new Promise((resolve, reject) => {
    // Deliberately ignores abort, like a response already handed to the event loop.
    const result = { ...original, ...patch, id };
    result.latestSnapshot = calculateMvpScenario(result, { requestSeq: patch.requestSeq });
    requests.push({ patch, signal, ok: () => resolve(result), fail: () => reject(new Error('Ошибка записи')) });
  }), state => states.push(state), saved => accepted.push(saved));
  return { writer, requests, states, accepted, latest: () => states.at(-1) };
}

describe('UI scenario editing / U02', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('marks the first input pending synchronously, hides the previous snapshot, and sends cumulative edits', async () => {
    const h = harness();
    h.writer.edit(original, { fixedOverhead: '13' });
    expect(h.latest()).toMatchObject({ kind: 'pending', draft: { fixedOverhead: '13', latestSnapshot: null } });
    await vi.advanceTimersByTimeAsync(139);
    expect(h.requests).toHaveLength(0);
    h.writer.edit(original, { reservePct: '3' });
    await vi.advanceTimersByTimeAsync(140);
    expect(h.requests).toHaveLength(1);
    expect(h.requests[0].patch).toEqual({ fixedOverhead: '13', reservePct: '3', editorSessionId: expect.any(String), requestSeq: 2 });
    h.requests[0].ok();
    await Promise.resolve();
    expect(h.latest()).toEqual({ kind: 'ready' });
    expect(h.accepted[0]).toMatchObject({ reservePct: '3', fixedOverhead: '13', latestSnapshot: { requestSeq: 2 } });
  });

  it.each(['before B is sent', 'after B is saved'])('ignores a late A reply %s without changing B or its status', async (when) => {
    const h = harness();
    h.writer.edit(original, { targetMarginPct: '15' });
    await vi.advanceTimersByTimeAsync(140);
    h.writer.edit(original, { targetMarginPct: '25' });
    expect(h.requests[0].signal.aborted).toBe(true);
    if (when === 'before B is sent') {
      h.requests[0].ok();
      await Promise.resolve();
      expect(h.latest()).toMatchObject({ kind: 'pending', draft: { targetMarginPct: '25' } });
      expect(h.accepted).toHaveLength(0);
    }
    await vi.advanceTimersByTimeAsync(140);
    h.requests[1].ok();
    await Promise.resolve();
    if (when === 'after B is saved') {
      h.requests[0].fail();
      await Promise.resolve();
    }
    expect(h.accepted.map(s => s.targetMarginPct)).toEqual(['25']);
    expect(h.latest()).toEqual({ kind: 'ready' });
  });

  it('retains the unsaved draft on failure, retries it, and clears the error only on acknowledgement', async () => {
    const h = harness();
    h.writer.edit(original, { fixedOverhead: '19' });
    await vi.advanceTimersByTimeAsync(140);
    h.requests[0].fail();
    await Promise.resolve();
    expect(h.latest()).toMatchObject({ kind: 'error', message: 'Ошибка записи', draft: { fixedOverhead: '19', latestSnapshot: null } });
    expect(h.accepted).toHaveLength(0);
    h.writer.retry();
    expect(h.latest()?.kind).toBe('pending');
    await vi.advanceTimersByTimeAsync(140);
    expect(h.requests[1].patch.fixedOverhead).toBe('19');
    h.requests[1].ok();
    await Promise.resolve();
    expect(h.latest()?.kind).toBe('ready');
    expect(h.accepted).toHaveLength(1);
  });

  it('switching context cancels both an unsent timer and an in-flight reply, without carrying edits into B', async () => {
    const h = harness();
    h.writer.edit(original, { reservePct: '9' });
    h.writer.cancel();
    await vi.advanceTimersByTimeAsync(200);
    expect(h.requests).toHaveLength(0);
    h.writer.edit(original, { reservePct: '7' });
    await vi.advanceTimersByTimeAsync(140);
    h.writer.cancel();
    expect(h.requests[0].signal.aborted).toBe(true);
    const other = { ...original, id: 'scenario_B', projectId: 'project_B' };
    h.writer.edit(other, { workWeekDays: 6 });
    h.requests[0].ok();
    await Promise.resolve();
    expect(h.latest()).toMatchObject({ kind: 'pending', draft: { id: 'scenario_B', projectId: 'project_B', reservePct: '0' } });
    expect(h.accepted).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(140);
    expect(h.requests[1].patch).not.toHaveProperty('reservePct');
  });
});

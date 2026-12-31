import type { ScenarioRecord } from '../shared/mvpContracts';

export type ScenarioSaveState =
  | { kind: 'ready' }
  | { kind: 'pending'; draft: ScenarioRecord }
  | { kind: 'error'; draft: ScenarioRecord; message: string };

type Save = (id: string, patch: Partial<ScenarioRecord> & {
  editorSessionId: string; requestSeq: number;
}, signal: AbortSignal) => Promise<ScenarioRecord>;

/** One editor instance. Only acknowledged server data belongs in the workspace.
 * The draft and cumulative patch live here, including during the debounce. */
export class ScenarioSaveQueue {
  private seq = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private controller: AbortController | null = null;
  private patch: Partial<ScenarioRecord> = {};
  private state: ScenarioSaveState = { kind: 'ready' };
  private readonly editorSessionId = crypto.randomUUID();

  constructor(
    private readonly send: Save,
    private readonly publish: (state: ScenarioSaveState) => void,
    private readonly accept: (scenario: ScenarioRecord) => void,
    private readonly delay = 140,
  ) {}

  private invalidate() {
    ++this.seq; // Invalidate before abort, even if the transport ignores cancellation.
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.controller?.abort();
    this.controller = null;
  }

  private setState(state: ScenarioSaveState) {
    this.state = state;
    this.publish(state);
  }

  isReady() {
    return this.state.kind === 'ready';
  }

  cancel() {
    this.invalidate();
    this.patch = {};
    this.setState({ kind: 'ready' });
  }

  edit(scenario: ScenarioRecord, changes: Partial<ScenarioRecord>) {
    this.invalidate();
    const previous = this.state.kind !== 'ready' && this.state.draft.id === scenario.id
      && this.state.draft.projectId === scenario.projectId ? this.state.draft : null;
    this.patch = { ...(previous ? this.patch : {}), ...changes };
    const draft = { ...(previous ?? scenario), ...changes, latestSnapshot: null };
    const seq = this.seq;
    this.setState({ kind: 'pending', draft });
    const payload = { ...this.patch, requestSeq: seq, editorSessionId: this.editorSessionId };
    this.timer = setTimeout(async () => {
      this.timer = null;
      const controller = new AbortController();
      this.controller = controller;
      try {
        const saved = await this.send(draft.id, payload, controller.signal);
        if (seq !== this.seq) return;
        if (saved.id !== draft.id || saved.projectId !== draft.projectId ||
            saved.latestSnapshot?.requestSeq !== seq || saved.latestSnapshot.scenarioId !== draft.id) {
          throw new Error('Сервер не подтвердил снимок этого изменения.');
        }
        this.patch = {};
        this.accept(saved);
        this.setState({ kind: 'ready' });
      } catch (error) {
        if (seq !== this.seq) return;
        this.setState({ kind: 'error', draft, message: error instanceof Error ? error.message : 'Ошибка записи на сервер.' });
      } finally {
        if (seq === this.seq) this.controller = null;
      }
    }, this.delay);
  }

  retry() {
    if (this.state.kind === 'error') this.edit(this.state.draft, {});
  }
}

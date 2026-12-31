import { useLayoutEffect, useRef, useState } from 'react';
import { CheckCircle2, Compass, Copy, Lock, ShieldCheck, Trash2 } from 'lucide-react';
import type { PaymentMode, StaffingType, TaxBasis, WorkWeekMode } from '../../shared/contracts';
import type {
  BaselineRecord,
  ScenarioExploreRequest,
  ScenarioMode,
  ScenarioRecord,
  ScenarioVariantCandidate,
} from '../../shared/mvpContracts';
import { exploreScenario, MvpApiError } from '../../api/mvpClient';
import { formatPct, formatRuDate, formatRub, formatTaxLabel } from '../../utils/formatters';
import type { ScenarioSaveState } from '../../utils/scenarioSaveQueue';

export type ExplorerCheck = 'scenario' | 'estimate' | 'unavailable';

interface EconomicsScenariosTabProps {
  scenarios: ScenarioRecord[];
  activeScenario: ScenarioRecord;
  activeBaseline: BaselineRecord | null;
  editState: ScenarioSaveState['kind'];
  estimateIsCurrent: boolean;
  revisionCheck: ExplorerCheck | null;
  onVerifyRevision: () => void;
  onRecalculateEstimate: () => Promise<void>;
  onSelectScenario: (scenarioId: string) => void;
  onUpdateScenario: (patch: Partial<ScenarioRecord>) => void;
  onApplyVariant: (snapshotId: string, patch: Partial<ScenarioRecord>) => Promise<void>;
  onCloneScenario: (name: string) => Promise<void>;
  onFreezeScenario: (scenarioId: string) => Promise<void>;
  onDeleteScenario: (scenarioId: string) => Promise<void>;
  onApproveBaseline: (title: string, confirmPreliminary: boolean) => Promise<void>;
}

interface ExplorerRun {
  key: string;
  result?: Awaited<ReturnType<typeof exploreScenario>>;
  error?: string;
}

export function EconomicsScenariosTab({
  scenarios,
  activeScenario,
  activeBaseline,
  editState,
  estimateIsCurrent,
  revisionCheck,
  onVerifyRevision,
  onRecalculateEstimate,
  onSelectScenario,
  onUpdateScenario: editScenario,
  onApplyVariant,
  onCloneScenario,
  onFreezeScenario,
  onDeleteScenario,
  onApproveBaseline,
}: EconomicsScenariosTabProps) {
  const [cloneName, setCloneName] = useState('');
  const [baselineTitle, setBaselineTitle] = useState('Утверждённый базовый план');
  const [confirmedPreliminarySnapshotId, setConfirmedPreliminarySnapshotId] = useState<string | null>(null);
  const [exploreMode, setExploreMode] = useState<ScenarioMode>('fixed_deadline');
  const [exploreTargetDate, setExploreTargetDate] = useState(
    activeScenario.contractualFinishDate ?? '2027-03-19',
  );
  const [exploreTargetMargin, setExploreTargetMargin] = useState(activeScenario.targetMarginPct);
  const [exploreWorkWeeks, setExploreWorkWeeks] = useState(false);
  const [exploration, setExploration] = useState<ExplorerRun | null>(null);
  const [rejectedEstimateSnapshot, setRejectedEstimateSnapshot] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const snap = activeScenario.latestSnapshot;
  const displayedSnapshotId = useRef(snap?.id);
  useLayoutEffect(() => { displayedSnapshotId.current = snap?.id; }, [snap?.id]);
  const confirmPreliminary = !!snap && confirmedPreliminarySnapshotId === snap.id;
  const unsettled = editState !== 'ready';
  const isFrozen = activeScenario.isFrozen;
  const exploreParams: ScenarioExploreRequest = {
    mode: exploreMode, targetFinishDate: exploreTargetDate || null, targetMarginPct: exploreTargetMargin || null,
    poolBounds: activeScenario.resourcePools.map(p => ({
      poolId: p.id, minCrews: 1, maxCrews: Math.max(3, p.availableCrews + 2),
    })),
    allowedWorkWeeks: exploreWorkWeeks ? [5, 6, 7] : undefined, maxVariants: 64,
  };
  const estimateChanged = !!snap && (!estimateIsCurrent || rejectedEstimateSnapshot === snap.id);
  const queryKey = !unsettled && !estimateChanged && snap
    ? JSON.stringify([activeScenario.id, snap.id, exploreParams]) : null;
  // Hide old rows in this render. Forget the request token before paint so a
  // late completion cannot revive them, even if the user re-enters the old parameters.
  useLayoutEffect(() => { setExploration(null); }, [queryKey]);
  // Suspend even a delayed response while freshness is unknown. An unchanged
  // verified revision can show its original result again, a new one cannot.
  const currentRun = !revisionCheck && exploration?.key === queryKey ? exploration : null;
  const exploreResult = currentRun?.result;
  const exploring = !!currentRun && !exploreResult && !currentRun.error;
  const taxLabel = formatTaxLabel(activeScenario.taxBasis, activeScenario.vatRatePct);
  const onUpdateScenario = (patch: Partial<ScenarioRecord>) => {
    setNotice(null);
    setError(null);
    editScenario(patch);
  };

  const updatePoolCrews = (poolId: string, deltaOrValue: number, isAbsolute = false) => {
    if (isFrozen) return;
    const nextPools = activeScenario.resourcePools.map((p) => {
      if (p.id !== poolId) return p;
      const nextVal = isAbsolute ? deltaOrValue : p.availableCrews + deltaOrValue;
      return { ...p, availableCrews: Math.max(0, Math.min(20, nextVal)) };
    });
    const targetPool = nextPools.find((p) => p.id === poolId);
    const nextOps = activeScenario.operations.map((o) =>
      o.resourcePoolId === poolId && targetPool && targetPool.availableCrews >= 1
        ? { ...o, assignedCrews: targetPool.availableCrews }
        : o,
    );
    onUpdateScenario({ resourcePools: nextPools, operations: nextOps });
  };

  const updatePoolStaffingType = (poolId: string, staffingType: StaffingType) => {
    if (isFrozen) return;
    const paymentMode: PaymentMode = staffingType === 'piecework' ? 'piecework' : 'salary';
    const nextPools = activeScenario.resourcePools.map((p) =>
      p.id === poolId ? { ...p, staffingType, paymentMode } : p,
    );
    const nextOps = activeScenario.operations.map((o) =>
      o.resourcePoolId === poolId ? { ...o, paymentMode } : o,
    );
    onUpdateScenario({ resourcePools: nextPools, operations: nextOps });
  };

  const updatePoolRetention = (
    poolId: string,
    field: 'retentionStart' | 'retentionEnd',
    value: string,
  ) => {
    if (isFrozen) return;
    const nextPools = activeScenario.resourcePools.map((p) =>
      p.id === poolId ? { ...p, [field]: value || null } : p,
    );
    onUpdateScenario({ resourcePools: nextPools });
  };

  const handleRunExplorer = async () => {
    if (revisionCheck || !queryKey || !snap) return;
    const pending = { key: queryKey };
    setExploration(pending);
    setError(null);
    try {
      const result = await exploreScenario(activeScenario.id, { ...exploreParams, snapshotId: snap.id });
      if (result.snapshotId !== snap.id) throw new Error('Получены варианты для другой редакции сценария. Повторите подбор.');
      setExploration(run => run === pending ? { ...pending, result } : run);
    } catch (err) {
      if (err instanceof MvpApiError && err.code === 'ESTIMATE_REVISION_CONFLICT' && displayedSnapshotId.current === snap.id) {
        setRejectedEstimateSnapshot(snap.id);
      }
      const message = err instanceof Error ? err.message : 'Ошибка перебора вариантов.';
      setExploration(run => run === pending ? { ...pending, error: message } : run);
    }
  };

  const applyCandidate = async (cand: ScenarioVariantCandidate) => {
    if (!exploreResult || exploreResult.snapshotId !== snap?.id || !exploreResult.candidates.includes(cand)) return;
    if (isFrozen) {
      setError('Сценарий зафиксирован — клонируйте его, чтобы применить новый состав бригад.');
      return;
    }
    const nextPools = activeScenario.resourcePools.map((p) =>
      cand.poolCrews[p.id] !== undefined ? { ...p, availableCrews: cand.poolCrews[p.id] } : p,
    );
    const nextOps = activeScenario.operations.map((o) =>
      o.resourcePoolId && cand.poolCrews[o.resourcePoolId] !== undefined
        ? { ...o, assignedCrews: cand.poolCrews[o.resourcePoolId] }
        : o,
    );
    setExploration(null);
    setNotice(null);
    setError(null);
    try {
      await onApplyVariant(exploreResult.snapshotId, {
        resourcePools: nextPools, operations: nextOps,
        workWeekDays: cand.workWeekDays ?? activeScenario.workWeekDays,
      });
      setNotice(`Применён состав пулов из варианта «${cand.label}» (${cand.poolSummary}).`);
    } catch (err) {
      if (err instanceof MvpApiError && err.code === 'ESTIMATE_REVISION_CONFLICT') {
        if (displayedSnapshotId.current === exploreResult.snapshotId) setRejectedEstimateSnapshot(exploreResult.snapshotId);
        setError('Смета изменилась, вариант не применён. Пересчитайте по текущей смете и повторите подбор.');
        return;
      }
      setError(err instanceof MvpApiError && err.code === 'SNAPSHOT_CONFLICT'
        ? 'Сценарий изменился, вариант не применён. Данные обновлены. Повторите подбор вариантов.'
        : err instanceof Error ? err.message : 'Не удалось применить вариант.');
    }
  };

  const handleApprove = async () => {
    setError(null);
    setNotice(null);
    try {
      await onApproveBaseline(baselineTitle.trim() || 'Базовый план', confirmPreliminary);
      setNotice('Базовый план утверждён и сохранён как неизменяемый снимок.');
    } catch (err) {
      setConfirmedPreliminarySnapshotId(null);
      setError(err instanceof MvpApiError && err.code === 'SNAPSHOT_CONFLICT'
        ? 'Снимок сценария изменился. Предпросмотр обновлён. Проверьте новую редакцию перед утверждением.'
        : err instanceof Error ? err.message : 'Не удалось утвердить базовый план.');
    }
  };

  const handleFreeze = async () => {
    setError(null);
    setNotice(null);
    try {
      await onFreezeScenario(activeScenario.id);
      setNotice('Сценарий зафиксирован (только чтение). Дальнейшие расчёты выполняются через клонирование.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось зафиксировать сценарий.');
    }
  };

  const targetMarginNum = Math.max(0, Math.min(60, Number(activeScenario.targetMarginPct) || 0));
  const reserveNum = Math.max(0, Math.min(30, Number(activeScenario.reservePct) || 0));

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Экономика, рычаги и сравнение сценариев</h1>
          <p className="mt-1 text-sm text-slate-600">
            Мгновенный локальный пересчёт без ИИ при изменении бригад, типа занятости, графика, НДС и целевой маржи.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={cloneName}
            onChange={(e) => setCloneName(e.target.value)}
            placeholder="Название нового сценария…"
            className="w-52 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs"
          />
          <button
            type="button"
            disabled={unsettled}
            onClick={async () => {
              setError(null);
              setNotice(null);
              try {
                await onCloneScenario(cloneName.trim() || `${activeScenario.name} (копия)`);
                setCloneName('');
              } catch (err) {
                setError(err instanceof Error ? err.message : 'Не удалось создать копию.');
              }
            }}
            className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-800"
          >
            <Copy className="h-3.5 w-3.5" />
            Клонировать сценарий
          </button>
          {!isFrozen && (
            <button
              type="button"
              disabled={unsettled}
              onClick={() => void handleFreeze()}
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <Lock className="h-3.5 w-3.5" />
              Зафиксировать
            </button>
          )}
        </div>
      </div>

      {isFrozen && (
        <div className="flex items-center justify-between rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
          <span>
            <strong>Сценарий зафиксирован (неизменяем).</strong> Чтобы менять бригады и параметры, нажмите «Клонировать сценарий».
          </span>
        </div>
      )}

      {notice && !unsettled && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-900">
          {notice}
        </div>
      )}
      {(error || currentRun?.error) && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-900">
          {error || currentRun?.error}
        </div>
      )}

      {/* LEVERS + ECONOMICS TABLE */}
      <div className="grid grid-cols-1 gap-8 lg:grid-cols-12">
        {/* Left: Interactive Levers */}
        <div className="space-y-5 rounded-xl border border-slate-200 bg-white p-5 lg:col-span-5">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold text-slate-900">Рычаги управления сценарием</h2>
          </div>

          {/* Resource pools quick sliders + +/- controls + staffingType */}
          <div className="space-y-3">
            <div className="text-xs font-semibold text-slate-700">Доступные бригады и тип занятости</div>
            {activeScenario.resourcePools.map((pool) => {
              const effStaffing: StaffingType =
                pool.staffingType ?? (pool.paymentMode === 'salary' ? 'permanent_staff' : 'piecework');
              return (
                <div
                  key={pool.id}
                  className="space-y-2 rounded-lg border border-slate-200 px-3 py-2.5 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <div className="font-semibold text-slate-900">{pool.name}</div>
                      <div className="text-[11px] text-slate-500">
                        {pool.crewSize} чел./бриг. ·{' '}
                        {pool.paymentMode === 'salary'
                          ? `Оклад ${pool.monthlySalaryPerWorker ?? '—'} ₽/мес`
                          : 'Сдельная оплата'}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={isFrozen}
                        onClick={() => updatePoolCrews(pool.id, -1)}
                        className="h-7 w-7 rounded border border-slate-300 bg-white font-mono text-sm font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                      >
                        −
                      </button>
                      <input
                        type="number"
                        disabled={isFrozen}
                        min={0}
                        max={20}
                        value={pool.availableCrews}
                        onChange={(e) =>
                          updatePoolCrews(pool.id, Math.max(0, Number(e.target.value) || 0), true)
                        }
                        className="w-12 rounded border border-slate-300 py-1 text-center font-mono text-xs tabular-nums disabled:bg-slate-50"
                      />
                      <button
                        type="button"
                        disabled={isFrozen}
                        onClick={() => updatePoolCrews(pool.id, 1)}
                        className="h-7 w-7 rounded border border-slate-300 bg-white font-mono text-sm font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                      >
                        +
                      </button>
                    </div>
                  </div>
                  <div className="flex items-center gap-3">
                    <input
                      type="range"
                      disabled={isFrozen}
                      min={0}
                      max={10}
                      step={1}
                      value={Math.min(10, pool.availableCrews)}
                      onChange={(e) => updatePoolCrews(pool.id, Number(e.target.value), true)}
                      className="h-1.5 flex-1 cursor-pointer accent-blue-700"
                    />
                    <select
                      disabled={isFrozen}
                      value={effStaffing}
                      onChange={(e) => updatePoolStaffingType(pool.id, e.target.value as StaffingType)}
                      className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] text-slate-700"
                    >
                      <option value="piecework">Сдельная бригада</option>
                      <option value="permanent_staff">Постоянный штат</option>
                      <option value="temporary_staff">Временный найм</option>
                    </select>
                  </div>
                  {pool.paymentMode === 'salary' && (
                    <div className="grid grid-cols-2 gap-2 border-t border-slate-100 pt-2 text-[11px]">
                      <div>
                        <label className="block text-slate-500">Содержание с (опц.)</label>
                        <input
                          type="date"
                          disabled={isFrozen}
                          value={pool.retentionStart ?? ''}
                          onChange={(e) =>
                            updatePoolRetention(pool.id, 'retentionStart', e.target.value)
                          }
                          className="mt-0.5 w-full rounded border border-slate-200 px-1.5 py-0.5 font-mono text-[11px] disabled:bg-slate-50"
                        />
                      </div>
                      <div>
                        <label className="block text-slate-500">Содержание по (опц.)</label>
                        <input
                          type="date"
                          disabled={isFrozen}
                          value={pool.retentionEnd ?? ''}
                          onChange={(e) =>
                            updatePoolRetention(pool.id, 'retentionEnd', e.target.value)
                          }
                          className="mt-0.5 w-full rounded border border-slate-200 px-1.5 py-0.5 font-mono text-[11px] disabled:bg-slate-50"
                        />
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* Calendar & Dates */}
          <div className="grid grid-cols-2 gap-3 border-t border-slate-100 pt-4 text-xs">
            <div>
              <label className="block font-medium text-slate-700">Старт проекта</label>
              <input
                type="date"
                disabled={isFrozen}
                value={activeScenario.plannedStartDate}
                onChange={(e) => onUpdateScenario({ plannedStartDate: e.target.value })}
                className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono text-xs disabled:bg-slate-50"
              />
            </div>
            <div>
              <label className="block font-medium text-slate-700">Договорной срок</label>
              <input
                type="date"
                disabled={isFrozen}
                value={activeScenario.contractualFinishDate ?? ''}
                onChange={(e) =>
                  onUpdateScenario({ contractualFinishDate: e.target.value || null })
                }
                className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono text-xs disabled:bg-slate-50"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 text-xs">
            <div>
              <label className="block font-medium text-slate-700">Рабочая неделя</label>
              <select
                disabled={isFrozen}
                value={activeScenario.workWeekDays}
                onChange={(e) =>
                  onUpdateScenario({ workWeekDays: Number(e.target.value) as WorkWeekMode })
                }
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs disabled:bg-slate-50"
              >
                <option value={5}>5 дней (Пн–Пт)</option>
                <option value={6}>6 дней (Пн–Сб)</option>
                <option value={7}>7 дней (без вых.)</option>
              </select>
            </div>
            <div>
              <div className="flex items-center justify-between">
                <label className="font-medium text-slate-700">Целевая маржа, %</label>
                <span className="font-mono text-[11px] text-slate-500">{activeScenario.targetMarginPct}%</span>
              </div>
              <input
                type="range"
                disabled={isFrozen}
                min={0}
                max={50}
                step={1}
                value={targetMarginNum}
                onChange={(e) => onUpdateScenario({ targetMarginPct: e.target.value })}
                className="mt-1 h-1.5 w-full cursor-pointer accent-blue-700"
              />
              <input
                type="text"
                disabled={isFrozen}
                value={activeScenario.targetMarginPct}
                onChange={(e) => onUpdateScenario({ targetMarginPct: e.target.value })}
                className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1 font-mono text-xs disabled:bg-slate-50"
              />
            </div>
          </div>

          {/* Configurable VAT basis */}
          <div className="grid grid-cols-2 gap-3 border-t border-slate-100 pt-3 text-xs">
            <div>
              <label className="block font-medium text-slate-700">Налоговая база</label>
              <select
                disabled={isFrozen}
                value={activeScenario.taxBasis === 'without_vat' ? 'without_vat' : 'with_vat'}
                onChange={(e) => {
                  const nextBasis = e.target.value as TaxBasis;
                  onUpdateScenario({
                    taxBasis: nextBasis,
                    vatRatePct:
                      nextBasis === 'without_vat' ? undefined : activeScenario.vatRatePct || '20',
                  });
                }}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs disabled:bg-slate-50"
              >
                <option value="without_vat">Без НДС</option>
                <option value="with_vat">С НДС (настраиваемая ставка)</option>
              </select>
            </div>
            <div>
              <label className="block font-medium text-slate-700">Ставка НДС, %</label>
              <input
                type="text"
                disabled={isFrozen || activeScenario.taxBasis === 'without_vat'}
                value={activeScenario.taxBasis === 'without_vat' ? '—' : activeScenario.vatRatePct ?? '20'}
                onChange={(e) => onUpdateScenario({ vatRatePct: e.target.value })}
                placeholder="20 или 22"
                className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono text-xs disabled:bg-slate-50"
              />
            </div>
          </div>

          {/* Overheads & Reserve */}
          <div className="grid grid-cols-2 gap-3 border-t border-slate-100 pt-4 text-xs">
            <div>
              <label className="block font-medium text-slate-700">Накладные фикс., ₽</label>
              <input
                type="text"
                disabled={isFrozen}
                value={activeScenario.fixedOverhead}
                onChange={(e) => onUpdateScenario({ fixedOverhead: e.target.value })}
                className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono text-xs disabled:bg-slate-50"
              />
            </div>
            <div>
              <label className="block font-medium text-slate-700">Накладные в месяц, ₽</label>
              <input
                type="text"
                disabled={isFrozen}
                value={activeScenario.monthlyOverhead}
                onChange={(e) => onUpdateScenario({ monthlyOverhead: e.target.value })}
                className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono text-xs disabled:bg-slate-50"
              />
            </div>
            <div>
              <label className="block font-medium text-slate-700">Период накладных с (опц.)</label>
              <input
                type="date"
                disabled={isFrozen}
                value={activeScenario.overheadStartDate ?? ''}
                onChange={(e) =>
                  onUpdateScenario({ overheadStartDate: e.target.value || null })
                }
                className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono text-xs disabled:bg-slate-50"
              />
            </div>
            <div>
              <label className="block font-medium text-slate-700">Период накладных по (опц.)</label>
              <input
                type="date"
                disabled={isFrozen}
                value={activeScenario.overheadEndDate ?? ''}
                onChange={(e) =>
                  onUpdateScenario({ overheadEndDate: e.target.value || null })
                }
                className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono text-xs disabled:bg-slate-50"
              />
            </div>
            <div>
              <label className="block font-medium text-slate-700">Прочие прямые, ₽</label>
              <input
                type="text"
                disabled={isFrozen}
                value={activeScenario.otherDirectCost}
                onChange={(e) => onUpdateScenario({ otherDirectCost: e.target.value })}
                className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono text-xs disabled:bg-slate-50"
              />
            </div>
            <div>
              <div className="flex items-center justify-between">
                <label className="font-medium text-slate-700">Резерв, %</label>
                <span className="font-mono text-[11px] text-slate-500">{activeScenario.reservePct}%</span>
              </div>
              <input
                type="range"
                disabled={isFrozen}
                min={0}
                max={25}
                step={0.5}
                value={reserveNum}
                onChange={(e) => onUpdateScenario({ reservePct: e.target.value })}
                className="mt-1 h-1.5 w-full cursor-pointer accent-blue-700"
              />
              <input
                type="text"
                disabled={isFrozen}
                value={activeScenario.reservePct}
                onChange={(e) => onUpdateScenario({ reservePct: e.target.value })}
                className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1 font-mono text-xs disabled:bg-slate-50"
              />
            </div>
          </div>

          {/* Approve Baseline Box */}
          <div className="space-y-2.5 border-t border-slate-200 pt-4">
            <div className="flex items-center gap-1.5 text-xs font-bold text-slate-900">
              <ShieldCheck className="h-4 w-4 text-emerald-700" />
              Утвердить как неизменяемый базовый план
            </div>
            {snap && <p className="text-[11px] text-slate-500">Редакция: {snap.id}</p>}
            <input
              type="text"
              value={baselineTitle}
              onChange={(e) => setBaselineTitle(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
            />
            {snap && !snap.isComplete && (
              <label className="flex items-center gap-2 text-[11px] text-amber-800">
                <input
                  type="checkbox"
                  checked={confirmPreliminary}
                  onChange={(e) => setConfirmedPreliminarySnapshotId(e.target.checked ? snap.id : null)}
                />
                Подтверждаю допущения при неполном расчёте / просрочке
              </label>
            )}
            <button
              type="button"
              disabled={unsettled || !snap}
              onClick={handleApprove}
              className="w-full rounded-lg bg-emerald-700 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
            >
              Зафиксировать базовый план
            </button>
          </div>
        </div>

        {/* Right: Detailed Economics Breakdown */}
        <div className="rounded-xl border border-slate-200 bg-white lg:col-span-7">
          <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
            <h2 className="text-base font-bold text-slate-900">Детализация экономики (Decimal)</h2>
            <span className="text-xs text-slate-500">{taxLabel}</span>
          </div>

          {snap && (
            <div className="divide-y divide-slate-100 text-xs">
              {[
                { label: 'Выручка по работам', val: formatRub(snap.economics.revenueWork) },
                { label: 'Выручка по материалам подрядчика', val: formatRub(snap.economics.revenueMaterial) },
                { label: 'Выручка по комплексным позициям', val: formatRub(snap.economics.revenueCombined) },
                { label: 'ИТОГО ДОГОВОРНАЯ ВЫРУЧКА (R)', val: formatRub(snap.economics.revenueTotal), bold: true },
                ...(snap.economics.estimateContractTotal !== undefined &&
                snap.economics.estimateContractTotal !== null
                  ? [
                      {
                        label: 'Сверка выручки со сметой',
                        val:
                          snap.economics.isRevenueReconciled === false
                            ? `Расхождение ${formatRub(snap.economics.revenueReconciliationDiff)} (смета: ${formatRub(snap.economics.estimateContractTotal)})`
                            : `Совпадает (${formatRub(snap.economics.estimateContractTotal)})`,
                        accent:
                          snap.economics.isRevenueReconciled === false
                            ? 'text-rose-700 font-semibold'
                            : 'text-emerald-700',
                      },
                    ]
                  : []),
                {
                  label: 'Давальческие материалы (информационно, не в R)',
                  val: formatRub(snap.economics.informationalCustomerMaterial),
                  muted: true,
                },
                { label: 'Сдельный труд (C_piece)', val: formatRub(snap.economics.costPiecework) },
                {
                  label: 'Штатный ФОТ итого (C_salary, без двойного учёта)',
                  val: formatRub(snap.economics.costSalary),
                },
                {
                  label: '  · постоянный штат / временный найм',
                  val: `${formatRub(snap.economics.costSalaryPermanent ?? '0.00')} / ${formatRub(snap.economics.costSalaryTemporary ?? '0.00')}`,
                  muted: true,
                },
                ...(snap.economics.costSalaryPaidIdle && Number(snap.economics.costSalaryPaidIdle) > 0
                  ? [
                      {
                        label: '  · из них оплачиваемый простой штата',
                        val: formatRub(snap.economics.costSalaryPaidIdle),
                        accent: 'text-amber-700',
                      },
                    ]
                  : []),
                ...(snap.economics.costSalaryUnusedStaff && Number(snap.economics.costSalaryUnusedStaff) > 0
                  ? [
                      {
                        label: '  · из них неиспользованные штатные бригады',
                        val: formatRub(snap.economics.costSalaryUnusedStaff),
                        accent: 'text-amber-700',
                      },
                    ]
                  : []),
                { label: 'Закупка материалов подрядчика (C_material)', val: formatRub(snap.economics.costMaterial) },
                { label: 'Накладные фиксированные', val: formatRub(snap.economics.costOverheadFixed) },
                { label: 'Накладные временные (pro-rata)', val: formatRub(snap.economics.costOverheadTime) },
                { label: 'Прочие прямые расходы', val: formatRub(snap.economics.costOther) },
                { label: `Резерв (${activeScenario.reservePct}%)`, val: formatRub(snap.economics.costReserve) },
                {
                  label: 'ИТОГО СЕБЕСТОИМОСТЬ (C)',
                  val: snap.economics.costTotal
                    ? formatRub(snap.economics.costTotal)
                    : `Неполный расчёт (известно: ${formatRub(snap.economics.knownCostSubtotal)})`,
                  bold: true,
                },
                {
                  label: 'ПРИБЫЛЬ ДОГОВОРА (P = R − C)',
                  val: formatRub(snap.economics.profit),
                  bold: true,
                  accent:
                    snap.economics.profit !== null
                      ? Number(snap.economics.profit) < 0
                        ? 'text-rose-700'
                        : 'text-emerald-700'
                      : 'text-amber-700',
                },
                {
                  label: 'Маржа (P / R) · Наценка (P / C)',
                  val: `${formatPct(snap.economics.marginPct)} · ${formatPct(snap.economics.markupPct)}`,
                },
                {
                  label: `Требуемая цена договора для маржи ${activeScenario.targetMarginPct}%`,
                  val: formatRub(snap.economics.requiredContractPrice),
                  bold: true,
                },
                {
                  label: 'Необходимая корректировка цены (ΔR)',
                  val: formatRub(snap.economics.priceDeltaToTarget),
                },
              ].map((row) => (
                <div
                  key={row.label}
                  className={`flex items-center justify-between px-5 py-2.5 ${
                    row.bold ? 'bg-slate-50/70 font-semibold text-slate-900' : row.muted ? 'text-slate-500' : 'text-slate-700'
                  }`}
                >
                  <span>{row.label}</span>
                  <span className={`font-mono tabular-nums ${row.accent ?? ''}`}>{row.val}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* P4 SCENARIO VARIANT EXPLORER */}
      <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Compass className="h-4 w-4 text-blue-700" />
            <h2 className="text-base font-bold text-slate-900">
              Эвристический подбор вариантов (срок / бюджет / ресурсы)
            </h2>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <select
              value={exploreMode}
              onChange={(e) => setExploreMode(e.target.value as ScenarioMode)}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5"
            >
              <option value="fixed_deadline">Фиксированный срок (минимум затрат)</option>
              <option value="fixed_budget">Фиксированная маржа / бюджет (минимум срока)</option>
              <option value="fixed_resources">Фиксированные ресурсы (обзор сетки)</option>
            </select>
            {exploreMode === 'fixed_deadline' && (
              <input
                type="date"
                value={exploreTargetDate}
                onChange={(e) => setExploreTargetDate(e.target.value)}
                className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono"
              />
            )}
            {exploreMode === 'fixed_budget' && (
              <input
                type="text"
                value={exploreTargetMargin}
                onChange={(e) => setExploreTargetMargin(e.target.value)}
                placeholder="Маржа %"
                className="w-24 rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono"
              />
            )}
            <label className="flex items-center gap-1.5 text-slate-700">
              <input
                type="checkbox"
                checked={exploreWorkWeeks}
                onChange={(e) => setExploreWorkWeeks(e.target.checked)}
              />
              5/6/7 дн.
            </label>
            <button
              type="button"
              disabled={!!revisionCheck || exploring || !queryKey}
              onClick={handleRunExplorer}
              className="rounded-lg bg-blue-700 px-4 py-1.5 font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
            >
              {exploring ? 'Перебор…' : 'Перебрать варианты'}
            </button>
          </div>
        </div>

        {revisionCheck && revisionCheck !== 'unavailable' && (
          <p role="status" className="text-xs text-slate-600">
            {revisionCheck === 'estimate' ? 'Проверяется новая редакция сметы…' : 'Проверяется сохранённая редакция сценария…'}
          </p>
        )}
        {revisionCheck === 'unavailable' && (
          <p role="status" className="text-xs text-amber-800">
            Не удалось проверить редакцию. До проверки подбор и применение вариантов недоступны.{' '}
            <button type="button" className="font-semibold underline" onClick={onVerifyRevision}>Повторить проверку</button>
          </p>
        )}
        {estimateChanged && (
          <div role="status" className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
            <p>Подбор недоступен: снимок не подтверждает текущую редакцию сметы. Прежние варианты применять нельзя.</p>
            {isFrozen ? <p>Чтобы пересчитать по этой смете, клонируйте зафиксированный сценарий.</p> : (
              <button type="button" className="font-semibold underline" disabled={unsettled} onClick={async () => {
                setError(null);
                setNotice(null);
                try {
                  await onRecalculateEstimate(); // Keep existing operations and pools; never apply old candidates.
                  setNotice('Расчёт по смете обновлён. Повторите подбор вариантов.');
                } catch (err) { setError(err instanceof Error ? err.message : 'Не удалось обновить расчёт по смете.'); }
              }}>Пересчитать по текущей смете</button>
            )}
          </div>
        )}
        {exploreResult && (
          <div className="space-y-3">
            <div className="text-xs text-slate-600">
              Проверено вариантов: <strong>{exploreResult.exploredCount}</strong> · Подтверждено:{' '}
              <strong className="text-emerald-700">
                {exploreResult.confirmedFeasibleCount ?? exploreResult.feasibleCount}
              </strong>
              {' · '}Предварительных:{' '}
              <strong className="text-amber-700">
                {exploreResult.preliminaryFeasibleCount ?? 0}
              </strong>
              . <span className="text-slate-500">{exploreResult.disclaimer}</span>
            </div>
            <div className="overflow-x-auto rounded-lg border border-slate-200">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                  <tr>
                    <th className="px-3 py-2">Состав пулов</th>
                    <th className="px-3 py-2">Статус</th>
                    <th className="px-3 py-2">Окончание</th>
                    <th className="px-3 py-2 text-right">Пик чел.</th>
                    <th className="px-3 py-2 text-right">Себестоимость</th>
                    <th className="px-3 py-2 text-right">Маржа</th>
                    <th className="px-3 py-2">Оценка</th>
                    <th className="px-3 py-2 text-right">Действие</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {exploreResult.candidates.slice(0, 10).map((c) => {
                    const status =
                      c.feasibilityStatus ?? (c.meetsTarget ? 'confirmed' : 'infeasible');
                    return (
                      <tr
                        key={c.id}
                        className={
                          status === 'confirmed'
                            ? 'bg-emerald-50/30'
                            : status === 'preliminary'
                              ? 'bg-amber-50/30'
                              : ''
                        }
                      >
                        <td className="px-3 py-2 font-medium text-slate-900">
                          {c.poolSummary}
                          {c.workWeekDays ? ` · ${c.workWeekDays}-дн.` : ''}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2">
                          <span
                            className={`font-semibold ${
                              status === 'confirmed'
                                ? 'text-emerald-700'
                                : status === 'preliminary'
                                  ? 'text-amber-700'
                                  : 'text-rose-700'
                            }`}
                          >
                            {status === 'confirmed'
                              ? 'Подтверждён'
                              : status === 'preliminary'
                                ? 'Предварительный'
                                : 'Не подходит'}
                          </span>
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 font-mono tabular-nums">
                          {formatRuDate(c.workFinishDate)}
                        </td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums">{c.peakHeadcount}</td>
                        <td className="whitespace-nowrap px-3 py-2 text-right font-mono tabular-nums">
                          {formatRub(c.costTotal)}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 text-right font-mono tabular-nums">
                          {formatPct(c.marginPct)}
                        </td>
                        <td className="px-3 py-2 text-slate-600">{c.reason}</td>
                        <td className="px-3 py-2 text-right">
                          <button
                            type="button"
                            disabled={isFrozen || unsettled}
                            onClick={() => applyCandidate(c)}
                            className="whitespace-nowrap rounded border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-40"
                          >
                            Применить
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      {/* MULTI-SCENARIO COMPARISON TABLE (U03) */}
      <div className="rounded-xl border border-slate-200 bg-white">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
          <h2 className="text-base font-bold text-slate-900">
            Сравнение сохранённых сценариев ({scenarios.length})
          </h2>
          {activeBaseline && (
            <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700">
              <CheckCircle2 className="h-3.5 w-3.5" />
              Базовый план: {activeBaseline.title} ({formatRuDate(activeBaseline.snapshot.schedule.workFinishDate)})
            </span>
          )}
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
              <tr>
                <th className="px-4 py-3">Сценарий</th>
                <th className="px-3 py-3">Статус</th>
                <th className="px-3 py-3">Окончание / Срок</th>
                <th className="px-3 py-3 text-right">Пик чел.</th>
                <th className="px-3 py-3 text-right">Выручка</th>
                <th className="px-3 py-3 text-right">Себестоимость</th>
                <th className="px-3 py-3 text-right">Прибыль / Маржа</th>
                <th className="px-4 py-3 text-right">Действия</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {scenarios.map((s) => {
                const isActive = s.id === activeScenario.id;
                const sn = isActive ? snap : s.latestSnapshot;
                return (
                  <tr key={s.id} className={isActive ? 'bg-blue-50/40' : 'hover:bg-slate-50'}>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-1.5 font-semibold text-slate-900">
                        {s.isFrozen && <Lock className="h-3 w-3 text-amber-600" />}
                        <span>{s.name}</span>
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {s.workWeekDays}-дн. неделя · {s.resourcePools.map((p) => `${p.availableCrews} бр.`).join(' / ')}
                      </div>
                    </td>
                    <td className="px-3 py-3">
                      <span
                        className={`font-medium ${
                          sn?.status === 'complete'
                            ? 'text-emerald-700'
                            : sn?.status === 'preliminary'
                              ? 'text-amber-700'
                              : 'text-rose-700'
                        }`}
                      >
                        {isActive && unsettled ? (editState === 'pending' ? 'Ожидает расчёта' : 'Изменения не записаны') : sn?.statusLabel ?? '—'}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 font-mono tabular-nums">
                      <div>{formatRuDate(sn?.schedule.workFinishDate)}</div>
                      {sn?.schedule.calendarDelayDays !== null && sn && sn.schedule.calendarDelayDays > 0 && (
                        <div className="text-[11px] text-rose-700">
                          +{sn.schedule.calendarDelayDays} кал. дн.
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-3 text-right font-mono tabular-nums">
                      {sn?.schedule.peakHeadcount ?? '—'}
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 text-right font-mono tabular-nums">
                      {formatRub(sn?.economics.revenueTotal)}
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 text-right font-mono tabular-nums">
                      {formatRub(sn?.economics.costTotal)}
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 text-right font-mono tabular-nums">
                      <div>{formatRub(sn?.economics.profit)}</div>
                      <div className="text-[11px] text-slate-500">
                        {formatPct(sn?.economics.marginPct)}
                      </div>
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-right">
                      <div className="flex items-center justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => onSelectScenario(s.id)}
                          className={`rounded-md px-2.5 py-1 text-[11px] font-medium ${
                            isActive
                              ? 'bg-slate-900 text-white'
                              : 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                          }`}
                        >
                          {isActive ? 'Активен' : 'Выбрать'}
                        </button>
                        {scenarios.length > 1 && !s.isFrozen && (
                          <button
                            type="button"
                            disabled={unsettled}
                            onClick={async () => {
                              setError(null);
                              setNotice(null);
                              try { await onDeleteScenario(s.id); }
                              catch (err) { setError(err instanceof Error ? err.message : 'Не удалось удалить сценарий.'); }
                            }}
                            className="inline-flex h-7 w-7 items-center justify-center rounded border border-slate-200 text-slate-400 hover:text-rose-700"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

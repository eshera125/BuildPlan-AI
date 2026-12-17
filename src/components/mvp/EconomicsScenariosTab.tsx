import { useState } from 'react';
import { CheckCircle2, Compass, Copy, ShieldCheck, Trash2 } from 'lucide-react';
import type { WorkWeekMode } from '../../shared/contracts';
import type {
  BaselineRecord,
  ScenarioExploreResponse,
  ScenarioMode,
  ScenarioRecord,
  ScenarioVariantCandidate,
} from '../../shared/mvpContracts';
import { exploreScenario } from '../../api/mvpClient';
import { formatPct, formatRuDate, formatRub } from '../../utils/formatters';

interface EconomicsScenariosTabProps {
  scenarios: ScenarioRecord[];
  activeScenario: ScenarioRecord;
  activeBaseline: BaselineRecord | null;
  isCalculating: boolean;
  onSelectScenario: (scenarioId: string) => void;
  onUpdateScenario: (patch: Partial<ScenarioRecord>) => void;
  onCloneScenario: (name: string) => Promise<void>;
  onDeleteScenario: (scenarioId: string) => Promise<void>;
  onApproveBaseline: (title: string, confirmPreliminary: boolean) => Promise<void>;
}

export function EconomicsScenariosTab({
  scenarios,
  activeScenario,
  activeBaseline,
  isCalculating,
  onSelectScenario,
  onUpdateScenario,
  onCloneScenario,
  onDeleteScenario,
  onApproveBaseline,
}: EconomicsScenariosTabProps) {
  const [cloneName, setCloneName] = useState('');
  const [baselineTitle, setBaselineTitle] = useState('Утверждённый базовый план');
  const [confirmPreliminary, setConfirmPreliminary] = useState(false);
  const [exploreMode, setExploreMode] = useState<ScenarioMode>('fixed_deadline');
  const [exploreTargetDate, setExploreTargetDate] = useState(
    activeScenario.contractualFinishDate ?? '2027-03-19',
  );
  const [exploreTargetMargin, setExploreTargetMargin] = useState(activeScenario.targetMarginPct);
  const [exploreResult, setExploreResult] = useState<ScenarioExploreResponse | null>(null);
  const [exploring, setExploring] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const snap = activeScenario.latestSnapshot;

  const updatePoolCrews = (poolId: string, deltaOrValue: number, isAbsolute = false) => {
    const nextPools = activeScenario.resourcePools.map((p) => {
      if (p.id !== poolId) return p;
      const nextVal = isAbsolute ? deltaOrValue : p.availableCrews + deltaOrValue;
      return { ...p, availableCrews: Math.max(0, Math.min(20, nextVal)) };
    });
    const targetPool = nextPools.find((p) => p.id === poolId);
    // Keep operation assignedCrews in sync when scaling pool up/down interactively
    const nextOps = activeScenario.operations.map((o) =>
      o.resourcePoolId === poolId && targetPool && targetPool.availableCrews >= 1
        ? { ...o, assignedCrews: targetPool.availableCrews }
        : o,
    );
    onUpdateScenario({ resourcePools: nextPools, operations: nextOps });
  };

  const handleRunExplorer = async () => {
    setExploring(true);
    setError(null);
    try {
      const poolBounds = activeScenario.resourcePools.map((p) => ({
        poolId: p.id,
        minCrews: 1,
        maxCrews: Math.max(3, p.availableCrews + 2),
      }));
      const res = await exploreScenario(activeScenario.id, {
        mode: exploreMode,
        targetFinishDate: exploreTargetDate || null,
        targetMarginPct: exploreTargetMargin || null,
        poolBounds,
        maxVariants: 48,
      });
      setExploreResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка перебора вариантов.');
    } finally {
      setExploring(false);
    }
  };

  const applyCandidate = (cand: ScenarioVariantCandidate) => {
    const nextPools = activeScenario.resourcePools.map((p) =>
      cand.poolCrews[p.id] !== undefined ? { ...p, availableCrews: cand.poolCrews[p.id] } : p,
    );
    const nextOps = activeScenario.operations.map((o) =>
      o.resourcePoolId && cand.poolCrews[o.resourcePoolId] !== undefined
        ? { ...o, assignedCrews: cand.poolCrews[o.resourcePoolId] }
        : o,
    );
    onUpdateScenario({ resourcePools: nextPools, operations: nextOps });
    setNotice(`Применён состав пулов из варианта «${cand.label}» (${cand.poolSummary}).`);
  };

  const handleApprove = async () => {
    setError(null);
    setNotice(null);
    try {
      await onApproveBaseline(baselineTitle.trim() || 'Базовый план', confirmPreliminary);
      setNotice('Базовый план утверждён и сохранён как неизменяемый снимок.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось утвердить базовый план.');
    }
  };

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Экономика, рычаги и сравнение сценариев</h1>
          <p className="mt-1 text-sm text-slate-600">
            Мгновенный локальный пересчёт без ИИ при изменении бригад, графика, накладных и целевой маржи.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <input
            type="text"
            value={cloneName}
            onChange={(e) => setCloneName(e.target.value)}
            placeholder="Название нового сценария…"
            className="w-52 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs"
          />
          <button
            type="button"
            onClick={async () => {
              await onCloneScenario(cloneName.trim() || `${activeScenario.name} (копия)`);
              setCloneName('');
            }}
            className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-800"
          >
            <Copy className="h-3.5 w-3.5" />
            Клонировать сценарий
          </button>
        </div>
      </div>

      {notice && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-900">
          {notice}
        </div>
      )}
      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-900">
          {error}
        </div>
      )}

      {/* LEVERS + ECONOMICS TABLE */}
      <div className="grid grid-cols-1 gap-8 lg:grid-cols-12">
        {/* Left: Interactive Levers */}
        <div className="space-y-5 rounded-xl border border-slate-200 bg-white p-5 lg:col-span-5">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold text-slate-900">Рычаги управления сценарием</h2>
            {isCalculating && (
              <span className="text-xs font-medium text-blue-700">Пересчёт…</span>
            )}
          </div>

          {/* Resource pools quick +/- controls */}
          <div className="space-y-2.5">
            <div className="text-xs font-semibold text-slate-700">Доступные бригады по пулам</div>
            {activeScenario.resourcePools.map((pool) => (
              <div
                key={pool.id}
                className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 px-3 py-2 text-xs"
              >
                <div>
                  <div className="font-semibold text-slate-900">{pool.name}</div>
                  <div className="text-[11px] text-slate-500">
                    {pool.crewSize} чел./бриг. ·{' '}
                    {pool.paymentMode === 'salary'
                      ? `Штат ${pool.monthlySalaryPerWorker ?? '—'} ₽/мес`
                      : 'Сдельная оплата'}
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => updatePoolCrews(pool.id, -1)}
                    className="h-7 w-7 rounded border border-slate-300 bg-white font-mono text-sm font-bold text-slate-700 hover:bg-slate-50"
                  >
                    −
                  </button>
                  <input
                    type="number"
                    min={0}
                    max={20}
                    value={pool.availableCrews}
                    onChange={(e) =>
                      updatePoolCrews(pool.id, Math.max(0, Number(e.target.value) || 0), true)
                    }
                    className="w-12 rounded border border-slate-300 py-1 text-center font-mono text-xs tabular-nums"
                  />
                  <button
                    type="button"
                    onClick={() => updatePoolCrews(pool.id, 1)}
                    className="h-7 w-7 rounded border border-slate-300 bg-white font-mono text-sm font-bold text-slate-700 hover:bg-slate-50"
                  >
                    +
                  </button>
                </div>
              </div>
            ))}
          </div>

          {/* Calendar & Dates */}
          <div className="grid grid-cols-2 gap-3 border-t border-slate-100 pt-4 text-xs">
            <div>
              <label className="block font-medium text-slate-700">Старт проекта</label>
              <input
                type="date"
                value={activeScenario.plannedStartDate}
                onChange={(e) => onUpdateScenario({ plannedStartDate: e.target.value })}
                className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono text-xs"
              />
            </div>
            <div>
              <label className="block font-medium text-slate-700">Договорной срок</label>
              <input
                type="date"
                value={activeScenario.contractualFinishDate ?? ''}
                onChange={(e) =>
                  onUpdateScenario({ contractualFinishDate: e.target.value || null })
                }
                className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono text-xs"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 text-xs">
            <div>
              <label className="block font-medium text-slate-700">Рабочая неделя</label>
              <select
                value={activeScenario.workWeekDays}
                onChange={(e) =>
                  onUpdateScenario({ workWeekDays: Number(e.target.value) as WorkWeekMode })
                }
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
              >
                <option value={5}>5 дней (Пн–Пт)</option>
                <option value={6}>6 дней (Пн–Сб)</option>
                <option value={7}>7 дней (без вых.)</option>
              </select>
            </div>
            <div>
              <label className="block font-medium text-slate-700">Целевая маржа, %</label>
              <input
                type="text"
                value={activeScenario.targetMarginPct}
                onChange={(e) => onUpdateScenario({ targetMarginPct: e.target.value })}
                className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono text-xs"
              />
            </div>
          </div>

          {/* Overheads & Reserve */}
          <div className="grid grid-cols-2 gap-3 border-t border-slate-100 pt-4 text-xs">
            <div>
              <label className="block font-medium text-slate-700">Накладные фикс., ₽</label>
              <input
                type="text"
                value={activeScenario.fixedOverhead}
                onChange={(e) => onUpdateScenario({ fixedOverhead: e.target.value })}
                className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono text-xs"
              />
            </div>
            <div>
              <label className="block font-medium text-slate-700">Накладные в месяц, ₽</label>
              <input
                type="text"
                value={activeScenario.monthlyOverhead}
                onChange={(e) => onUpdateScenario({ monthlyOverhead: e.target.value })}
                className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono text-xs"
              />
            </div>
            <div>
              <label className="block font-medium text-slate-700">Прочие прямые, ₽</label>
              <input
                type="text"
                value={activeScenario.otherDirectCost}
                onChange={(e) => onUpdateScenario({ otherDirectCost: e.target.value })}
                className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono text-xs"
              />
            </div>
            <div>
              <label className="block font-medium text-slate-700">Резерв, %</label>
              <input
                type="text"
                value={activeScenario.reservePct}
                onChange={(e) => onUpdateScenario({ reservePct: e.target.value })}
                className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono text-xs"
              />
            </div>
          </div>

          {/* Approve Baseline Box */}
          <div className="space-y-2.5 border-t border-slate-200 pt-4">
            <div className="flex items-center gap-1.5 text-xs font-bold text-slate-900">
              <ShieldCheck className="h-4 w-4 text-emerald-700" />
              Утвердить как неизменяемый базовый план
            </div>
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
                  onChange={(e) => setConfirmPreliminary(e.target.checked)}
                />
                Подтверждаю допущения при неполном расчёте / просрочке
              </label>
            )}
            <button
              type="button"
              onClick={handleApprove}
              className="w-full rounded-lg bg-emerald-700 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-800"
            >
              Зафиксировать базовый план
            </button>
          </div>
        </div>

        {/* Right: Detailed Economics Breakdown */}
        <div className="rounded-xl border border-slate-200 bg-white lg:col-span-7">
          <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
            <h2 className="text-base font-bold text-slate-900">Детализация экономики (Decimal)</h2>
            <span className="text-xs text-slate-500">
              {activeScenario.taxBasis === 'without_vat' ? 'Без НДС' : 'С НДС 20%'}
            </span>
          </div>

          {snap && (
            <div className="divide-y divide-slate-100 text-xs">
              {[
                { label: 'Выручка по работам', val: formatRub(snap.economics.revenueWork) },
                { label: 'Выручка по материалам подрядчика', val: formatRub(snap.economics.revenueMaterial) },
                { label: 'Выручка по комплексным позициям', val: formatRub(snap.economics.revenueCombined) },
                { label: 'ИТОГО ДОГОВОРНАЯ ВЫРУЧКА (R)', val: formatRub(snap.economics.revenueTotal), bold: true },
                {
                  label: 'Давальческие материалы (информационно, не в R)',
                  val: formatRub(snap.economics.informationalCustomerMaterial),
                  muted: true,
                },
                { label: 'Сдельный труд (C_piece)', val: formatRub(snap.economics.costPiecework) },
                { label: 'Штатный ФОТ (C_salary, pro-rata без двойного учёта)', val: formatRub(snap.economics.costSalary) },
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
              Подбор допустимых вариантов (P4: срок / бюджет / ресурсы)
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
            <button
              type="button"
              disabled={exploring}
              onClick={handleRunExplorer}
              className="rounded-lg bg-blue-700 px-4 py-1.5 font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
            >
              {exploring ? 'Перебор…' : 'Перебрать варианты'}
            </button>
          </div>
        </div>

        {exploreResult && (
          <div className="space-y-3">
            <div className="text-xs text-slate-600">
              Проверено вариантов: <strong>{exploreResult.exploredCount}</strong> · Подходят под цель:{' '}
              <strong>{exploreResult.feasibleCount}</strong>.{' '}
              <span className="text-slate-500">{exploreResult.disclaimer}</span>
            </div>
            <div className="overflow-x-auto rounded-lg border border-slate-200">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                  <tr>
                    <th className="px-3 py-2">Состав пулов</th>
                    <th className="px-3 py-2">Окончание</th>
                    <th className="px-3 py-2 text-right">Пик чел.</th>
                    <th className="px-3 py-2 text-right">Себестоимость</th>
                    <th className="px-3 py-2 text-right">Маржа</th>
                    <th className="px-3 py-2">Оценка</th>
                    <th className="px-3 py-2 text-right">Действие</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {exploreResult.candidates.slice(0, 8).map((c) => (
                    <tr key={c.id} className={c.meetsTarget ? 'bg-emerald-50/30' : ''}>
                      <td className="px-3 py-2 font-medium text-slate-900">{c.poolSummary}</td>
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
                          onClick={() => applyCandidate(c)}
                          className="whitespace-nowrap rounded border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-800 hover:bg-slate-50"
                        >
                          Применить
                        </button>
                      </td>
                    </tr>
                  ))}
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
                const sn = s.latestSnapshot;
                const isActive = s.id === activeScenario.id;
                return (
                  <tr key={s.id} className={isActive ? 'bg-blue-50/40' : 'hover:bg-slate-50'}>
                    <td className="px-4 py-3">
                      <div className="font-semibold text-slate-900">{s.name}</div>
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
                        {sn?.statusLabel ?? '—'}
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
                      {sn?.schedule.peakHeadcount ?? 0}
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
                        {scenarios.length > 1 && (
                          <button
                            type="button"
                            onClick={() => void onDeleteScenario(s.id)}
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

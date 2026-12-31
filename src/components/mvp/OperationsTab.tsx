import { useState } from 'react';
import Decimal from 'decimal.js';
import { Copy, GitBranch, Layers, Milestone as MilestoneIcon, Plus, Split, Trash2 } from 'lucide-react';
import type { PaymentMode, SupplyMode } from '../../shared/contracts';
import type {
  Milestone,
  OperationDependency,
  ScenarioOperation,
  ScenarioRecord,
  WorkFront,
} from '../../shared/mvpContracts';
import { formatRuDate, formatRub } from '../../utils/formatters';

interface OperationsTabProps {
  scenario: ScenarioRecord;
  onUpdateScenario: (patch: Partial<ScenarioRecord>) => void;
  onCloneScenario: (name: string) => Promise<void>;
}

export function OperationsTab({ scenario, onUpdateScenario: editScenario, onCloneScenario }: OperationsTabProps) {
  const isFrozen = scenario.isFrozen;
  const [cloning, setCloning] = useState(false);
  const [cloneError, setCloneError] = useState<string | null>(null);

  const onUpdateScenario = (patch: Partial<ScenarioRecord>) => {
    if (!isFrozen) editScenario(patch);
  };

  const cloneScenario = async () => {
    setCloning(true);
    setCloneError(null);
    try {
      await onCloneScenario(`${scenario.name} (копия)`);
    } catch (error) {
      setCloneError(error instanceof Error ? error.message : 'Не удалось создать копию сценария.');
    } finally {
      setCloning(false);
    }
  };
  const [subView, setSubView] = useState<'operations' | 'dependencies' | 'fronts'>('operations');
  const [newPredId, setNewPredId] = useState(scenario.operations[0]?.id ?? '');
  const [newSuccId, setNewSuccId] = useState(scenario.operations[1]?.id ?? '');
  const [newLag, setNewLag] = useState(0);
  const [newLagCal, setNewLagCal] = useState<'work' | 'calendar'>('work');

  const [newFrontName, setNewFrontName] = useState('');
  const [newFrontDate, setNewFrontDate] = useState(scenario.plannedStartDate);
  const [newFrontCap, setNewFrontCap] = useState(2);

  const [newMsName, setNewMsName] = useState('');
  const [newMsDate, setNewMsDate] = useState(scenario.plannedStartDate);
  const [newMsKind, setNewMsKind] = useState<Milestone['kind']>('material_delivery');

  const snap = scenario.latestSnapshot;
  const schedByOpId = new Map(
    (snap?.schedule.scheduledOperations ?? []).map((o) => [o.operationId, o]),
  );

  const updateOperation = (opId: string, patch: Partial<ScenarioOperation>) => {
    const nextOps = scenario.operations.map((o) => (o.id === opId ? { ...o, ...patch } : o));
    onUpdateScenario({ operations: nextOps });
  };

  const addOperation = () => {
    const id = `op_${Date.now().toString(36)}`;
    const defaultPool = scenario.resourcePools[0] ?? null;
    const defaultFront = scenario.fronts[0] ?? null;
    const op: ScenarioOperation = {
      id,
      code: `ОП-${scenario.operations.length + 1}`,
      section: 'Доп. работы',
      groupLabel: 'Новая группа',
      label: 'Новая производственная операция',
      workTypeId: null,
      trade: defaultPool?.trade ?? 'Монтажники',
      frontId: defaultFront?.id ?? null,
      unit: 'м²',
      volume: '100',
      allocations: [],
      normPerShift: '50',
      normSource: 'confirmed',
      crewSize: defaultPool?.crewSize ?? 4,
      shiftHours: '8',
      efficiencyFactor: '1',
      maxCrewsByFront: defaultFront?.maxCrews ?? 2,
      resourcePoolId: defaultPool?.id ?? null,
      assignedCrews: 1,
      paymentMode: defaultPool?.paymentMode ?? 'piecework',
      internalPieceRate: '300',
      pieceRateSource: 'confirmed',
      monthlySalaryPerWorker: defaultPool?.monthlySalaryPerWorker ?? null,
      supplyMode: 'works_only',
      contractWorkTotal: '60000.00',
      contractMaterialTotal: '0.00',
      contractCombinedTotal: '0.00',
      informationalCustomerMaterial: null,
      internalMaterialPurchaseCost: '0.00',
      materialCostSource: 'confirmed',
      milestoneIds: [],
      notes: '',
    };
    onUpdateScenario({ operations: [...scenario.operations, op] });
  };

  const splitOperationAcrossFronts = (op: ScenarioOperation) => {
    const splitDec = (raw: string, dp: number): [string, string] => {
      const total = new Decimal(raw || '0');
      const half = total.div(2).toDecimalPlaces(dp, Decimal.ROUND_HALF_UP);
      const rem = total.minus(half).toDecimalPlaces(dp, Decimal.ROUND_HALF_UP);
      return [
        dp === 2 ? half.toFixed(2) : half.toString(),
        dp === 2 ? rem.toFixed(2) : rem.toString(),
      ];
    };

    const [halfVol, remVol] = splitDec(op.volume, 3);
    const [halfW, remW] = splitDec(op.contractWorkTotal, 2);
    const [halfM, remM] = splitDec(op.contractMaterialTotal, 2);
    const [halfC, remC] = splitDec(op.contractCombinedTotal, 2);
    const [halfInfo, remInfo] =
      op.informationalCustomerMaterial !== null
        ? splitDec(op.informationalCustomerMaterial, 2)
        : [null, null];
    const [halfPMat, remPMat] =
      op.internalMaterialPurchaseCost !== null
        ? splitDec(op.internalMaterialPurchaseCost, 2)
        : [null, null];

    const firstAlloc = op.allocations.map((a) => {
      const [q1] = splitDec(a.quantityShare, 3);
      const [w1] = splitDec(a.contractWorkValue, 2);
      const [m1] = splitDec(a.contractMaterialValue, 2);
      const [c1] = splitDec(a.contractCombinedValue, 2);
      return {
        ...a,
        quantityShare: q1,
        contractWorkValue: w1,
        contractMaterialValue: m1,
        contractCombinedValue: c1,
      };
    });

    const secondAlloc = op.allocations.map((a) => {
      const [, q2] = splitDec(a.quantityShare, 3);
      const [, w2] = splitDec(a.contractWorkValue, 2);
      const [, m2] = splitDec(a.contractMaterialValue, 2);
      const [, c2] = splitDec(a.contractCombinedValue, 2);
      return {
        ...a,
        quantityShare: q2,
        contractWorkValue: w2,
        contractMaterialValue: m2,
        contractCombinedValue: c2,
      };
    });

    const firstHalf: ScenarioOperation = {
      ...op,
      label: `${op.label} (часть 1)`,
      volume: halfVol,
      contractWorkTotal: halfW,
      contractMaterialTotal: halfM,
      contractCombinedTotal: halfC,
      informationalCustomerMaterial: halfInfo,
      internalMaterialPurchaseCost: halfPMat,
      allocations: firstAlloc,
    };

    const secondFront = scenario.fronts.find((f) => f.id !== op.frontId) ?? scenario.fronts[0] ?? null;
    const secondHalf: ScenarioOperation = {
      ...op,
      id: `op_split_${Date.now().toString(36)}`,
      code: `${op.code}-2`,
      label: `${op.label} (часть 2)`,
      frontId: secondFront?.id ?? op.frontId,
      volume: remVol,
      contractWorkTotal: remW,
      contractMaterialTotal: remM,
      contractCombinedTotal: remC,
      informationalCustomerMaterial: remInfo,
      internalMaterialPurchaseCost: remPMat,
      allocations: secondAlloc,
    };

    const nextOps = scenario.operations.flatMap((o) => (o.id === op.id ? [firstHalf, secondHalf] : [o]));
    onUpdateScenario({ operations: nextOps });
  };

  const deleteOperation = (opId: string) => {
    onUpdateScenario({
      operations: scenario.operations.filter((o) => o.id !== opId),
      dependencies: scenario.dependencies.filter(
        (d) => d.predecessorId !== opId && d.successorId !== opId,
      ),
    });
  };

  const addDependency = () => {
    if (!newPredId || !newSuccId) return;
    const dep: OperationDependency = {
      id: `dep_${Date.now().toString(36)}`,
      predecessorId: newPredId,
      successorId: newSuccId,
      relation: 'FS',
      lagDays: newLag,
      lagCalendar: newLagCal,
      source: 'confirmed',
      rationale: 'Задано пользователем',
    };
    onUpdateScenario({ dependencies: [...scenario.dependencies, dep] });
  };

  const addFront = () => {
    if (isFrozen || !newFrontName.trim()) return;
    const f: WorkFront = {
      id: `fr_${Date.now().toString(36)}`,
      code: `Ф-${scenario.fronts.length + 1}`,
      name: newFrontName.trim(),
      releaseDate: newFrontDate || null,
      maxCrews: newFrontCap,
      zone: newFrontName.trim(),
      notes: '',
    };
    onUpdateScenario({ fronts: [...scenario.fronts, f] });
    setNewFrontName('');
  };

  const addMilestone = () => {
    if (isFrozen || !newMsName.trim() || !newMsDate) return;
    const ms: Milestone = {
      id: `ms_${Date.now().toString(36)}`,
      name: newMsName.trim(),
      date: newMsDate,
      kind: newMsKind,
      responsibleParty: newMsKind === 'material_delivery' ? 'Заказчик / Снабжение' : 'Генподрядчик',
      notes: '',
    };
    onUpdateScenario({ milestones: [...scenario.milestones, ms] });
    setNewMsName('');
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Производственные работы, фронты и связи</h1>
          <p className="mt-1 text-sm text-slate-600">
            Группы, объёмы, нормы выработки, пулы бригад, разделение по фронтам (I02) и технологические зависимости FS.
          </p>
        </div>

        <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1">
          <button
            type="button"
            onClick={() => setSubView('operations')}
            className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium ${
              subView === 'operations' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
            }`}
          >
            <Layers className="h-3.5 w-3.5" />
            Операции ({scenario.operations.length})
          </button>
          <button
            type="button"
            onClick={() => setSubView('dependencies')}
            className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium ${
              subView === 'dependencies' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
            }`}
          >
            <GitBranch className="h-3.5 w-3.5" />
            Зависимости FS ({scenario.dependencies.length})
          </button>
          <button
            type="button"
            onClick={() => setSubView('fronts')}
            className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium ${
              subView === 'fronts' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
            }`}
          >
            <MilestoneIcon className="h-3.5 w-3.5" />
            Фронты и вехи ({scenario.fronts.length + scenario.milestones.length})
          </button>
        </div>
      </div>

      {isFrozen && (
        <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span>
              <strong>Сценарий зафиксирован (только чтение).</strong> Создайте копию, чтобы изменить работы, фронты, связи или вехи.
            </span>
            <button
              type="button"
              disabled={cloning}
              onClick={() => void cloneScenario()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-40"
            >
              <Copy className="h-3.5 w-3.5" />
              {cloning ? 'Создаётся копия…' : 'Клонировать сценарий'}
            </button>
          </div>
          {cloneError && <p role="alert" className="text-rose-900">{cloneError}</p>}
        </div>
      )}

      {/* Diagnostic banner for cycle / invalid errors */}
      {snap && snap.diagnostics.some((d) => d.severity === 'error') && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-900">
          {snap.diagnostics
            .filter((d) => d.severity === 'error')
            .map((d, idx) => (
              <div key={idx} className="font-semibold">
                {d.message}
              </div>
            ))}
        </div>
      )}

      <fieldset
        disabled={isFrozen}
        aria-label="Редактирование работ"
        className="min-w-0 border-0 p-0 disabled:[&_button]:cursor-not-allowed disabled:[&_button]:opacity-40 disabled:[&_input]:cursor-not-allowed disabled:[&_select]:cursor-not-allowed"
      >
      {/* SUBVIEW 1: OPERATIONS */}
      {subView === 'operations' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <div className="text-xs text-slate-500">
              {snap?.allocationAudit.checkedLines
                ? `Контроль сохранения сметы: проверено ${snap.allocationAudit.checkedLines} строк (расхождений: ${snap.allocationAudit.unbalancedCount}).`
                : isFrozen
                  ? 'Содержимое зафиксированного сценария доступно для просмотра.'
                  : 'Операции редактируются прямо в таблице с мгновенным пересчётом на сервере.'}
            </div>
            <button
              type="button"
              onClick={addOperation}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-800"
            >
              <Plus className="h-3.5 w-3.5" />
              Добавить операцию
            </button>
          </div>

          <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                <tr>
                  <th className="px-3 py-2.5">Операция / Группа</th>
                  <th className="px-3 py-2.5">Фронт и веха</th>
                  <th className="px-3 py-2.5">Объём / Норма за смену</th>
                  <th className="px-3 py-2.5">Пул и бригады</th>
                  <th className="px-3 py-2.5">Оплата / Ставка</th>
                  <th className="px-3 py-2.5">Снабжение / Закупка</th>
                  <th className="px-3 py-2.5">Расчётный период</th>
                  <th className="px-3 py-2.5 text-right">Действия</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {scenario.operations.map((op) => {
                  const sch = schedByOpId.get(op.id);
                  return (
                    <tr key={op.id} className="align-top hover:bg-slate-50/70">
                      <td className="min-w-[220px] px-3 py-2.5">
                        <input
                          type="text"
                          value={op.label}
                          onChange={(e) => updateOperation(op.id, { label: e.target.value })}
                          className="w-full rounded border border-transparent bg-transparent px-1 py-0.5 font-semibold text-slate-900 hover:border-slate-300 focus:border-blue-600 focus:bg-white focus:outline-none"
                        />
                        <div className="mt-1 flex items-center gap-1.5 text-[11px] text-slate-500">
                          <span className="font-mono">{op.code}</span>
                          <span>·</span>
                          <span>{op.section}</span>
                          <span>·</span>
                          <span>{op.groupLabel}</span>
                        </div>
                        <div className="mt-1 text-[11px] font-mono text-slate-600">
                          Выручка: {formatRub(sch?.contractRevenue ?? op.contractWorkTotal)}
                        </div>
                      </td>

                      <td className="min-w-[150px] space-y-1.5 px-3 py-2.5">
                        <select
                          value={op.frontId ?? ''}
                          onChange={(e) => updateOperation(op.id, { frontId: e.target.value || null })}
                          className="w-full rounded border border-slate-200 bg-white px-2 py-1 text-[11px]"
                        >
                          <option value="">Общий фронт</option>
                          {scenario.fronts.map((f) => (
                            <option key={f.id} value={f.id}>
                              {f.name} (макс {f.maxCrews ?? '∞'})
                            </option>
                          ))}
                        </select>
                        <select
                          value={op.milestoneIds[0] ?? ''}
                          onChange={(e) =>
                            updateOperation(op.id, {
                              milestoneIds: e.target.value ? [e.target.value] : [],
                            })
                          }
                          className="w-full rounded border border-slate-200 bg-white px-2 py-1 text-[11px] text-slate-600"
                        >
                          <option value="">Без вехи</option>
                          {scenario.milestones.map((m) => (
                            <option key={m.id} value={m.id}>
                              {m.name} ({formatRuDate(m.date)})
                            </option>
                          ))}
                        </select>
                      </td>

                      <td className="min-w-[155px] space-y-1.5 px-3 py-2.5">
                        <div className="flex items-center gap-1">
                          <input
                            type="text"
                            value={op.volume}
                            onChange={(e) => updateOperation(op.id, { volume: e.target.value })}
                            className="w-20 rounded border border-slate-200 px-2 py-1 font-mono text-xs tabular-nums"
                          />
                          <span className="text-[11px] text-slate-500">{op.unit}</span>
                        </div>
                        <div className="flex items-center gap-1">
                          <input
                            type="text"
                            value={op.normPerShift ?? ''}
                            placeholder="Неизвестно"
                            onChange={(e) =>
                              updateOperation(op.id, {
                                normPerShift: e.target.value.trim() ? e.target.value : null,
                                normSource: e.target.value.trim() ? 'confirmed' : 'missing',
                              })
                            }
                            className={`w-20 rounded border px-2 py-1 font-mono text-xs tabular-nums ${
                              op.normPerShift === null
                                ? 'border-amber-400 bg-amber-50'
                                : 'border-slate-200'
                            }`}
                          />
                          <span className="text-[11px] text-slate-500">{op.unit}/см</span>
                        </div>
                      </td>

                      <td className="min-w-[165px] space-y-1.5 px-3 py-2.5">
                        <select
                          value={op.resourcePoolId ?? ''}
                          onChange={(e) => {
                            const pool = scenario.resourcePools.find((p) => p.id === e.target.value);
                            updateOperation(op.id, {
                              resourcePoolId: e.target.value || null,
                              trade: pool?.trade ?? op.trade,
                              crewSize: pool?.crewSize ?? op.crewSize,
                              paymentMode: pool?.paymentMode ?? op.paymentMode,
                              monthlySalaryPerWorker:
                                pool?.monthlySalaryPerWorker ?? op.monthlySalaryPerWorker,
                            });
                          }}
                          className="w-full rounded border border-slate-200 bg-white px-2 py-1 text-[11px]"
                        >
                          <option value="">Без пула</option>
                          {scenario.resourcePools.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name} ({p.availableCrews}×{p.crewSize})
                            </option>
                          ))}
                        </select>
                        <div className="flex items-center gap-1.5">
                          <span className="text-[11px] text-slate-500">Бригад:</span>
                          <input
                            type="number"
                            min={1}
                            max={20}
                            value={op.assignedCrews}
                            onChange={(e) =>
                              updateOperation(op.id, {
                                assignedCrews: Math.max(1, Number(e.target.value) || 1),
                              })
                            }
                            className="w-14 rounded border border-slate-200 px-2 py-0.5 font-mono text-xs"
                          />
                          <span className="text-[11px] text-slate-500">
                            ×{op.crewSize} чел.
                          </span>
                        </div>
                      </td>

                      <td className="min-w-[155px] space-y-1.5 px-3 py-2.5">
                        <select
                          value={op.paymentMode}
                          onChange={(e) =>
                            updateOperation(op.id, { paymentMode: e.target.value as PaymentMode })
                          }
                          className="w-full rounded border border-slate-200 bg-white px-2 py-1 text-[11px]"
                        >
                          <option value="piecework">Сделка</option>
                          <option value="salary">Штат (оклад)</option>
                        </select>
                        {op.paymentMode === 'piecework' ? (
                          <div className="flex items-center gap-1">
                            <input
                              type="text"
                              value={op.internalPieceRate ?? ''}
                              placeholder="Неизвестно"
                              onChange={(e) =>
                                updateOperation(op.id, {
                                  internalPieceRate: e.target.value.trim() ? e.target.value : null,
                                  pieceRateSource: e.target.value.trim() ? 'confirmed' : 'missing',
                                })
                              }
                              className={`w-24 rounded border px-2 py-0.5 font-mono text-xs ${
                                op.internalPieceRate === null
                                  ? 'border-amber-400 bg-amber-50'
                                  : 'border-slate-200'
                              }`}
                            />
                            <span className="text-[11px] text-slate-500">₽/{op.unit}</span>
                          </div>
                        ) : (
                          <div className="text-[11px] text-slate-500">
                            Оклад пула:{' '}
                            <span className="font-mono">
                              {op.monthlySalaryPerWorker ?? 'Неизвестно'} ₽/мес
                            </span>
                          </div>
                        )}
                      </td>

                      <td className="min-w-[155px] space-y-1.5 px-3 py-2.5">
                        <select
                          value={op.supplyMode}
                          onChange={(e) =>
                            updateOperation(op.id, { supplyMode: e.target.value as SupplyMode })
                          }
                          className="w-full rounded border border-slate-200 bg-white px-2 py-1 text-[11px]"
                        >
                          <option value="contractor_supplied">Подрядчик</option>
                          <option value="customer_supplied">Давальческие</option>
                          <option value="mixed">Смешанное</option>
                          <option value="works_only">Только работы</option>
                        </select>
                        {(op.supplyMode === 'contractor_supplied' || op.supplyMode === 'mixed') && (
                          <input
                            type="text"
                            value={op.internalMaterialPurchaseCost ?? ''}
                            placeholder="Закупка, ₽ (неизв.)"
                            onChange={(e) =>
                              updateOperation(op.id, {
                                internalMaterialPurchaseCost: e.target.value.trim()
                                  ? e.target.value
                                  : null,
                                materialCostSource: e.target.value.trim() ? 'confirmed' : 'missing',
                              })
                            }
                            className={`w-full rounded border px-2 py-0.5 font-mono text-xs ${
                              op.internalMaterialPurchaseCost === null
                                ? 'border-amber-400 bg-amber-50'
                                : 'border-slate-200'
                            }`}
                          />
                        )}
                      </td>

                      <td className="whitespace-nowrap px-3 py-2.5 font-mono text-[11px] tabular-nums text-slate-700">
                        <div>
                          {formatRuDate(sch?.startDate)} – {formatRuDate(sch?.finishDate)}
                        </div>
                        <div className="mt-0.5 text-slate-500">
                          {sch?.workShifts ?? '—'} см. · {sch?.headcount ?? 0} чел.
                        </div>
                      </td>

                      <td className="whitespace-nowrap px-3 py-2.5 text-right">
                        <div className="flex justify-end gap-1">
                          <button
                            type="button"
                            onClick={() => splitOperationAcrossFronts(op)}
                            title="Разделить операцию пополам на 2 фронта (сохраняет 100% объёма и суммы)"
                            className="inline-flex h-7 w-7 items-center justify-center rounded border border-slate-200 text-slate-600 hover:bg-slate-100"
                          >
                            <Split className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => deleteOperation(op.id)}
                            title="Удалить операцию"
                            className="inline-flex h-7 w-7 items-center justify-center rounded border border-slate-200 text-slate-500 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* SUBVIEW 2: DEPENDENCIES */}
      {subView === 'dependencies' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="rounded-xl border border-slate-200 bg-white lg:col-span-7">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                <tr>
                  <th className="px-4 py-3">Предшественник</th>
                  <th className="px-4 py-3">Последователь</th>
                  <th className="px-4 py-3">Связь / Лаг</th>
                  <th className="px-4 py-3 text-right">Удалить</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {scenario.dependencies.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="px-4 py-6 text-center text-slate-500">
                      Зависимости ещё не заданы.
                    </td>
                  </tr>
                ) : (
                  scenario.dependencies.map((d) => {
                    const pred = scenario.operations.find((o) => o.id === d.predecessorId);
                    const succ = scenario.operations.find((o) => o.id === d.successorId);
                    return (
                      <tr key={d.id}>
                        <td className="px-4 py-2.5 font-medium text-slate-900">
                          {pred ? `${pred.code} ${pred.label}` : d.predecessorId}
                        </td>
                        <td className="px-4 py-2.5 font-medium text-slate-900">
                          {succ ? `${succ.code} ${succ.label}` : d.successorId}
                        </td>
                        <td className="whitespace-nowrap px-4 py-2.5 font-mono text-slate-700">
                          FS +{d.lagDays} {d.lagCalendar === 'work' ? 'раб. дн.' : 'кал. дн.'}
                        </td>
                        <td className="px-4 py-2.5 text-right">
                          <button
                            type="button"
                            onClick={() =>
                              onUpdateScenario({
                                dependencies: scenario.dependencies.filter((x) => x.id !== d.id),
                              })
                            }
                            className="inline-flex h-7 w-7 items-center justify-center rounded border border-slate-200 text-slate-500 hover:text-rose-700"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 lg:col-span-5">
            <h2 className="text-sm font-bold text-slate-900">Добавить связь FS (Окончание–Начало)</h2>
            <div>
              <label className="block text-xs font-medium text-slate-700">Предшественник</label>
              <select
                value={newPredId}
                onChange={(e) => setNewPredId(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
              >
                {scenario.operations.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.code} — {o.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700">Последователь</label>
              <select
                value={newSuccId}
                onChange={(e) => setNewSuccId(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
              >
                {scenario.operations.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.code} — {o.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700">Лаг (дней)</label>
                <input
                  type="number"
                  min={0}
                  max={120}
                  value={newLag}
                  onChange={(e) => setNewLag(Number(e.target.value) || 0)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">Календарь лага</label>
                <select
                  value={newLagCal}
                  onChange={(e) => setNewLagCal(e.target.value as 'work' | 'calendar')}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
                >
                  <option value="work">Рабочие дни</option>
                  <option value="calendar">Календарные дни</option>
                </select>
              </div>
            </div>
            <button
              type="button"
              onClick={addDependency}
              className="w-full rounded-lg bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800"
            >
              Добавить зависимость
            </button>
          </div>
        </div>
      )}

      {/* SUBVIEW 3: FRONTS & MILESTONES */}
      {subView === 'fronts' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-5">
            <h2 className="text-sm font-bold text-slate-900">Фронты работ (ограничение одновременных бригад)</h2>
            <div className="space-y-2">
              {scenario.fronts.map((f) => (
                <div
                  key={f.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 p-3 text-xs"
                >
                  <div>
                    <div className="font-semibold text-slate-900">
                      {f.code} · {f.name}
                    </div>
                    <div className="text-slate-500">
                      Доступен с: <span className="font-mono">{formatRuDate(f.releaseDate)}</span> · Макс. бригад:{' '}
                      <span className="font-mono">{f.maxCrews ?? 'без лимита'}</span>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="date"
                      value={f.releaseDate ?? ''}
                      onChange={(e) =>
                        onUpdateScenario({
                          fronts: scenario.fronts.map((x) =>
                            x.id === f.id ? { ...x, releaseDate: e.target.value || null } : x,
                          ),
                        })
                      }
                      className="rounded border border-slate-200 px-2 py-1 font-mono text-[11px]"
                    />
                    <input
                      type="number"
                      min={1}
                      max={20}
                      value={f.maxCrews ?? 1}
                      onChange={(e) =>
                        onUpdateScenario({
                          fronts: scenario.fronts.map((x) =>
                            x.id === f.id ? { ...x, maxCrews: Math.max(1, Number(e.target.value) || 1) } : x,
                          ),
                        })
                      }
                      className="w-14 rounded border border-slate-200 px-2 py-1 font-mono text-[11px]"
                    />
                  </div>
                </div>
              ))}
            </div>

            <div className="grid grid-cols-3 gap-2 border-t border-slate-100 pt-3">
              <input
                type="text"
                value={newFrontName}
                onChange={(e) => setNewFrontName(e.target.value)}
                placeholder="Новый фронт…"
                className="rounded border border-slate-300 px-2.5 py-1.5 text-xs"
              />
              <input
                type="date"
                value={newFrontDate}
                onChange={(e) => setNewFrontDate(e.target.value)}
                className="rounded border border-slate-300 px-2 py-1.5 font-mono text-xs"
              />
              <div className="flex gap-1">
                <input
                  type="number"
                  min={1}
                  max={20}
                  value={newFrontCap}
                  onChange={(e) => setNewFrontCap(Number(e.target.value) || 1)}
                  className="w-14 rounded border border-slate-300 px-2 py-1.5 font-mono text-xs"
                />
                <button
                  type="button"
                  onClick={addFront}
                  className="flex-1 rounded bg-slate-900 px-2 py-1.5 text-xs font-semibold text-white hover:bg-slate-800"
                >
                  Добавить
                </button>
              </div>
            </div>
          </div>

          <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-5">
            <h2 className="text-sm font-bold text-slate-900">Вехи поставок и готовности (доступно с даты)</h2>
            <div className="space-y-2">
              {scenario.milestones.map((m) => (
                <div
                  key={m.id}
                  className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 p-3 text-xs"
                >
                  <div>
                    <div className="font-semibold text-slate-900">{m.name}</div>
                    <div className="text-slate-500">
                      {m.kind === 'material_delivery' ? 'Поставка' : 'Готовность фронта'} · {m.responsibleParty}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="date"
                      value={m.date}
                      onChange={(e) =>
                        onUpdateScenario({
                          milestones: scenario.milestones.map((x) =>
                            x.id === m.id ? { ...x, date: e.target.value } : x,
                          ),
                        })
                      }
                      className="rounded border border-slate-200 px-2 py-1 font-mono text-[11px]"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        onUpdateScenario({
                          milestones: scenario.milestones.filter((x) => x.id !== m.id),
                        })
                      }
                      className="inline-flex h-7 w-7 items-center justify-center rounded border border-slate-200 text-slate-500 hover:text-rose-700"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>

            <div className="grid grid-cols-3 gap-2 border-t border-slate-100 pt-3">
              <input
                type="text"
                value={newMsName}
                onChange={(e) => setNewMsName(e.target.value)}
                placeholder="Название вехи…"
                className="rounded border border-slate-300 px-2.5 py-1.5 text-xs"
              />
              <input
                type="date"
                value={newMsDate}
                onChange={(e) => setNewMsDate(e.target.value)}
                className="rounded border border-slate-300 px-2 py-1.5 font-mono text-xs"
              />
              <div className="flex gap-1">
                <select
                  value={newMsKind}
                  onChange={(e) => setNewMsKind(e.target.value as Milestone['kind'])}
                  className="rounded border border-slate-300 bg-white px-1.5 py-1.5 text-[11px]"
                >
                  <option value="material_delivery">Поставка</option>
                  <option value="front_release">Фронт</option>
                </select>
                <button
                  type="button"
                  onClick={addMilestone}
                  className="flex-1 rounded bg-slate-900 px-2 py-1.5 text-xs font-semibold text-white hover:bg-slate-800"
                >
                  Добавить
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      </fieldset>
    </div>
  );
}

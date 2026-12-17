import { useState } from 'react';
import { Plus, Save, Trash2 } from 'lucide-react';
import type { PaymentMode, StaffingType } from '../../shared/contracts';
import type {
  CatalogState,
  DataSourceStatus,
  NormRecord,
  RateRecord,
  ResourcePoolRecord,
  WorkTypeRecord,
} from '../../shared/mvpContracts';

interface CatalogTabProps {
  catalog: CatalogState;
  onSaveCatalog: (next: CatalogState) => Promise<void>;
}

export function CatalogTab({ catalog, onSaveCatalog }: CatalogTabProps) {
  const [draft, setDraft] = useState<CatalogState>(() => structuredClone(catalog));
  const [section, setSection] = useState<'pools' | 'norms' | 'rates' | 'workTypes'>('pools');
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const handleSave = async () => {
    setSaving(true);
    setNotice(null);
    try {
      await onSaveCatalog(draft);
      setNotice('Справочники сохранены. Исторические расчётные снимки и базовые планы остаются неизменными (I05).');
    } finally {
      setSaving(false);
    }
  };

  const addPool = () => {
    const p: ResourcePoolRecord = {
      id: `pool_${Date.now().toString(36)}`,
      name: 'Новая бригада',
      trade: 'Монтажники',
      crewSize: 4,
      paymentMode: 'piecework',
      staffingType: 'piecework',
      availableCrews: 1,
      monthlySalaryPerWorker: null,
      defaultPieceRate: '350',
      availabilityStart: null,
      availabilityEnd: null,
      applicableWorkTypeIds: [],
      notes: '',
    };
    setDraft({ ...draft, resourcePools: [...draft.resourcePools, p] });
  };

  const addNorm = () => {
    const wt = draft.workTypes[0];
    const n: NormRecord = {
      id: `norm_${Date.now().toString(36)}`,
      workTypeId: wt?.id ?? '',
      label: 'Новая норма выработки',
      method: 'Базовая технология',
      crewSize: 4,
      normMode: 'per_shift',
      quantityPerShift: '100',
      personHoursPerUnit: '0.32',
      shiftHours: '8',
      unit: wt?.baseUnit ?? 'м²',
      source: 'confirmed',
      effectiveFrom: '2026-01-01',
      effectiveTo: null,
      notes: '',
    };
    setDraft({ ...draft, norms: [...draft.norms, n] });
  };

  const addRate = () => {
    const wt = draft.workTypes[0];
    const r: RateRecord = {
      id: `rate_${Date.now().toString(36)}`,
      targetType: 'work_type',
      targetId: wt?.id ?? '',
      label: 'Новая внутренняя ставка',
      rateType: 'piece_per_unit',
      amount: '400.00',
      unit: wt?.baseUnit ?? 'м²',
      includedCharges: 'Сдельная выплата',
      effectiveFrom: '2026-01-01',
      effectiveTo: null,
      source: 'confirmed',
      notes: '',
    };
    setDraft({ ...draft, rates: [...draft.rates, r] });
  };

  const addWorkType = () => {
    const w: WorkTypeRecord = {
      id: `wt_${Date.now().toString(36)}`,
      code: `WORK-${draft.workTypes.length + 1}`,
      section: 'ЭОМ',
      label: 'Новый вид работ',
      baseUnit: 'м',
      aliases: [],
      trade: 'Электромонтажники',
      description: '',
      active: true,
    };
    setDraft({ ...draft, workTypes: [...draft.workTypes, w] });
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Ресурсы и справочники нормативов</h1>
          <p className="mt-1 text-sm text-slate-600">
            База видов работ, выработки, бригад, окладных и сдельных ставок. Обновление каталога не изменяет сохранённые снимки.
          </p>
        </div>

        <button
          type="button"
          disabled={saving}
          onClick={handleSave}
          className="inline-flex items-center gap-2 whitespace-nowrap rounded-lg bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
        >
          <Save className="h-3.5 w-3.5" />
          {saving ? 'Сохранение…' : 'Сохранить справочники'}
        </button>
      </div>

      {notice && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-900">
          {notice}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1">
          {[
            { id: 'pools', label: `Бригады и пулы (${draft.resourcePools.length})` },
            { id: 'norms', label: `Нормы выработки (${draft.norms.length})` },
            { id: 'rates', label: `Внутренние ставки (${draft.rates.length})` },
            { id: 'workTypes', label: `Виды работ (${draft.workTypes.length})` },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSection(tab.id as typeof section)}
              className={`whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium ${
                section === tab.id ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={() => {
            if (section === 'pools') addPool();
            else if (section === 'norms') addNorm();
            else if (section === 'rates') addRate();
            else addWorkType();
          }}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
        >
          <Plus className="h-3.5 w-3.5" />
          Добавить запись
        </button>
      </div>

      {/* POOLS */}
      {section === 'pools' && (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
              <tr>
                <th className="px-4 py-3">Название пула</th>
                <th className="px-4 py-3">Специальность</th>
                <th className="px-4 py-3">Форма найма и оплаты</th>
                <th className="px-4 py-3">Состав (чел.)</th>
                <th className="px-4 py-3">Доступно бригад</th>
                <th className="px-4 py-3">Оклад / Ставка по умолч.</th>
                <th className="px-4 py-3 text-right">Удалить</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {draft.resourcePools.map((p) => (
                <tr key={p.id}>
                  <td className="px-4 py-2.5">
                    <input
                      type="text"
                      value={p.name}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          resourcePools: draft.resourcePools.map((x) =>
                            x.id === p.id ? { ...x, name: e.target.value } : x,
                          ),
                        })
                      }
                      className="w-48 rounded border border-slate-200 px-2 py-1 text-xs font-medium"
                    />
                  </td>
                  <td className="px-4 py-2.5">
                    <input
                      type="text"
                      value={p.trade}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          resourcePools: draft.resourcePools.map((x) =>
                            x.id === p.id ? { ...x, trade: e.target.value } : x,
                          ),
                        })
                      }
                      className="w-36 rounded border border-slate-200 px-2 py-1 text-xs"
                    />
                  </td>
                  <td className="px-4 py-2.5">
                    <select
                      value={
                        p.staffingType ??
                        (p.paymentMode === 'salary' ? 'permanent_staff' : 'piecework')
                      }
                      onChange={(e) => {
                        const staffingType = e.target.value as StaffingType;
                        const paymentMode: PaymentMode =
                          staffingType === 'piecework' ? 'piecework' : 'salary';
                        setDraft({
                          ...draft,
                          resourcePools: draft.resourcePools.map((x) =>
                            x.id === p.id ? { ...x, staffingType, paymentMode } : x,
                          ),
                        });
                      }}
                      className="rounded border border-slate-200 bg-white px-2 py-1 text-xs"
                    >
                      <option value="piecework">Сдельная бригада</option>
                      <option value="permanent_staff">Постоянный штат (оклад)</option>
                      <option value="temporary_staff">Временный найм (оклад)</option>
                    </select>
                  </td>
                  <td className="px-4 py-2.5">
                    <input
                      type="number"
                      min={1}
                      value={p.crewSize}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          resourcePools: draft.resourcePools.map((x) =>
                            x.id === p.id ? { ...x, crewSize: Number(e.target.value) || 1 } : x,
                          ),
                        })
                      }
                      className="w-16 rounded border border-slate-200 px-2 py-1 font-mono text-xs"
                    />
                  </td>
                  <td className="px-4 py-2.5">
                    <input
                      type="number"
                      min={0}
                      value={p.availableCrews}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          resourcePools: draft.resourcePools.map((x) =>
                            x.id === p.id ? { ...x, availableCrews: Math.max(0, Number(e.target.value) || 0) } : x,
                          ),
                        })
                      }
                      className="w-16 rounded border border-slate-200 px-2 py-1 font-mono text-xs"
                    />
                  </td>
                  <td className="px-4 py-2.5">
                    {p.paymentMode === 'salary' ? (
                      <input
                        type="text"
                        value={p.monthlySalaryPerWorker ?? ''}
                        placeholder="₽/мес на чел."
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            resourcePools: draft.resourcePools.map((x) =>
                              x.id === p.id
                                ? { ...x, monthlySalaryPerWorker: e.target.value.trim() || null }
                                : x,
                            ),
                          })
                        }
                        className="w-32 rounded border border-slate-200 px-2 py-1 font-mono text-xs"
                      />
                    ) : (
                      <input
                        type="text"
                        value={p.defaultPieceRate ?? ''}
                        placeholder="₽/ед."
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            resourcePools: draft.resourcePools.map((x) =>
                              x.id === p.id
                                ? { ...x, defaultPieceRate: e.target.value.trim() || null }
                                : x,
                            ),
                          })
                        }
                        className="w-32 rounded border border-slate-200 px-2 py-1 font-mono text-xs"
                      />
                    )}
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    <button
                      type="button"
                      onClick={() =>
                        setDraft({
                          ...draft,
                          resourcePools: draft.resourcePools.filter((x) => x.id !== p.id),
                        })
                      }
                      className="inline-flex h-7 w-7 items-center justify-center rounded border border-slate-200 text-slate-500 hover:text-rose-700"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* NORMS */}
      {section === 'norms' && (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
              <tr>
                <th className="px-4 py-3">Вид работ</th>
                <th className="px-4 py-3">Наименование нормы</th>
                <th className="px-4 py-3">Выработка / смену</th>
                <th className="px-4 py-3">Состав / Смена</th>
                <th className="px-4 py-3">Статус источника</th>
                <th className="px-4 py-3 text-right">Удалить</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {draft.norms.map((n) => (
                <tr key={n.id}>
                  <td className="px-4 py-2.5">
                    <select
                      value={n.workTypeId}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          norms: draft.norms.map((x) =>
                            x.id === n.id ? { ...x, workTypeId: e.target.value } : x,
                          ),
                        })
                      }
                      className="w-40 rounded border border-slate-200 bg-white px-2 py-1 text-xs"
                    >
                      {draft.workTypes.map((w) => (
                        <option key={w.id} value={w.id}>
                          {w.code}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="px-4 py-2.5">
                    <input
                      type="text"
                      value={n.label}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          norms: draft.norms.map((x) =>
                            x.id === n.id ? { ...x, label: e.target.value } : x,
                          ),
                        })
                      }
                      className="w-60 rounded border border-slate-200 px-2 py-1 text-xs"
                    />
                  </td>
                  <td className="whitespace-nowrap px-4 py-2.5">
                    <input
                      type="text"
                      value={n.quantityPerShift ?? ''}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          norms: draft.norms.map((x) =>
                            x.id === n.id ? { ...x, quantityPerShift: e.target.value } : x,
                          ),
                        })
                      }
                      className="w-20 rounded border border-slate-200 px-2 py-1 font-mono text-xs"
                    />{' '}
                    <span className="text-slate-500">{n.unit}</span>
                  </td>
                  <td className="whitespace-nowrap px-4 py-2.5 font-mono">
                    {n.crewSize} чел. · {n.shiftHours} ч
                  </td>
                  <td className="px-4 py-2.5">
                    <select
                      value={n.source}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          norms: draft.norms.map((x) =>
                            x.id === n.id ? { ...x, source: e.target.value as DataSourceStatus } : x,
                          ),
                        })
                      }
                      className="rounded border border-slate-200 bg-white px-2 py-1 text-xs"
                    >
                      <option value="confirmed">Подтверждена</option>
                      <option value="estimated_from_analog">Аналог</option>
                      <option value="ai_suggested">Предложение ИИ</option>
                    </select>
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    <button
                      type="button"
                      onClick={() =>
                        setDraft({ ...draft, norms: draft.norms.filter((x) => x.id !== n.id) })
                      }
                      className="inline-flex h-7 w-7 items-center justify-center rounded border border-slate-200 text-slate-500 hover:text-rose-700"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* RATES */}
      {section === 'rates' && (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
              <tr>
                <th className="px-4 py-3">Наименование ставки</th>
                <th className="px-4 py-3">Тип</th>
                <th className="px-4 py-3">Сумма, ₽</th>
                <th className="px-4 py-3">Ед.</th>
                <th className="px-4 py-3">Действует с</th>
                <th className="px-4 py-3 text-right">Удалить</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {draft.rates.map((r) => (
                <tr key={r.id}>
                  <td className="px-4 py-2.5">
                    <input
                      type="text"
                      value={r.label}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          rates: draft.rates.map((x) =>
                            x.id === r.id ? { ...x, label: e.target.value } : x,
                          ),
                        })
                      }
                      className="w-60 rounded border border-slate-200 px-2 py-1 text-xs"
                    />
                  </td>
                  <td className="px-4 py-2.5 text-slate-600">
                    {r.rateType === 'salary_month' ? 'Оклад/мес.' : 'Сделка/ед.'}
                  </td>
                  <td className="px-4 py-2.5">
                    <input
                      type="text"
                      value={r.amount}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          rates: draft.rates.map((x) =>
                            x.id === r.id ? { ...x, amount: e.target.value } : x,
                          ),
                        })
                      }
                      className="w-28 rounded border border-slate-200 px-2 py-1 font-mono text-xs"
                    />
                  </td>
                  <td className="px-4 py-2.5 text-slate-600">{r.unit}</td>
                  <td className="px-4 py-2.5 font-mono text-slate-600">{r.effectiveFrom}</td>
                  <td className="px-4 py-2.5 text-right">
                    <button
                      type="button"
                      onClick={() =>
                        setDraft({ ...draft, rates: draft.rates.filter((x) => x.id !== r.id) })
                      }
                      className="inline-flex h-7 w-7 items-center justify-center rounded border border-slate-200 text-slate-500 hover:text-rose-700"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* WORK TYPES */}
      {section === 'workTypes' && (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
              <tr>
                <th className="px-4 py-3">Код</th>
                <th className="px-4 py-3">Раздел</th>
                <th className="px-4 py-3">Наименование</th>
                <th className="px-4 py-3">Ед.</th>
                <th className="px-4 py-3">Специальность</th>
                <th className="px-4 py-3 text-right">Удалить</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {draft.workTypes.map((w) => (
                <tr key={w.id}>
                  <td className="px-4 py-2.5">
                    <input
                      type="text"
                      value={w.code}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          workTypes: draft.workTypes.map((x) =>
                            x.id === w.id ? { ...x, code: e.target.value } : x,
                          ),
                        })
                      }
                      className="w-32 rounded border border-slate-200 px-2 py-1 font-mono text-xs"
                    />
                  </td>
                  <td className="px-4 py-2.5">
                    <input
                      type="text"
                      value={w.section}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          workTypes: draft.workTypes.map((x) =>
                            x.id === w.id ? { ...x, section: e.target.value } : x,
                          ),
                        })
                      }
                      className="w-24 rounded border border-slate-200 px-2 py-1 text-xs"
                    />
                  </td>
                  <td className="px-4 py-2.5">
                    <input
                      type="text"
                      value={w.label}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          workTypes: draft.workTypes.map((x) =>
                            x.id === w.id ? { ...x, label: e.target.value } : x,
                          ),
                        })
                      }
                      className="w-64 rounded border border-slate-200 px-2 py-1 text-xs"
                    />
                  </td>
                  <td className="px-4 py-2.5">
                    <input
                      type="text"
                      value={w.baseUnit}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          workTypes: draft.workTypes.map((x) =>
                            x.id === w.id ? { ...x, baseUnit: e.target.value } : x,
                          ),
                        })
                      }
                      className="w-16 rounded border border-slate-200 px-2 py-1 text-xs"
                    />
                  </td>
                  <td className="px-4 py-2.5">
                    <input
                      type="text"
                      value={w.trade}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          workTypes: draft.workTypes.map((x) =>
                            x.id === w.id ? { ...x, trade: e.target.value } : x,
                          ),
                        })
                      }
                      className="w-36 rounded border border-slate-200 px-2 py-1 text-xs"
                    />
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    <button
                      type="button"
                      onClick={() =>
                        setDraft({
                          ...draft,
                          workTypes: draft.workTypes.filter((x) => x.id !== w.id),
                        })
                      }
                      className="inline-flex h-7 w-7 items-center justify-center rounded border border-slate-200 text-slate-500 hover:text-rose-700"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

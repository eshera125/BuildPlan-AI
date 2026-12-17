import { useState } from 'react';
import { Archive, FolderPlus, RotateCcw } from 'lucide-react';
import type { SupplyMode, TaxBasis } from '../../shared/contracts';
import type { ProjectRecord } from '../../shared/mvpContracts';
import { formatRuDate, formatTaxLabel } from '../../utils/formatters';

interface ProjectsTabProps {
  projects: ProjectRecord[];
  activeProjectId: string | null;
  onSelectProject: (projectId: string) => void;
  onCreateProject: (payload: {
    name: string;
    code: string;
    clientName: string;
    contractorName: string;
    taxBasis: TaxBasis;
    vatRatePct?: string | null;
    defaultSupplyMode: SupplyMode;
    plannedStartDate: string;
    contractualFinishDate: string | null;
    workWeekDays: 5 | 6 | 7;
  }) => Promise<void>;
  onToggleArchive: (project: ProjectRecord) => Promise<void>;
}

export function ProjectsTab({
  projects,
  activeProjectId,
  onSelectProject,
  onCreateProject,
  onToggleArchive,
}: ProjectsTabProps) {
  const [showArchived, setShowArchived] = useState(false);
  const [isCreating, setIsCreating] = useState(false);
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [clientName, setClientName] = useState('');
  const [contractorName, setContractorName] = useState('');
  const [plannedStartDate, setPlannedStartDate] = useState('2027-02-01');
  const [contractualFinishDate, setContractualFinishDate] = useState('2027-04-30');
  const [taxBasis, setTaxBasis] = useState<TaxBasis>('without_vat');
  const [vatRatePct, setVatRatePct] = useState<string>('20');
  const [defaultSupplyMode, setDefaultSupplyMode] = useState<SupplyMode>('contractor_supplied');
  const [workWeekDays, setWorkWeekDays] = useState<5 | 6 | 7>(5);
  const [error, setError] = useState<string | null>(null);

  const visibleProjects = projects.filter((p) => (showArchived ? p.archived : !p.archived));

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError('Введите название строительного объекта.');
      return;
    }
    setError(null);
    setIsCreating(true);
    try {
      await onCreateProject({
        name: name.trim(),
        code: code.trim(),
        clientName: clientName.trim(),
        contractorName: contractorName.trim(),
        taxBasis,
        vatRatePct: taxBasis === 'without_vat' ? null : vatRatePct.trim() || '20',
        defaultSupplyMode,
        plannedStartDate,
        contractualFinishDate: contractualFinishDate || null,
        workWeekDays,
      });
      setName('');
      setCode('');
      setClientName('');
      setContractorName('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось создать объект.');
    } finally {
      setIsCreating(false);
    }
  };

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Объекты подряда</h1>
          <p className="mt-1 text-sm text-slate-600">
            Локальный реестр объектов с независимыми версиями смет, сценариями и базовыми планами.
          </p>
        </div>
        <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1">
          <button
            type="button"
            onClick={() => setShowArchived(false)}
            className={`whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
              !showArchived ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Активные ({projects.filter((p) => !p.archived).length})
          </button>
          <button
            type="button"
            onClick={() => setShowArchived(true)}
            className={`whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
              showArchived ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Архив ({projects.filter((p) => p.archived).length})
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-8 lg:grid-cols-12">
        {/* Project list */}
        <div className="lg:col-span-7">
          <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                <tr>
                  <th className="px-4 py-3">Объект</th>
                  <th className="px-4 py-3">Сроки договора</th>
                  <th className="px-4 py-3">Режим</th>
                  <th className="px-4 py-3 text-right">Действия</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {visibleProjects.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="px-4 py-8 text-center text-sm text-slate-500">
                      {showArchived
                        ? 'В архиве пока нет объектов.'
                        : 'Нет активных объектов — создайте первый объект справа.'}
                    </td>
                  </tr>
                ) : (
                  visibleProjects.map((project) => {
                    const isActive = project.id === activeProjectId;
                    return (
                      <tr
                        key={project.id}
                        className={isActive ? 'bg-blue-50/40' : 'hover:bg-slate-50'}
                      >
                        <td className="px-4 py-3">
                          <div className="font-semibold text-slate-900">{project.name}</div>
                          <div className="mt-0.5 text-xs text-slate-500">
                            {project.code || 'Без шифра'} · {project.clientName || 'Заказчик не указан'}
                          </div>
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 font-mono text-xs tabular-nums text-slate-700">
                          {formatRuDate(project.plannedStartDate)} –{' '}
                          {formatRuDate(project.contractualFinishDate)}
                        </td>
                        <td className="px-4 py-3 text-xs text-slate-600">
                          <div>{formatTaxLabel(project.taxBasis, project.vatRatePct)}</div>
                          <div className="text-slate-500">{project.workWeekDays}-дн. неделя</div>
                        </td>
                        <td className="px-4 py-3 text-right">
                          <div className="flex items-center justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => onSelectProject(project.id)}
                              className={`whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                                isActive
                                  ? 'bg-slate-900 text-white'
                                  : 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                              }`}
                            >
                              {isActive ? 'Открыт' : 'Открыть'}
                            </button>
                            <button
                              type="button"
                              onClick={() => onToggleArchive(project)}
                              title={project.archived ? 'Восстановить из архива' : 'Архивировать'}
                              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
                            >
                              {project.archived ? (
                                <RotateCcw className="h-3.5 w-3.5" />
                              ) : (
                                <Archive className="h-3.5 w-3.5" />
                              )}
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Create new project form */}
        <div className="lg:col-span-5">
          <form
            onSubmit={handleSubmit}
            className="space-y-4 rounded-xl border border-slate-200 bg-white p-6"
          >
            <div className="flex items-center gap-2">
              <FolderPlus className="h-4 w-4 text-blue-700" />
              <h2 className="text-base font-bold text-slate-900">Создать новый объект</h2>
            </div>

            {error && (
              <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
                {error}
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-slate-700">
                Название объекта *
              </label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Например: БЦ «Горизонт», ЭОМ и отделка 4–6 эт."
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700">Шифр / код</label>
                <input
                  type="text"
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  placeholder="ГОР-04"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">Налоговая база</label>
                <div className="mt-1 flex items-center gap-2">
                  <select
                    value={taxBasis === 'with_vat_20' ? 'with_vat' : taxBasis}
                    onChange={(e) => setTaxBasis(e.target.value as TaxBasis)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none"
                  >
                    <option value="without_vat">Без НДС</option>
                    <option value="with_vat">С НДС</option>
                  </select>
                  {taxBasis !== 'without_vat' && (
                    <input
                      type="text"
                      value={vatRatePct}
                      onChange={(e) => setVatRatePct(e.target.value)}
                      placeholder="20"
                      aria-label="Ставка НДС, %"
                      className="w-16 shrink-0 rounded-lg border border-slate-300 px-2 py-2 font-mono text-sm text-slate-900 focus:border-blue-600 focus:outline-none"
                    />
                  )}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700">Заказчик</label>
                <input
                  type="text"
                  value={clientName}
                  onChange={(e) => setClientName(e.target.value)}
                  placeholder="ООО «Заказчик»"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">Подрядчик</label>
                <input
                  type="text"
                  value={contractorName}
                  onChange={(e) => setContractorName(e.target.value)}
                  placeholder="ООО «Подрядчик»"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700">Плановый старт</label>
                <input
                  type="date"
                  value={plannedStartDate}
                  onChange={(e) => setPlannedStartDate(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900 focus:border-blue-600 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">
                  Договорное окончание
                </label>
                <input
                  type="date"
                  value={contractualFinishDate}
                  onChange={(e) => setContractualFinishDate(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900 focus:border-blue-600 focus:outline-none"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700">
                  Режим снабжения по умолч.
                </label>
                <select
                  value={defaultSupplyMode}
                  onChange={(e) => setDefaultSupplyMode(e.target.value as SupplyMode)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none"
                >
                  <option value="contractor_supplied">Материалы подрядчика</option>
                  <option value="customer_supplied">Давальческие материалы</option>
                  <option value="mixed">Смешанное снабжение</option>
                  <option value="works_only">Только работы</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">Рабочая неделя</label>
                <select
                  value={workWeekDays}
                  onChange={(e) => setWorkWeekDays(Number(e.target.value) as 5 | 6 | 7)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none"
                >
                  <option value={5}>5 дней (Пн–Пт)</option>
                  <option value={6}>6 дней (Пн–Сб)</option>
                  <option value={7}>7 дней (без выходных)</option>
                </select>
              </div>
            </div>

            <button
              type="submit"
              disabled={isCreating}
              className="w-full rounded-lg bg-blue-700 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-blue-800 disabled:opacity-50"
            >
              {isCreating ? 'Создание…' : 'Создать объект и открыть'}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}

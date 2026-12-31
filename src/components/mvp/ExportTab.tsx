import { useState } from 'react';
import { Download, FileSpreadsheet, FileText, Lock } from 'lucide-react';
import type {
  AggregationLevel,
  BaselineRecord,
  ExportArtifactRecord,
  ExportFormat,
  ExportMode,
  ExportScale,
  PageOrientation,
  PageSize,
  ProjectRecord,
  ScenarioRecord,
} from '../../shared/mvpContracts';
import { downloadProjectExport, MvpApiError, triggerBlobDownload } from '../../api/mvpClient';
import { scheduleExportIssue } from '../../shared/exportAvailability';
import { formatRuDate, formatRuTimestamp, formatRub } from '../../utils/formatters';
import type { ScenarioSaveState } from '../../utils/scenarioSaveQueue';

interface ExportTabProps {
  project: ProjectRecord;
  activeScenario: ScenarioRecord | null;
  activeBaseline: BaselineRecord | null;
  exportsHistory: ExportArtifactRecord[];
  editState: ScenarioSaveState['kind'];
  isCurrentView: () => boolean;
  onRefreshPreview: () => Promise<void>;
  onExportCompleted: () => Promise<void>;
}

export function ExportTab({
  project,
  activeScenario,
  activeBaseline,
  exportsHistory,
  editState,
  isCurrentView,
  onRefreshPreview,
  onExportCompleted,
}: ExportTabProps) {
  const [sourceType, setSourceType] = useState<'baseline' | 'scenario'>(
    activeBaseline ? 'baseline' : 'scenario',
  );
  const [mode, setMode] = useState<ExportMode>('contract');
  const [scale, setScale] = useState<ExportScale>('months');
  const [pageSize, setPageSize] = useState<PageSize>('A3');
  const [orientation, setOrientation] = useState<PageOrientation>('landscape');
  const [aggregationLevel, setAggregationLevel] = useState<AggregationLevel>('section');
  const [includeVolumes, setIncludeVolumes] = useState(true);
  const [includeContractSums, setIncludeContractSums] = useState(false);
  const [includeMilestones, setIncludeMilestones] = useState(true);
  const [contractNumber, setContractNumber] = useState('ДП-2027/01');
  const [appendixTitle, setAppendixTitle] = useState(
    'Приложение №1 к договору — График производства работ (ГПР)',
  );
  const [clientName, setClientName] = useState(project.clientName);
  const [contractorName, setContractorName] = useState(project.contractorName);
  const [notes, setNotes] = useState('');
  const [exportingFormat, setExportingFormat] = useState<ExportFormat | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [conflictId, setConflictId] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const candidate =
    sourceType === 'baseline'
      ? activeBaseline?.snapshot ?? null
      : activeScenario?.latestSnapshot ?? null;
  const previewSnap = candidate?.projectId === project.id &&
    candidate.scenarioId === (sourceType === 'baseline' ? activeBaseline?.scenarioId : activeScenario?.id)
    ? candidate : null;
  const estimate = previewSnap?.normalizedEstimate;
  const frozenEstimate = estimate && estimate.versionId === previewSnap?.estimateVersionId ? estimate : null;
  const missingEstimate = mode === 'normalized_estimate' && previewSnap && !frozenEstimate
    ? sourceType === 'baseline'
      ? 'В этом базовом плане не зафиксированы строки сметы. Для этой выгрузки нужен новый базовый план со связанной сметой.'
      : !previewSnap.estimateVersionId
        ? 'У этого сценария нет связанной сметы. На вкладке «Смета» выберите версию и сформируйте операции.'
        : activeScenario?.isFrozen
          ? 'В этом снимке не зафиксированы строки сметы. Создайте редактируемую копию сценария для новой выгрузки.'
          : 'В этом снимке не зафиксированы строки сметы. Сохраните изменение сценария, чтобы получить новый снимок.'
    : null;
  const conflict = sourceType === 'scenario' && !!conflictId && conflictId === previewSnap?.id;
  const blockedReason = sourceType === 'scenario' && editState === 'pending' ? 'Выгрузка сценария недоступна до завершения пересчёта.' :
    sourceType === 'scenario' && editState === 'error' ? 'Выгрузка сценария недоступна: сначала сохраните изменения.' :
    conflict ? 'Сценарий изменён на сервере. Обновите предпросмотр перед выгрузкой.' :
    missingEstimate ?? (previewSnap && scheduleExportIssue(previewSnap.schedule, mode, scale)?.message);

  const selectSource = (source: 'scenario' | 'baseline') => {
    setSourceType(source);
    setError(null);
    setNotice(null);
  };
  const refreshPreview = async () => {
    setRefreshing(true);
    setError(null);
    try { await onRefreshPreview(); setConflictId(null); }
    catch (err) { setError(err instanceof Error ? err.message : 'Не удалось обновить предпросмотр.'); }
    finally { setRefreshing(false); }
  };

  const isContract = mode === 'contract';
  const pdfAllowed = mode === 'contract' || mode === 'production';

  const handleExport = async (format: ExportFormat) => {
    if (!isCurrentView() || !previewSnap || blockedReason || exportingFormat || refreshing) return;
    setExportingFormat(format);
    setError(null);
    setNotice(null);
    try {
      const res = await downloadProjectExport(project.id, {
        mode,
        format,
        scale,
        pageSize,
        orientation,
        aggregationLevel,
        includeVolumes,
        includeContractSums,
        includeMilestones,
        contractNumber,
        appendixTitle,
        clientName,
        contractorName,
        editionDate: new Date().toISOString().slice(0, 10),
        notes,
        sourceType,
        snapshotId: previewSnap.id,
        ...(sourceType === 'baseline' ? { baselineId: activeBaseline?.id } : { scenarioId: activeScenario?.id }),
      });
      // The server may finish an allowed export for A after the user chose B.
      // Do not download A from a view that no longer owns that action.
      if (!isCurrentView()) return;
      if (res.snapshotId !== previewSnap.id) throw new Error('Выгрузка не соответствует снимку предпросмотра; файл не скачан.');
      triggerBlobDownload(res.blob, res.fileName);
      setNotice(`Файл «${res.fileName}» сформирован из снимка и скачан.`);
      try { await onExportCompleted(); }
      catch { setError('Файл скачан, но журнал выгрузок не удалось обновить.'); }
    } catch (err) {
      if (sourceType === 'scenario' && err instanceof MvpApiError && err.code === 'SNAPSHOT_CONFLICT') {
        setConflictId(previewSnap.id);
      } else {
        setError(err instanceof Error ? err.message : 'Ошибка генерации экспорта.');
      }
    } finally {
      setExportingFormat(null);
    }
  };

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Экспорт ГПР и отчётов (XLSX / PDF)</h1>
        <p className="mt-1 text-sm text-slate-600">
          Единый расчётный снимок для договорного и производственного видов — без перенабора дат и без утечки внутренних ставок.
        </p>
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

      <div className="grid grid-cols-1 gap-8 lg:grid-cols-12">
        {/* Controls */}
        <div className="space-y-5 rounded-xl border border-slate-200 bg-white p-6 lg:col-span-5">
          <div>
            <label className="block text-xs font-semibold text-slate-700">Источник снимка</label>
            <div className="mt-1.5 grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={!activeBaseline}
                onClick={() => selectSource('baseline')}
                className={`rounded-lg border px-3 py-2 text-left text-xs ${
                  sourceType === 'baseline' && activeBaseline
                    ? 'border-blue-600 bg-blue-50/50 font-semibold text-blue-900'
                    : 'border-slate-200 bg-white text-slate-600 disabled:opacity-40'
                }`}
              >
                <div>Базовый план</div>
                <div className="mt-0.5 text-[11px] font-normal">
                  {activeBaseline ? formatRuDate(activeBaseline.snapshot.schedule.workFinishDate) : 'Не утверждён'}
                </div>
              </button>
              <button
                type="button"
                onClick={() => selectSource('scenario')}
                className={`rounded-lg border px-3 py-2 text-left text-xs ${
                  sourceType === 'scenario'
                    ? 'border-blue-600 bg-blue-50/50 font-semibold text-blue-900'
                    : 'border-slate-200 bg-white text-slate-600'
                }`}
              >
                <div>Текущий сценарий</div>
                <div className="mt-0.5 truncate text-[11px] font-normal">
                  {activeScenario?.name ?? '—'}
                </div>
              </button>
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700">Вид документа</label>
            <select
              value={mode}
              onChange={(e) => {
                const next = e.target.value as ExportMode;
                setMode(next);
                if (next === 'contract') setScale('months');
              }}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900"
            >
              <option value="contract">Договорной ГПР (для заказчика, без внутренних затрат)</option>
              <option value="production">Производственный ГПР (операции, бригады, численность)</option>
              <option value="economics">Внутренний экономический отчёт (только XLSX)</option>
              <option value="normalized_estimate">Нормализованная смета с привязками (только XLSX)</option>
            </select>
          </div>

          {isContract && (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 p-3 text-xs text-emerald-900">
              <div className="flex items-start gap-2">
                <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>
                  Договорной режим: внутренний ФОТ, сдельные ставки, закупочные цены, прибыль, маржа и скрытые вкладки физически исключены из файла.
                </span>
              </div>
            </div>
          )}

          {(mode === 'contract' || mode === 'production') && (
            <>
              <div className="grid grid-cols-3 gap-2 text-xs">
                <div>
                  <label className="block font-medium text-slate-700">Масштаб</label>
                  <select
                    value={scale}
                    onChange={(e) => setScale(e.target.value as ExportScale)}
                    className="mt-1 w-full rounded border border-slate-300 bg-white px-2 py-1.5"
                  >
                    <option value="months">Месяцы</option>
                    <option value="weeks">Недели</option>
                    <option value="days">Дни</option>
                  </select>
                </div>
                <div>
                  <label className="block font-medium text-slate-700">Лист</label>
                  <select
                    value={pageSize}
                    onChange={(e) => setPageSize(e.target.value as PageSize)}
                    className="mt-1 w-full rounded border border-slate-300 bg-white px-2 py-1.5"
                  >
                    <option value="A3">A3</option>
                    <option value="A4">A4</option>
                  </select>
                </div>
                <div>
                  <label className="block font-medium text-slate-700">Ориентация</label>
                  <select
                    value={orientation}
                    onChange={(e) => setOrientation(e.target.value as PageOrientation)}
                    className="mt-1 w-full rounded border border-slate-300 bg-white px-2 py-1.5"
                  >
                    <option value="landscape">Альбомная</option>
                    <option value="portrait">Книжная</option>
                  </select>
                </div>
              </div>

              {isContract && (
                <>
                  <div>
                    <label className="block text-xs font-medium text-slate-700">Уровень укрупнения</label>
                    <select
                      value={aggregationLevel}
                      onChange={(e) => setAggregationLevel(e.target.value as AggregationLevel)}
                      className="mt-1 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                    >
                      <option value="section">По разделам (ЭОМ, ОВ/ВК, Отделка)</option>
                      <option value="group">По группам видов работ</option>
                      <option value="operation">По отдельным операциям</option>
                    </select>
                  </div>

                  <div className="space-y-2 text-xs text-slate-700">
                    <label className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={includeVolumes}
                        onChange={(e) => setIncludeVolumes(e.target.checked)}
                      />
                      Показывать объёмы (только при однородных единицах)
                    </label>
                    <label className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={includeContractSums}
                        onChange={(e) => setIncludeContractSums(e.target.checked)}
                      />
                      Показывать договорную стоимость этапов
                    </label>
                    <label className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={includeMilestones}
                        onChange={(e) => setIncludeMilestones(e.target.checked)}
                      />
                      Показывать контрольные вехи поставок и фронтов
                    </label>
                  </div>

                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <div>
                      <label className="block font-medium text-slate-700">Номер договора</label>
                      <input
                        type="text"
                        value={contractNumber}
                        onChange={(e) => setContractNumber(e.target.value)}
                        className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5"
                      />
                    </div>
                    <div>
                      <label className="block font-medium text-slate-700">Заголовок приложения</label>
                      <input
                        type="text"
                        value={appendixTitle}
                        onChange={(e) => setAppendixTitle(e.target.value)}
                        className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5"
                      />
                    </div>
                    <div>
                      <label className="block font-medium text-slate-700">Заказчик</label>
                      <input
                        type="text"
                        value={clientName}
                        onChange={(e) => setClientName(e.target.value)}
                        className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5"
                      />
                    </div>
                    <div>
                      <label className="block font-medium text-slate-700">Подрядчик</label>
                      <input
                        type="text"
                        value={contractorName}
                        onChange={(e) => setContractorName(e.target.value)}
                        className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700">Примечание</label>
                    <input
                      type="text"
                      value={notes}
                      onChange={(e) => setNotes(e.target.value)}
                      placeholder="Необязательное примечание в подвале документа"
                      className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-xs"
                    />
                  </div>
                </>
              )}
            </>
          )}

          {blockedReason && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900" role="status">
              {blockedReason}{' '}
              {conflict && (
                <button type="button" disabled={refreshing} className="font-semibold underline"
                  onClick={() => void refreshPreview()}>{refreshing ? 'Обновление…' : 'Обновить предпросмотр'}</button>
              )}
            </div>
          )}
          <div className="flex flex-wrap gap-3 border-t border-slate-100 pt-4">
            <button
              type="button"
              disabled={exportingFormat !== null || refreshing || !previewSnap || !!blockedReason}
              onClick={() => void handleExport('xlsx')}
              className="inline-flex flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-lg bg-blue-700 px-4 py-2.5 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
            >
              <FileSpreadsheet className="h-4 w-4" />
              {exportingFormat === 'xlsx' ? 'Сборка XLSX…' : 'Скачать XLSX'}
            </button>

            {pdfAllowed && (
              <button
                type="button"
                disabled={exportingFormat !== null || refreshing || !previewSnap || !!blockedReason}
                onClick={() => void handleExport('pdf')}
                className="inline-flex flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-lg bg-slate-900 px-4 py-2.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
              >
                <FileText className="h-4 w-4" />
                {exportingFormat === 'pdf' ? 'Сборка PDF…' : 'Скачать PDF'}
              </button>
            )}
          </div>
        </div>

        {/* Live Preview + History */}
        <div className="space-y-6 lg:col-span-7">
          <div className="rounded-xl border border-slate-200 bg-white p-6">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h2 className="text-base font-bold text-slate-900">Предпросмотр состава выгрузки</h2>
                <div className="text-xs text-slate-500">
                  Снимок: <span className="font-mono">{previewSnap?.id ?? '—'}</span> ·{' '}
                  {sourceType === 'baseline' && activeBaseline
                    ? activeBaseline.snapshot.isComplete ? 'Утверждённый базовый план' : 'Предварительный базовый план (файл будет помечен как проект)'
                    : 'Проект / рабочий сценарий (будет промаркирован как проект)'}
                </div>
              </div>
              <Download className="h-4 w-4 text-slate-400" />
            </div>

            {mode === 'normalized_estimate' && previewSnap ? (
              frozenEstimate ? (
                <div className="mt-4 overflow-x-auto">
                  <p className="mb-2 text-xs text-slate-600">
                    Версия сметы: <strong>{frozenEstimate.label}</strong>. Строк в снимке: {frozenEstimate.lines.length}.
                    {frozenEstimate.lines.length > 20 && ' Здесь показаны первые 20; в XLSX попадут все строки.'}
                  </p>
                  <table className="w-full text-left text-xs" aria-label="Строки сметы из снимка">
                    <thead className="border-b bg-slate-50 text-slate-600"><tr>
                      <th className="px-3 py-2">Лист / строка</th><th className="px-3 py-2">Наименование</th>
                      <th className="px-3 py-2 text-right">Объём</th>
                    </tr></thead>
                    <tbody className="divide-y divide-slate-100">
                      {frozenEstimate.lines.slice(0, 20).map((line, i) => (
                        <tr key={i}>
                          <td className="px-3 py-2">{line.sourceSheet} / {line.sourceRow}</td>
                          <td className="px-3 py-2">{line.description}</td>
                          <td className="whitespace-nowrap px-3 py-2 text-right">{line.quantity ?? '—'} {line.normalizedUnit || line.originalUnit}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : <p className="mt-4 text-xs text-slate-500">Состав сметы для этого снимка недоступен.</p>
            ) : previewSnap ? (
              <div className="mt-4 overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                    <tr>
                      <th className="px-3 py-2">№</th>
                      <th className="px-3 py-2">
                        {isContract ? 'Раздел / Этап' : 'Операция / Фронт'}
                      </th>
                      <th className="px-3 py-2">Начало – Окончание</th>
                      {isContract && includeContractSums && (
                        <th className="px-3 py-2 text-right">Сумма договора</th>
                      )}
                      {!isContract && <th className="px-3 py-2 text-right">Бригады / Чел.</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {isContract && aggregationLevel !== 'operation'
                      ? (aggregationLevel === 'section'
                          ? previewSnap.schedule.sectionRollups
                          : previewSnap.schedule.groupRollups
                        ).map((r, i) => (
                          <tr key={r.key}>
                            <td className="px-3 py-2 font-mono">{i + 1}</td>
                            <td className="px-3 py-2 font-medium text-slate-900">{r.label}</td>
                            <td className="whitespace-nowrap px-3 py-2 font-mono tabular-nums">
                              {formatRuDate(r.startDate)} – {formatRuDate(r.finishDate)}
                            </td>
                            {includeContractSums && (
                              <td className="whitespace-nowrap px-3 py-2 text-right font-mono tabular-nums">
                                {formatRub(r.contractRevenue)}
                              </td>
                            )}
                          </tr>
                        ))
                      : previewSnap.schedule.scheduledOperations.map((op, i) => (
                          <tr key={op.operationId}>
                            <td className="px-3 py-2 font-mono">{i + 1}</td>
                            <td className="px-3 py-2">
                              <div className="font-medium text-slate-900">{op.label}</div>
                              <div className="text-[11px] text-slate-500">
                                {op.section} · {op.frontName}
                              </div>
                            </td>
                            <td className="whitespace-nowrap px-3 py-2 font-mono tabular-nums">
                              {formatRuDate(op.startDate)} – {formatRuDate(op.finishDate)}
                            </td>
                            {isContract && includeContractSums && (
                              <td className="whitespace-nowrap px-3 py-2 text-right font-mono tabular-nums">
                                {formatRub(op.contractRevenue)}
                              </td>
                            )}
                            {!isContract && (
                              <td className="whitespace-nowrap px-3 py-2 text-right font-mono tabular-nums">
                                {op.effectiveCrews} бр. / {op.headcount} чел.
                              </td>
                            )}
                          </tr>
                        ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="mt-4 text-xs text-slate-500">Нет доступного снимка для предпросмотра.</p>
            )}
          </div>

          {/* Export artifacts audit log */}
          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <h2 className="text-sm font-bold text-slate-900">
              Журнал выпущенных экспортов ({exportsHistory.length})
            </h2>
            {exportsHistory.length === 0 ? (
              <p className="mt-2 text-xs text-slate-500">
                После выгрузки XLSX или PDF здесь фиксируются имя файла, снимок и контрольная сумма SHA-256.
              </p>
            ) : (
              <ul className="mt-3 divide-y divide-slate-100 text-xs">
                {exportsHistory.slice(0, 8).map((x) => (
                  <li key={x.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <div>
                      <div className="font-mono font-medium text-slate-900">{x.fileName}</div>
                      <div className="text-[11px] text-slate-500">
                        Снимок {x.snapshotId} · SHA-256 {x.sha256.slice(0, 12)} ·{' '}
                        {x.isBaseline ? 'Базовый план' : 'Сценарий'}
                      </div>
                    </div>
                    <span className="font-mono text-[11px] text-slate-500">
                      {formatRuTimestamp(x.createdAt)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

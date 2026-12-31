import { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookmarkPlus,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  GitCompare,
  Lock,
  Percent,
  Sparkles,
  Upload,
  Zap,
} from 'lucide-react';
import type { SupplyMode, TaxBasis } from '../../shared/contracts';
import type {
  AiClassificationItem,
  AiClassificationResponse,
  AiDependencySuggestion,
  CatalogState,
  ColumnMapping,
  EstimateLine,
  EstimateRowType,
  EstimateVersion,
  ImportProfile,
  OpenRouterPublicSettings,
  ProjectRecord,
  WorkbookPreviewResponse,
} from '../../shared/mvpContracts';
import {
  classifyEstimateVersion,
  confirmEstimateImport,
  confirmEstimateVersion,
  createAdjustedPriceVersion,
  learnCatalogMappings,
  suggestEstimateStructure,
  updateDraftEstimateLines,
  uploadEstimateWorkbook,
} from '../../api/mvpClient';
import {
  formatDecimalString,
  formatRuTimestamp,
  formatRub,
  formatTaxLabel,
} from '../../utils/formatters';

interface EstimateTabProps {
  project: ProjectRecord;
  estimateVersions: EstimateVersion[];
  activeVersionId: string | null;
  catalog: CatalogState;
  importProfiles: ImportProfile[];
  openRouterSettings: OpenRouterPublicSettings;
  onSelectVersion: (versionId: string) => Promise<void>;
  onWorkspaceChanged: () => Promise<void>;
  onGenerateScenarioOps: (
    versionId: string,
    targetTab?: 'operations' | 'overview' | 'schedule',
  ) => Promise<void>;
}

const COLUMN_LABELS: Array<{ key: keyof ColumnMapping; label: string }> = [
  { key: 'code', label: 'Код / №' },
  { key: 'description', label: 'Наименование *' },
  { key: 'unit', label: 'Ед. изм.' },
  { key: 'quantity', label: 'Объём' },
  { key: 'workUnitPrice', label: 'Цена работ' },
  { key: 'materialUnitPrice', label: 'Цена материалов' },
  { key: 'workTotal', label: 'Сумма работ' },
  { key: 'materialTotal', label: 'Сумма материалов' },
  { key: 'combinedTotal', label: 'Общая сумма' },
  { key: 'section', label: 'Раздел' },
  { key: 'front', label: 'Фронт / секция' },
  { key: 'supplyMode', label: 'Режим снабжения' },
];

export function EstimateTab({
  project,
  estimateVersions,
  activeVersionId,
  catalog,
  importProfiles,
  openRouterSettings,
  onSelectVersion,
  onWorkspaceChanged,
  onGenerateScenarioOps,
}: EstimateTabProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [uploading, setUploading] = useState(false);
  const [preview, setPreview] = useState<WorkbookPreviewResponse | null>(null);
  const [selectedSheetName, setSelectedSheetName] = useState<string>('');
  const [mapping, setMapping] = useState<ColumnMapping | null>(null);
  const [headerRowIndex, setHeaderRowIndex] = useState(1);
  const [dataStartRowIndex, setDataStartRowIndex] = useState(2);
  const [includeHiddenRows, setIncludeHiddenRows] = useState(false);
  const [priceVariant, setPriceVariant] = useState<'primary' | 'was' | 'became'>('primary');
  const [importLabel, setImportLabel] = useState('');
  const [importTaxBasis, setImportTaxBasis] = useState<TaxBasis>(project.taxBasis);
  const [importVatRatePct, setImportVatRatePct] = useState<string>(project.vatRatePct ?? '20');
  const [importSupplyMode, setImportSupplyMode] = useState<SupplyMode>(project.defaultSupplyMode);
  const [saveProfileName, setSaveProfileName] = useState('');
  const [confirmingImport, setConfirmingImport] = useState(false);
  const [suggestingStructure, setSuggestingStructure] = useState(false);

  const [search, setSearch] = useState('');
  const [selectedLineIds, setSelectedLineIds] = useState<Set<string>>(new Set());
  const [showPriceAdjuster, setShowPriceAdjuster] = useState(false);
  const [adjMode, setAdjMode] = useState<'target_delta' | 'percent'>('target_delta');
  const [adjValue, setAdjValue] = useState('400000');
  const [adjField, setAdjField] = useState<'work' | 'material' | 'combined' | 'work_and_material'>('work');
  const [adjLabel, setAdjLabel] = useState('Корректировка расценок');
  const [isBusy, setIsBusy] = useState(false);
  const [classification, setClassification] = useState<AiClassificationResponse | null>(null);
  const [reviewItems, setReviewItems] = useState<AiClassificationItem[]>([]);
  const [confirmedItemIds, setConfirmedItemIds] = useState<Set<string>>(new Set());
  const [reviewDeps, setReviewDeps] = useState<AiDependencySuggestion[]>([]);
  const [confirmedDepKeys, setConfirmedDepKeys] = useState<Set<string>>(new Set());
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const activeVersion =
    estimateVersions.find((v) => v.id === activeVersionId) ?? estimateVersions[0] ?? null;

  const activeSheet = useMemo(() => {
    if (!preview) return null;
    return preview.sheets.find((s) => s.name === selectedSheetName) ?? preview.sheets[0] ?? null;
  }, [preview, selectedSheetName]);

  const handleFileSelected = async (file: File) => {
    setUploading(true);
    setError(null);
    setNotice(null);
    try {
      const resp = await uploadEstimateWorkbook(project.id, file);
      setPreview(resp);
      const firstSheet = resp.sheets[0];
      if (firstSheet) {
        setSelectedSheetName(firstSheet.name);
        setMapping(structuredClone(firstSheet.suggestedProfile.columns));
        setHeaderRowIndex(firstSheet.suggestedProfile.headerRowIndex);
        setDataStartRowIndex(firstSheet.suggestedProfile.dataStartRowIndex);
        setIncludeHiddenRows(firstSheet.suggestedProfile.includeHiddenRows);
        setPriceVariant(firstSheet.suggestedProfile.priceVariant);
      }
      setImportLabel(`Импорт ${file.name.replace(/\.(xlsx|xlsm)$/i, '')}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось прочитать Excel-файл.');
    } finally {
      setUploading(false);
    }
  };

  const handleSwitchSheet = (name: string) => {
    setSelectedSheetName(name);
    const sh = preview?.sheets.find((s) => s.name === name);
    if (sh) {
      setMapping(structuredClone(sh.suggestedProfile.columns));
      setHeaderRowIndex(sh.suggestedProfile.headerRowIndex);
      setDataStartRowIndex(sh.suggestedProfile.dataStartRowIndex);
      setPriceVariant(sh.suggestedProfile.priceVariant);
    }
  };

  const handleApplyWasBecame = (variant: 'was' | 'became') => {
    setPriceVariant(variant);
    if (!activeSheet?.wasBecameMapping || !mapping) return;
    const patch = activeSheet.wasBecameMapping[variant];
    setMapping({ ...mapping, ...patch });
  };

  const handleApplySavedProfile = (profileId: string) => {
    const prof = importProfiles.find((p) => p.id === profileId);
    if (!prof) return;
    setHeaderRowIndex(prof.headerRowIndex);
    setDataStartRowIndex(prof.dataStartRowIndex);
    setIncludeHiddenRows(prof.includeHiddenRows);
    setPriceVariant(prof.priceVariant);
    setMapping(structuredClone(prof.columns));
  };

  const handleSuggestStructure = async () => {
    if (!preview || !activeSheet) return;
    setSuggestingStructure(true);
    setError(null);
    setNotice(null);
    try {
      const canUseAi = openRouterSettings.apiKeyConfigured && openRouterSettings.consentGiven;
      const resp = await suggestEstimateStructure(project.id, {
        sourceFileId: preview.sourceFile.id,
        sheetName: activeSheet.name,
        useOpenRouter: canUseAi,
      });
      setHeaderRowIndex(resp.headerRowIndex);
      setDataStartRowIndex(resp.dataStartRowIndex);
      setMapping(structuredClone(resp.columns));
      const warnSuffix = resp.warnings.length > 0 ? ` (${resp.warnings.join('; ')})` : '';
      setNotice(
        resp.usedProvider === 'openrouter'
          ? `Структура таблицы определена через OpenRouter (${resp.model}): заголовок — стр. ${resp.headerRowIndex}, данные — со стр. ${resp.dataStartRowIndex}. Проверьте сопоставление колонок.${warnSuffix}`
          : `Локальный разбор структуры листа завершён: заголовок — стр. ${resp.headerRowIndex}, данные — со стр. ${resp.dataStartRowIndex}.${warnSuffix}`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось определить структуру таблицы.');
    } finally {
      setSuggestingStructure(false);
    }
  };

  const handleConfirmImport = async () => {
    if (!preview || !activeSheet || !mapping) return;
    if (!mapping.description) {
      setError('Укажите колонку «Наименование» перед подтверждением импорта.');
      return;
    }
    setConfirmingImport(true);
    setError(null);
    try {
      const created = await confirmEstimateImport(project.id, {
        sourceFileId: preview.sourceFile.id,
        label: importLabel.trim() || `Версия импорта (${activeSheet.name})`,
        taxBasis: importTaxBasis,
        vatRatePct: importTaxBasis === 'without_vat' ? undefined : importVatRatePct.trim() || '20',
        defaultSupplyMode: importSupplyMode,
        parentVersionId: activeVersion?.id ?? null,
        saveProfileName: saveProfileName.trim() || undefined,
        profile: {
          name: saveProfileName.trim() || activeSheet.name,
          sheetName: activeSheet.name,
          headerRowIndex,
          dataStartRowIndex,
          dataEndRowIndex: null,
          includeHiddenRows,
          priceVariant,
          columns: mapping,
        },
      });
      setPreview(null);
      setNotice(
        `Создана версия сметы v${created.versionNumber} (${created.reconciliation.includedMoneyRows} денежных позиций, ${formatTaxLabel(created.taxBasis, created.vatRatePct)}). Исходный файл защищён (SHA-256: ${preview.sourceFile.sha256.slice(0, 12)}).`,
      );
      // The import transaction already selects the created version. Refresh
      // its originating view; a second PATCH could undo a later selection.
      await onWorkspaceChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка импорта сметы.');
    } finally {
      setConfirmingImport(false);
    }
  };

  const handleUpdateDraftLine = async (
    lineId: string,
    patch: Partial<EstimateLine>,
  ) => {
    if (!activeVersion || activeVersion.status === 'confirmed') return;
    const nextLines = activeVersion.lines.map((l) =>
      l.id === lineId ? { ...l, ...patch, confidence: 'manual' as const } : l,
    );
    try {
      await updateDraftEstimateLines(activeVersion.id, nextLines);
      await onWorkspaceChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка обновления строки.');
    }
  };

  const handleConfirmVersion = async () => {
    if (!activeVersion) return;
    setIsBusy(true);
    setError(null);
    try {
      await confirmEstimateVersion(activeVersion.id);
      setNotice(`Версия v${activeVersion.versionNumber} подтверждена и зафиксирована как неизменяемая.`);
      await onWorkspaceChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка подтверждения версии.');
    } finally {
      setIsBusy(false);
    }
  };

  const depKey = (d: AiDependencySuggestion) =>
    `${d.predecessorWorkTypeCode}=>${d.successorWorkTypeCode}`;

  const openClassificationReview = (resp: AiClassificationResponse) => {
    setClassification(resp);
    setReviewItems(resp.items.map((it) => ({ ...it })));
    // Only pre-check items already confirmed by the local catalog; AI proposals must be explicitly confirmed by the user.
    const preConfirmed = new Set<string>(
      resp.items
        .filter(
          (it) =>
            it.source === 'catalog_rule' &&
            it.confirmationStatus === 'confirmed' &&
            Boolean(it.workTypeCode),
        )
        .map((it) => it.lineId),
    );
    setConfirmedItemIds(preConfirmed);
    const deps = (resp.dependencySuggestions ?? []).map((d) => ({ ...d }));
    setReviewDeps(deps);
    setConfirmedDepKeys(
      new Set<string>(
        deps.filter((d) => d.source === 'catalog_rule').map((d) => depKey(d)),
      ),
    );
  };

  const closeClassificationReview = () => {
    setClassification(null);
    setReviewItems([]);
    setConfirmedItemIds(new Set());
    setReviewDeps([]);
    setConfirmedDepKeys(new Set());
  };

  const updateReviewItem = (lineId: string, patch: Partial<AiClassificationItem>) => {
    setReviewItems((prev) =>
      prev.map((it) => (it.lineId === lineId ? { ...it, ...patch } : it)),
    );
  };

  const toggleConfirmReviewItem = (lineId: string) => {
    setConfirmedItemIds((prev) => {
      const next = new Set(prev);
      if (next.has(lineId)) next.delete(lineId);
      else next.add(lineId);
      return next;
    });
  };

  const toggleConfirmDep = (key: string) => {
    setConfirmedDepKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const handleClassify = async (mode: 'local' | 'openrouter' | 'hybrid') => {
    if (!activeVersion) return;
    setIsBusy(true);
    setError(null);
    setNotice(null);
    try {
      const resp = await classifyEstimateVersion(activeVersion.id, {
        mode,
        useOpenRouter: mode === 'openrouter',
      });
      openClassificationReview(resp);
      const aiProposalsCount = resp.items.filter(
        (it) => it.source === 'openrouter_ai' || it.confirmationStatus === 'unconfirmed_proposal',
      ).length;
      if (resp.usedProvider === 'hybrid') {
        setNotice(
          `Гибридный анализ завершён: всего ${resp.items.length} позиций (подтверждённые из справочника отмечены, ${aiProposalsCount} предложений OpenRouter требуют индивидуальной проверки и подтверждения).`,
        );
      } else if (resp.usedProvider === 'openrouter') {
        setNotice(
          `Полная классификация через OpenRouter (${resp.model}) завершена: ${resp.items.length} позиций. Отредактируйте при необходимости и отметьте подтверждённые позиции перед применением или сохранением в справочник.`,
        );
      } else {
        setNotice(
          `Локальное сопоставление по справочнику завершено: ${resp.items.length} позиций (${resp.unmatchedLineIds.length} не распознаны).`,
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка классификации.');
    } finally {
      setIsBusy(false);
    }
  };

  const handleApplyClassificationToDraft = async () => {
    if (!activeVersion || !classification || activeVersion.status === 'confirmed') return;
    const confirmedList = reviewItems.filter((it) => confirmedItemIds.has(it.lineId));
    if (confirmedList.length === 0) {
      setError('Отметьте галочками хотя бы одну подтверждённую позицию для применения к черновику.');
      return;
    }
    const byId = new Map(confirmedList.map((i) => [i.lineId, i]));
    const nextLines = activeVersion.lines.map((l) => {
      const item = byId.get(l.id);
      if (!item) return l;
      return {
        ...l,
        rowType: item.rowType,
        section: item.section || l.section,
        groupLabel: item.groupLabel,
        workTypeCode: item.workTypeCode,
        confidence: item.source === 'openrouter_ai' ? ('manual' as const) : item.confidence,
      };
    });
    setIsBusy(true);
    setError(null);
    try {
      await updateDraftEstimateLines(activeVersion.id, nextLines);
      closeClassificationReview();
      setNotice(`К черновику сметы применены ${confirmedList.length} подтверждённых позиций.`);
      await onWorkspaceChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось применить классификацию.');
    } finally {
      setIsBusy(false);
    }
  };

  const handleLearnCatalog = async () => {
    if (!activeVersion || !classification) return;
    const lineById = new Map(activeVersion.lines.map((l) => [l.id, l]));
    const mappings = reviewItems
      .filter((it) => confirmedItemIds.has(it.lineId) && (it.workTypeCode || it.proposedWorkType))
      .map((it) => {
        const line = lineById.get(it.lineId);
        return {
          description: line?.description ?? it.groupLabel,
          workTypeCode: it.workTypeCode || null,
          newWorkTypeLabel: it.workTypeCode ? null : it.proposedWorkType ?? it.groupLabel,
          section: it.section || line?.section || 'Общестрой',
          unit: line?.normalizedUnit || line?.originalUnit || 'шт',
          normPerShift: it.proposedNormPerShift?.trim() || null,
          crewSize: it.proposedCrewSize ?? null,
          pieceRate: it.proposedPieceRate?.trim() || null,
          confirmedByUser: true,
        };
      });
    const dependencies = reviewDeps
      .filter((d) => confirmedDepKeys.has(depKey(d)))
      .map((d) => ({
        predecessorWorkTypeCode: d.predecessorWorkTypeCode,
        successorWorkTypeCode: d.successorWorkTypeCode,
        lagDays: d.lagDays,
        lagCalendar: d.lagCalendar,
        rationale: d.rationale,
        confirmedByUser: true,
      }));

    if (mappings.length === 0 && dependencies.length === 0) {
      setError(
        'Отметьте галочками позиции и/или технологические связи, которые вы подтверждаете для записи в справочник.',
      );
      return;
    }
    setIsBusy(true);
    setError(null);
    try {
      const resp = await learnCatalogMappings({
        mappings,
        dependencies,
      });
      setNotice(
        `Подтверждённые данные записаны в справочник: видов работ +${resp.summary.addedWorkTypes}, синонимов +${resp.summary.addedAliases}, норм +${resp.summary.addedNorms}, ставок +${resp.summary.addedRates}, связей +${resp.summary.addedDeps}.`,
      );
      await onWorkspaceChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось сохранить сопоставления в справочник.');
    } finally {
      setIsBusy(false);
    }
  };

  const handleFastTrackCalculate = async () => {
    if (!activeVersion) return;
    setIsBusy(true);
    setError(null);
    setNotice(null);
    try {
      if (activeVersion.status === 'draft') {
        // Hybrid by default: confirmed catalog first, OpenRouter only for unknown/ambiguous lines when configured & consented
        const resp = await classifyEstimateVersion(activeVersion.id, { mode: 'hybrid' });
        const confirmedMatches = resp.items.filter(
          (i) =>
            i.source === 'catalog_rule' &&
            i.confirmationStatus === 'confirmed' &&
            Boolean(i.workTypeCode),
        );
        const byId = new Map(confirmedMatches.map((i) => [i.lineId, i]));
        if (byId.size > 0) {
          const nextLines = activeVersion.lines.map((l) => {
            const item = byId.get(l.id);
            if (!item || !item.workTypeCode) return l;
            return {
              ...l,
              rowType: item.rowType,
              section: item.section || l.section,
              groupLabel: item.groupLabel,
              workTypeCode: item.workTypeCode,
              confidence: item.confidence,
            };
          });
          await updateDraftEstimateLines(activeVersion.id, nextLines);
        }

        const unconfirmedAiProposals = resp.items.filter(
          (i) => i.source === 'openrouter_ai' || i.confirmationStatus === 'unconfirmed_proposal',
        );
        if (unconfirmedAiProposals.length > 0) {
          openClassificationReview(resp);
          await onWorkspaceChanged();
          setNotice(
            `Применены подтверждённые позиции справочника (${byId.size}). Для ${unconfirmedAiProposals.length} неизвестных/неоднозначных позиций получены предложения OpenRouter — отредактируйте и подтвердите нужные строки ниже, затем сформируйте операции.`,
          );
          return;
        }
      }
      await onGenerateScenarioOps(activeVersion.id, 'overview');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка быстрого расчёта объекта.');
    } finally {
      setIsBusy(false);
    }
  };

  const handleAdjustPrices = async () => {
    if (!activeVersion || selectedLineIds.size === 0) {
      setError('Отметьте галочками позиции, к которым нужно применить корректировку цен.');
      return;
    }
    setIsBusy(true);
    setError(null);
    try {
      const created = await createAdjustedPriceVersion(activeVersion.id, {
        label: adjLabel.trim() || `Корректировка от v${activeVersion.versionNumber}`,
        lineIds: Array.from(selectedLineIds),
        mode: adjMode,
        value: adjValue,
        targetField: adjField,
      });
      setShowPriceAdjuster(false);
      setSelectedLineIds(new Set());
      const actualDeltaLabel =
        created.actualContractDelta !== undefined && created.actualContractDelta !== null
          ? ` Фактическая дельта договора: ${formatRub(created.actualContractDelta)}.`
          : '';
      setNotice(
        `Создана новая версия v${created.versionNumber} без изменения v${activeVersion.versionNumber}.${actualDeltaLabel} Остаток округления: ${created.roundingRemainder ?? '0.00'} ₽.`,
      );
      // The price-adjustment transaction also selects its new version.
      await onWorkspaceChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка корректировки расценок.');
    } finally {
      setIsBusy(false);
    }
  };

  const filteredLines = useMemo(() => {
    if (!activeVersion) return [];
    const q = search.trim().toLowerCase();
    if (!q) return activeVersion.lines;
    return activeVersion.lines.filter(
      (l) =>
        l.description.toLowerCase().includes(q) ||
        l.section.toLowerCase().includes(q) ||
        l.code.toLowerCase().includes(q),
    );
  }, [activeVersion, search]);

  const toggleSelectLine = (id: string) => {
    setSelectedLineIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectWorkLinesBySection = (section: string) => {
    if (!activeVersion) return;
    const ids = activeVersion.lines
      .filter((l) => l.section === section && (l.rowType === 'work' || l.rowType === 'combined'))
      .map((l) => l.id);
    setSelectedLineIds(new Set(ids));
  };

  const distinctSections = useMemo(() => {
    if (!activeVersion) return [];
    return Array.from(new Set(activeVersion.lines.map((l) => l.section).filter(Boolean)));
  }, [activeVersion]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Смета и импорт Excel</h1>
          <p className="mt-1 text-sm text-slate-600">
            Импорт .xlsx/.xlsm в режиме чтения, мастер колонок, сверка сумм, версионность и корректировка цен.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <a
            href="/api/v1/mvp/sample-estimate.xlsx"
            download="BuildPlan_Synthetic_Estimate.xlsx"
            className="inline-flex items-center gap-2 whitespace-nowrap rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <Download className="h-3.5 w-3.5" />
            Скачать пример сметы (.xlsx)
          </a>
          <input
            ref={fileInputRef}
            type="file"
            accept=".xlsx,.xlsm"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleFileSelected(f);
              e.target.value = '';
            }}
          />
          <button
            type="button"
            disabled={uploading}
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-2 whitespace-nowrap rounded-lg bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
          >
            <Upload className="h-3.5 w-3.5" />
            {uploading ? 'Чтение книги…' : 'Импортировать Excel (.xlsx/.xlsm)'}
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

      {/* P1 IMPORT WIZARD PANEL */}
      {preview && activeSheet && mapping && (
        <div className="space-y-5 rounded-xl border border-blue-200 bg-white p-6">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-4">
            <div className="flex items-center gap-2.5">
              <FileSpreadsheet className="h-5 w-5 text-blue-700" />
              <div>
                <h2 className="text-base font-bold text-slate-900">
                  Мастер импорта: {preview.sourceFile.originalName}
                </h2>
                <div className="text-xs text-slate-500">
                  SHA-256: <span className="font-mono">{preview.sourceFile.sha256.slice(0, 16)}…</span> ·
                  Исходник сохранён неизменяемой копией · Скрытых строк: {activeSheet.hiddenRowCount} ·
                  Формул без кэша: {activeSheet.missingCachedValueCount}
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setPreview(null)}
              className="text-xs font-medium text-slate-500 hover:text-slate-900"
            >
              Отменить мастер
            </button>
          </div>

          {preview.warnings.length > 0 && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
              {preview.warnings.map((w, i) => (
                <div key={i}>{w}</div>
              ))}
            </div>
          )}

          {/* Sheet, range, profile controls */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <label className="block text-xs font-medium text-slate-700">Лист книги</label>
              <select
                value={activeSheet.name}
                onChange={(e) => handleSwitchSheet(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900"
              >
                {preview.sheets.map((s) => (
                  <option key={s.name} value={s.name}>
                    {s.name} ({s.totalRows} стр.)
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700">Название новой версии</label>
              <input
                type="text"
                value={importLabel}
                onChange={(e) => setImportLabel(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-xs font-medium text-slate-700">Строка заголовка</label>
                <input
                  type="number"
                  min={1}
                  value={headerRowIndex}
                  onChange={(e) => setHeaderRowIndex(Number(e.target.value))}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-2 font-mono text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">Данные со стр.</label>
                <input
                  type="number"
                  min={1}
                  value={dataStartRowIndex}
                  onChange={(e) => setDataStartRowIndex(Number(e.target.value))}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-2 font-mono text-xs"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700">Применить профиль</label>
              <select
                defaultValue=""
                onChange={(e) => handleApplySavedProfile(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900"
              >
                <option value="">Автоопределение</option>
                {importProfiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Was / Became switcher + Hidden rows + Tax basis */}
          <div className="flex flex-wrap items-center gap-4 border-y border-slate-100 py-3 text-xs">
            {activeSheet.hasWasBecameColumns && (
              <div className="flex items-center gap-2">
                <span className="font-semibold text-slate-700">Редакция колонок:</span>
                <div className="inline-flex rounded-lg bg-slate-100 p-0.5">
                  <button
                    type="button"
                    onClick={() => handleApplyWasBecame('was')}
                    className={`rounded-md px-2.5 py-1 font-medium ${
                      priceVariant === 'was' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                    }`}
                  >
                    Было
                  </button>
                  <button
                    type="button"
                    onClick={() => handleApplyWasBecame('became')}
                    className={`rounded-md px-2.5 py-1 font-medium ${
                      priceVariant === 'became' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                    }`}
                  >
                    Стало
                  </button>
                </div>
              </div>
            )}

            <label className="flex items-center gap-2 text-slate-700">
              <input
                type="checkbox"
                checked={includeHiddenRows}
                onChange={(e) => setIncludeHiddenRows(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-slate-300"
              />
              Включить скрытые строки ({activeSheet.hiddenRowCount})
            </label>

            <div className="flex items-center gap-2">
              <span className="text-slate-600">База НДС:</span>
              <select
                value={importTaxBasis === 'with_vat_20' ? 'with_vat' : importTaxBasis}
                onChange={(e) => setImportTaxBasis(e.target.value as TaxBasis)}
                className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
              >
                <option value="without_vat">Без НДС</option>
                <option value="with_vat">С НДС</option>
              </select>
              {importTaxBasis !== 'without_vat' && (
                <div className="flex items-center gap-1">
                  <input
                    type="text"
                    value={importVatRatePct}
                    onChange={(e) => setImportVatRatePct(e.target.value)}
                    className="w-14 rounded border border-slate-300 bg-white px-1.5 py-1 font-mono text-xs"
                    aria-label="Ставка НДС, %"
                  />
                  <span className="text-slate-500">%</span>
                </div>
              )}
            </div>

            <div className="flex items-center gap-2">
              <span className="text-slate-600">Снабжение по умолч.:</span>
              <select
                value={importSupplyMode}
                onChange={(e) => setImportSupplyMode(e.target.value as SupplyMode)}
                className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
              >
                <option value="contractor_supplied">Подрядчик</option>
                <option value="customer_supplied">Давальческие</option>
                <option value="mixed">Смешанное</option>
                <option value="works_only">Только работы</option>
              </select>
            </div>

            <button
              type="button"
              disabled={suggestingStructure}
              onClick={handleSuggestStructure}
              title={
                openRouterSettings.apiKeyConfigured && openRouterSettings.consentGiven
                  ? 'Отправит до 15 обезличенных строк шапки в OpenRouter для определения колонок'
                  : 'Выполнит локальное автоопределение структуры шапки и колонок'
              }
              className="ml-auto inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-blue-300 bg-blue-50 px-3 py-1.5 text-xs font-medium text-blue-800 hover:bg-blue-100 disabled:opacity-50"
            >
              <Sparkles className="h-3.5 w-3.5" />
              {suggestingStructure ? 'Анализ шапки…' : 'Определить структуру (ИИ / Авто)'}
            </button>
          </div>

          {/* Column mapping grid */}
          <div>
            <div className="mb-2 text-xs font-semibold text-slate-700">Сопоставление колонок</div>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
              {COLUMN_LABELS.map(({ key, label }) => (
                <div key={key}>
                  <label className="block text-[11px] font-medium text-slate-600">{label}</label>
                  <select
                    value={mapping[key] ?? ''}
                    onChange={(e) =>
                      setMapping({
                        ...mapping,
                        [key]: e.target.value ? Number(e.target.value) : null,
                      })
                    }
                    className="mt-0.5 w-full rounded border border-slate-300 bg-white px-2 py-1.5 text-xs text-slate-900"
                  >
                    <option value="">— Не выбрано —</option>
                    {activeSheet.headersPreview.map((hdr, idx) => (
                      <option key={idx} value={idx + 1}>
                        Кол. {idx + 1}: {hdr.slice(0, 34)}
                      </option>
                    ))}
                  </select>
                </div>
              ))}
            </div>
          </div>

          {/* Raw preview table */}
          <div className="max-h-56 overflow-auto rounded-lg border border-slate-200">
            <table className="w-full text-left text-[11px]">
              <thead className="sticky top-0 bg-slate-100 text-slate-600">
                <tr>
                  <th className="px-2 py-1.5 font-mono">Стр.</th>
                  {activeSheet.headersPreview.map((h, i) => (
                    <th key={i} className="whitespace-nowrap px-2 py-1.5">
                      [{i + 1}] {h.slice(0, 22)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {activeSheet.rows.slice(0, 20).map((row) => (
                  <tr
                    key={row.rowNumber}
                    className={
                      row.isHidden
                        ? 'bg-amber-50/60 text-slate-400'
                        : row.rowNumber < dataStartRowIndex
                          ? 'bg-slate-50 font-medium text-slate-700'
                          : 'text-slate-800'
                    }
                  >
                    <td className="px-2 py-1 font-mono text-slate-500">
                      {row.rowNumber}
                      {row.isHidden ? ' (скр)' : ''}
                    </td>
                    {row.values.map((v, idx) => (
                      <td key={idx} className="max-w-[180px] truncate px-2 py-1">
                        {v ?? ''}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
            <input
              type="text"
              value={saveProfileName}
              onChange={(e) => setSaveProfileName(e.target.value)}
              placeholder="Сохранить профиль колонок как… (необязательно)"
              className="w-72 rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900"
            />
            <button
              type="button"
              disabled={confirmingImport}
              onClick={handleConfirmImport}
              className="rounded-lg bg-blue-700 px-5 py-2 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
            >
              {confirmingImport ? 'Импорт и сверка…' : 'Подтвердить импорт и создать версию сметы'}
            </button>
          </div>
        </div>
      )}

      {/* VERSION SWITCHER & ACTIONS */}
      {estimateVersions.length > 0 && activeVersion && (
        <div className="space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-200 bg-white p-4">
            <div className="flex flex-wrap items-center gap-3">
              <label className="text-xs font-semibold text-slate-600">Версия сметы:</label>
              <select
                value={activeVersion.id}
                onChange={(e) => {
                  void onSelectVersion(e.target.value).catch(err =>
                    setError(err instanceof Error ? err.message : 'Не удалось выбрать версию сметы.'));
                  setSelectedLineIds(new Set());
                  setClassification(null);
                }}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-900"
              >
                {estimateVersions.map((v) => (
                  <option key={v.id} value={v.id}>
                    v{v.versionNumber} — {v.label} ({v.status === 'confirmed' ? 'подтверждена' : 'черновик'})
                  </option>
                ))}
              </select>
              <span className="text-xs text-slate-500">
                {formatRuTimestamp(activeVersion.createdAt)} ·{' '}
                {activeVersion.status === 'confirmed' ? (
                  <span className="inline-flex items-center gap-1 font-medium text-emerald-700">
                    <Lock className="h-3 w-3" /> Неизменяемая версия
                  </span>
                ) : (
                  <span className="font-medium text-amber-700">Черновик (доступен для правок)</span>
                )}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {activeVersion.status === 'draft' && (
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={handleConfirmVersion}
                  className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg bg-emerald-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-800"
                >
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  Утвердить версию
                </button>
              )}
              <button
                type="button"
                disabled={isBusy}
                onClick={() => handleClassify('local')}
                className="whitespace-nowrap rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Локально (справочник)
              </button>
              <button
                type="button"
                disabled={isBusy}
                onClick={() => handleClassify('openrouter')}
                title={
                  openRouterSettings.apiKeyConfigured
                    ? 'Полная классификация всех строк через OpenRouter'
                    : 'Требуется OPENROUTER_API_KEY и согласие в Настройках'
                }
                className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                <Sparkles className="h-3.5 w-3.5 text-blue-700" />
                Полный ИИ (OpenRouter)
              </button>
              <button
                type="button"
                onClick={() => setShowPriceAdjuster((v) => !v)}
                className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                <Percent className="h-3.5 w-3.5" />
                Корректировка цен (новая версия)
              </button>
              <button
                type="button"
                disabled={isBusy}
                onClick={handleFastTrackCalculate}
                title="Сначала применяет подтверждённый справочник; для неизвестных и неоднозначных позиций предлагает OpenRouter (при настроенном ключе и согласии)"
                className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg bg-blue-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
              >
                <Zap className="h-3.5 w-3.5" />
                Сопоставить и рассчитать
              </button>
              <button
                type="button"
                disabled={isBusy}
                onClick={async () => {
                  try { await onGenerateScenarioOps(activeVersion.id, 'operations'); }
                  catch (err) { setError(err instanceof Error ? err.message : 'Не удалось сформировать операции.'); }
                }}
                className="whitespace-nowrap rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
              >
                Сформировать операции в сценарии
              </button>
            </div>
          </div>

          {/* RECONCILIATION SUMMARY */}
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-5">
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs text-slate-500">Договорной итог сметы</div>
              <div className="mt-1 font-mono text-lg font-bold tabular-nums text-slate-900">
                {formatRub(activeVersion.reconciliation.computedContractTotal)}
              </div>
              <div className="mt-1 text-[11px] text-slate-500">
                Строк в расчёте: {activeVersion.reconciliation.includedMoneyRows}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs text-slate-500">Работы</div>
              <div className="mt-1 font-mono text-lg font-bold tabular-nums text-slate-900">
                {formatRub(activeVersion.reconciliation.computedWorkTotal)}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs text-slate-500">Материалы подрядчика</div>
              <div className="mt-1 font-mono text-lg font-bold tabular-nums text-slate-900">
                {formatRub(activeVersion.reconciliation.computedMaterialTotal)}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs text-slate-500">Давальческие (информ.)</div>
              <div className="mt-1 font-mono text-lg font-bold tabular-nums text-slate-700">
                {formatRub(activeVersion.reconciliation.customerSuppliedInfoTotal)}
              </div>
              <div className="mt-1 text-[11px] text-slate-500">Не входят в выручку</div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs text-slate-500">Сверка и расхождения</div>
              <div className="mt-1 font-mono text-lg font-bold tabular-nums text-slate-900">
                {activeVersion.reconciliation.mismatchCount} расх. ·{' '}
                {activeVersion.reconciliation.missingCachedCount} б/кэша
              </div>
              <div className="mt-1 text-[11px] text-slate-500">
                Итоговых строк (исключены): {activeVersion.reconciliation.subtotalRowsCount}
              </div>
            </div>
          </div>

          {/* VERSION DIFF BANNER (I06) */}
          {activeVersion.diffFromParent && (
            <div className="rounded-xl border border-slate-200 bg-white p-4 text-xs">
              <div className="flex items-center gap-2 font-bold text-slate-900">
                <GitCompare className="h-4 w-4 text-blue-700" />
                Сравнение с предыдущей версией
              </div>
              <div className="mt-2 flex flex-wrap gap-4 text-slate-700">
                <span>Добавлено: {activeVersion.diffFromParent.addedKeys.length}</span>
                <span>Удалено: {activeVersion.diffFromParent.removedKeys.length}</span>
                <span>Изменено по сумме/объёму: {activeVersion.diffFromParent.changedLines.length}</span>
                {activeVersion.diffFromParent.ambiguousMatches.length > 0 && (
                  <span className="font-semibold text-amber-700">
                    Неоднозначных совпадений (требуют проверки):{' '}
                    {activeVersion.diffFromParent.ambiguousMatches.length}
                  </span>
                )}
              </div>
              {activeVersion.diffFromParent.changedLines.length > 0 && (
                <ul className="mt-2 space-y-1 text-slate-600">
                  {activeVersion.diffFromParent.changedLines.slice(0, 5).map((c) => (
                    <li key={c.logicalLineKey} className="font-mono">
                      {c.description.slice(0, 60)}: {c.oldTotal} ₽ → {c.newTotal} ₽
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {/* CLASSIFICATION REVIEW PANEL */}
          {classification && (
            <div className="space-y-3 rounded-xl border border-blue-200 bg-blue-50/40 p-4 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="font-bold text-slate-900">
                    Проверка и подтверждение сопоставлений ({reviewItems.length} строк ·{' '}
                    {classification.usedProvider === 'hybrid'
                      ? 'Гибрид: справочник + OpenRouter'
                      : classification.usedProvider === 'openrouter'
                        ? `OpenRouter AI (${classification.model ?? ''})`
                        : 'Локальный справочник'}
                    )
                  </div>
                  <div className="mt-0.5 text-[11px] text-slate-600">
                    Подтверждено пользователем: <strong>{confirmedItemIds.size}</strong> из {reviewItems.length} позиций ·{' '}
                    связей: <strong>{confirmedDepKeys.size}</strong> из {reviewDeps.length}. Неподтверждённые предложения ИИ не записываются в справочник.
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => setConfirmedItemIds(new Set(reviewItems.map((it) => it.lineId)))}
                    className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] text-slate-700 hover:bg-slate-50"
                  >
                    Отметить все
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmedItemIds(new Set())}
                    className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] text-slate-700 hover:bg-slate-50"
                  >
                    Снять все
                  </button>
                  {activeVersion.status === 'draft' && (
                    <button
                      type="button"
                      disabled={isBusy || confirmedItemIds.size === 0}
                      onClick={handleApplyClassificationToDraft}
                      className="rounded-lg bg-blue-700 px-3 py-1.5 font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
                    >
                      Применить подтверждённые к черновику ({confirmedItemIds.size})
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={isBusy || (confirmedItemIds.size === 0 && confirmedDepKeys.size === 0)}
                    onClick={handleLearnCatalog}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-white px-3 py-1.5 font-medium text-emerald-800 hover:bg-emerald-50 disabled:opacity-50"
                  >
                    <BookmarkPlus className="h-3.5 w-3.5" />
                    Сохранить подтверждённые в справочник
                  </button>
                  <button
                    type="button"
                    onClick={closeClassificationReview}
                    className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-slate-700"
                  >
                    Закрыть
                  </button>
                </div>
              </div>
              {classification.warnings.length > 0 && (
                <div className="text-amber-800">{classification.warnings.join(' · ')}</div>
              )}
              {reviewDeps.length > 0 && (
                <div className="space-y-1.5 rounded-md border border-blue-200 bg-white px-3 py-2 text-[11px] text-slate-700">
                  <div className="font-semibold text-slate-900">
                    Предложенные технологические зависимости (отметьте для записи в справочник):
                  </div>
                  <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                    {reviewDeps.map((d, idx) => {
                      const key = depKey(d);
                      return (
                        <label
                          key={`${key}-${idx}`}
                          className="flex items-center justify-between gap-2 rounded border border-slate-100 bg-slate-50/70 px-2 py-1"
                        >
                          <span className="flex items-center gap-1.5">
                            <input
                              type="checkbox"
                              checked={confirmedDepKeys.has(key)}
                              onChange={() => toggleConfirmDep(key)}
                              className="h-3.5 w-3.5 rounded border-slate-300"
                            />
                            <span className="font-mono font-medium text-slate-900">
                              {d.predecessorWorkTypeCode} → {d.successorWorkTypeCode}
                            </span>
                            <span className="text-slate-500">
                              ({d.source === 'openrouter_ai' ? 'ИИ' : 'каталог'})
                            </span>
                          </span>
                          <span className="flex items-center gap-1">
                            <span className="text-slate-500">Лаг:</span>
                            <input
                              type="number"
                              min={0}
                              max={60}
                              value={d.lagDays}
                              onChange={(e) =>
                                setReviewDeps((prev) =>
                                  prev.map((item, i) =>
                                    i === idx ? { ...item, lagDays: Math.max(0, Number(e.target.value) || 0) } : item,
                                  ),
                                )
                              }
                              className="w-12 rounded border border-slate-300 bg-white px-1 py-0.5 font-mono text-[11px]"
                            />
                            <span className="text-slate-500">дн.</span>
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}
              <div className="max-h-72 overflow-auto rounded-lg border border-slate-200 bg-white">
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 bg-slate-50 text-slate-600">
                    <tr>
                      <th className="w-10 px-2 py-1.5 text-center">Подтв.</th>
                      <th className="px-2 py-1.5">Позиция / Источник</th>
                      <th className="px-2 py-1.5">Вид работ (код / новый)</th>
                      <th className="px-2 py-1.5">Норма/см</th>
                      <th className="px-2 py-1.5">Чел.</th>
                      <th className="px-2 py-1.5">Ставка ₽</th>
                      <th className="px-2 py-1.5">Обоснование</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {reviewItems.map((it) => {
                      const srcLine = activeVersion.lines.find((l) => l.id === it.lineId);
                      const isConfirmed = confirmedItemIds.has(it.lineId);
                      const isAiProposal =
                        it.source === 'openrouter_ai' || it.confirmationStatus === 'unconfirmed_proposal';
                      return (
                        <tr key={it.lineId} className={isConfirmed ? 'bg-emerald-50/30' : ''}>
                          <td className="px-2 py-1.5 text-center">
                            <input
                              type="checkbox"
                              checked={isConfirmed}
                              onChange={() => toggleConfirmReviewItem(it.lineId)}
                              aria-label={`Подтвердить ${srcLine?.description ?? it.groupLabel}`}
                              className="h-3.5 w-3.5 rounded border-slate-300"
                            />
                          </td>
                          <td className="max-w-[220px] px-2 py-1.5">
                            <div className="truncate font-medium text-slate-900" title={srcLine?.description ?? it.groupLabel}>
                              {srcLine?.description ?? it.groupLabel}
                            </div>
                            <div className="text-[10px] text-slate-500">
                              {srcLine?.normalizedUnit || srcLine?.originalUnit || '—'} ·{' '}
                              {isAiProposal ? (
                                <span className="font-semibold text-amber-700">ИИ (не подтв.)</span>
                              ) : (
                                <span className="font-medium text-emerald-700">Справочник</span>
                              )}
                            </div>
                          </td>
                          <td className="px-2 py-1.5">
                            <select
                              value={it.workTypeCode ?? ''}
                              onChange={(e) =>
                                updateReviewItem(it.lineId, {
                                  workTypeCode: e.target.value || null,
                                })
                              }
                              className="w-36 rounded border border-slate-300 bg-white px-1.5 py-0.5 text-[11px]"
                            >
                              <option value="">— Новый / не задан —</option>
                              {catalog.workTypes.map((wt) => (
                                <option key={wt.id} value={wt.code}>
                                  {wt.code} ({wt.baseUnit})
                                </option>
                              ))}
                            </select>
                            {!it.workTypeCode && (
                              <input
                                type="text"
                                value={it.proposedWorkType ?? ''}
                                onChange={(e) =>
                                  updateReviewItem(it.lineId, {
                                    proposedWorkType: e.target.value || null,
                                  })
                                }
                                placeholder="Название нового вида…"
                                className="mt-1 block w-36 rounded border border-slate-300 px-1.5 py-0.5 text-[11px]"
                              />
                            )}
                          </td>
                          <td className="px-2 py-1.5">
                            <input
                              type="text"
                              value={it.proposedNormPerShift ?? ''}
                              onChange={(e) =>
                                updateReviewItem(it.lineId, {
                                  proposedNormPerShift: e.target.value || null,
                                })
                              }
                              placeholder="—"
                              className="w-16 rounded border border-slate-300 px-1.5 py-0.5 font-mono text-[11px]"
                            />
                          </td>
                          <td className="px-2 py-1.5">
                            <input
                              type="number"
                              min={1}
                              max={30}
                              value={it.proposedCrewSize ?? ''}
                              onChange={(e) =>
                                updateReviewItem(it.lineId, {
                                  proposedCrewSize: e.target.value ? Number(e.target.value) : null,
                                })
                              }
                              placeholder="—"
                              className="w-12 rounded border border-slate-300 px-1.5 py-0.5 font-mono text-[11px]"
                            />
                          </td>
                          <td className="px-2 py-1.5">
                            <input
                              type="text"
                              value={it.proposedPieceRate ?? ''}
                              onChange={(e) =>
                                updateReviewItem(it.lineId, {
                                  proposedPieceRate: e.target.value || null,
                                })
                              }
                              placeholder="—"
                              className="w-20 rounded border border-slate-300 px-1.5 py-0.5 font-mono text-[11px]"
                            />
                          </td>
                          <td className="max-w-[200px] px-2 py-1.5 text-[11px] text-slate-600">
                            {it.rationale}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* C10 PRICE ADJUSTER PANEL */}
          {showPriceAdjuster && (
            <div className="rounded-xl border border-slate-300 bg-white p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">
                    Корректировка расценок с созданием новой версии сметы (C10)
                  </h3>
                  <p className="text-xs text-slate-500">
                    Изменяются только отмеченные строки и выбранное поле; материалы и остальные позиции остаются нетронутыми.
                  </p>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {distinctSections.map((sec) => (
                    <button
                      key={sec}
                      type="button"
                      onClick={() => selectWorkLinesBySection(sec)}
                      className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
                    >
                      Выбрать работы: {sec}
                    </button>
                  ))}
                </div>
              </div>

              <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
                <div>
                  <label className="block text-xs font-medium text-slate-700">Название версии</label>
                  <input
                    type="text"
                    value={adjLabel}
                    onChange={(e) => setAdjLabel(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700">Режим</label>
                  <select
                    value={adjMode}
                    onChange={(e) => setAdjMode(e.target.value as 'target_delta' | 'percent')}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs"
                  >
                    <option value="target_delta">Целевая дельта, ₽</option>
                    <option value="percent">Процент, %</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    {adjMode === 'target_delta' ? 'Сумма изменения, ₽' : 'Изменение, %'}
                  </label>
                  <input
                    type="text"
                    value={adjValue}
                    onChange={(e) => setAdjValue(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700">Поле корректировки</label>
                  <select
                    value={adjField}
                    onChange={(e) =>
                      setAdjField(
                        e.target.value as 'work' | 'material' | 'combined' | 'work_and_material',
                      )
                    }
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs"
                  >
                    <option value="work">Только работы (обновит «Всего»)</option>
                    <option value="material">Только материалы (обновит «Всего»)</option>
                    <option value="work_and_material">Работы + материалы (пропорционально)</option>
                    <option value="combined">Комплексная сумма (без раздельных колонок)</option>
                  </select>
                </div>
                <div className="flex items-end">
                  <button
                    type="button"
                    disabled={isBusy || selectedLineIds.size === 0}
                    onClick={handleAdjustPrices}
                    className="w-full rounded-lg bg-blue-700 px-4 py-1.5 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
                  >
                    Применить ({selectedLineIds.size} поз.)
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* ESTIMATE LINES TABLE */}
          <div className="rounded-xl border border-slate-200 bg-white">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-3">
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Поиск по коду, разделу или наименованию…"
                className="w-full max-w-sm rounded-lg border border-slate-300 px-3 py-1.5 text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
              />
              <div className="text-xs text-slate-500">
                Показано {filteredLines.length} из {activeVersion.lines.length} строк · Выбрано:{' '}
                {selectedLineIds.size}
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                  <tr>
                    <th className="w-8 px-3 py-2.5"></th>
                    <th className="px-3 py-2.5">Стр. / Код</th>
                    <th className="px-3 py-2.5">Раздел / Тип</th>
                    <th className="px-3 py-2.5">Наименование</th>
                    <th className="px-3 py-2.5">Вид работ (каталог)</th>
                    <th className="px-3 py-2.5 text-right">Объём</th>
                    <th className="px-3 py-2.5 text-right">Работы, ₽</th>
                    <th className="px-3 py-2.5 text-right">Материалы, ₽</th>
                    <th className="px-3 py-2.5">Снабжение</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredLines.map((line) => {
                    const isDraft = activeVersion.status === 'draft';
                    const isExcluded =
                      line.rowType === 'subtotal' ||
                      line.rowType === 'section' ||
                      line.rowType === 'note' ||
                      line.rowType === 'ignored';
                    return (
                      <tr
                        key={line.id}
                        className={isExcluded ? 'bg-slate-50/80 text-slate-500' : 'hover:bg-slate-50'}
                      >
                        <td className="px-3 py-2">
                          {!isExcluded && (
                            <input
                              type="checkbox"
                              checked={selectedLineIds.has(line.id)}
                              onChange={() => toggleSelectLine(line.id)}
                              className="h-3.5 w-3.5 rounded border-slate-300"
                            />
                          )}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 font-mono text-[11px] text-slate-500">
                          #{line.sourceRow} {line.code}
                        </td>
                        <td className="px-3 py-2">
                          <div className="font-medium text-slate-800">{line.section}</div>
                          {isDraft ? (
                            <select
                              value={line.rowType}
                              onChange={(e) =>
                                void handleUpdateDraftLine(line.id, {
                                  rowType: e.target.value as EstimateRowType,
                                })
                              }
                              className="mt-0.5 rounded border border-slate-200 bg-white px-1 py-0.5 text-[11px]"
                            >
                              <option value="work">работа</option>
                              <option value="material">материал</option>
                              <option value="combined">комплекс</option>
                              <option value="subtotal">итог (искл.)</option>
                              <option value="section">раздел</option>
                              <option value="ignored">исключена</option>
                            </select>
                          ) : (
                            <div className="text-[11px] text-slate-500">{line.rowType}</div>
                          )}
                        </td>
                        <td className="max-w-xs px-3 py-2">
                          <div className="font-medium text-slate-900">{line.description}</div>
                          {(line.mismatchWarning || line.missingCachedValue) && (
                            <div className="mt-1 flex items-center gap-1 text-[11px] text-amber-700">
                              <AlertTriangle className="h-3 w-3 shrink-0" />
                              <span>
                                {line.missingCachedValue
                                  ? 'Формула без сохранённого результата'
                                  : line.mismatchWarning}
                              </span>
                            </div>
                          )}
                        </td>
                        <td className="px-3 py-2">
                          {isDraft && !isExcluded ? (
                            <select
                              value={line.workTypeCode ?? ''}
                              onChange={(e) =>
                                void handleUpdateDraftLine(line.id, {
                                  workTypeCode: e.target.value || null,
                                })
                              }
                              className="w-40 rounded border border-slate-200 bg-white px-1.5 py-1 text-[11px]"
                            >
                              <option value="">— Не сопоставлен —</option>
                              {catalog.workTypes.map((wt) => (
                                <option key={wt.id} value={wt.code}>
                                  {wt.code} ({wt.baseUnit})
                                </option>
                              ))}
                            </select>
                          ) : (
                            <span className="font-mono text-[11px] text-slate-600">
                              {line.workTypeCode ?? '—'}
                            </span>
                          )}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 text-right font-mono tabular-nums text-slate-800">
                          {line.quantity ? `${formatDecimalString(line.quantity)} ${line.normalizedUnit}` : '—'}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 text-right font-mono tabular-nums text-slate-900">
                          {line.workTotal ? formatRub(line.workTotal) : '—'}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 text-right font-mono tabular-nums text-slate-700">
                          {line.materialTotal ? formatRub(line.materialTotal) : '—'}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 text-[11px] text-slate-600">
                          {isDraft && !isExcluded ? (
                            <select
                              value={line.supplyMode}
                              onChange={(e) =>
                                void handleUpdateDraftLine(line.id, {
                                  supplyMode: e.target.value as SupplyMode,
                                })
                              }
                              className="rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[11px]"
                            >
                              <option value="contractor_supplied">Подрядчик</option>
                              <option value="customer_supplied">Давальческий</option>
                              <option value="mixed">Смешанное</option>
                              <option value="works_only">Только работы</option>
                            </select>
                          ) : line.supplyMode === 'customer_supplied' ? (
                            'Давальческий'
                          ) : line.supplyMode === 'mixed' ? (
                            'Смешанное'
                          ) : line.supplyMode === 'works_only' ? (
                            'Только работы'
                          ) : (
                            'Подрядчик'
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {estimateVersions.length === 0 && !preview && (
        <div className="rounded-xl border border-slate-200 bg-white p-10 text-center">
          <p className="text-sm font-medium text-slate-800">Смета ещё не загружена для этого объекта.</p>
          <p className="mt-1 text-xs text-slate-500">
            Загрузите собственный файл .xlsx/.xlsm или скачайте синтетический пример кнопкой сверху.
          </p>
        </div>
      )}
    </div>
  );
}

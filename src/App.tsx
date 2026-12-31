import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  BarChart3,
  BookOpen,
  CalendarRange,
  Download,
  FileSpreadsheet,
  FolderKanban,
  LayoutDashboard,
  Settings,
  Wrench,
} from 'lucide-react';
import type {
  CatalogState,
  ImportProfile,
  OpenRouterPublicSettings,
  ProjectRecord,
  ProjectWorkspaceResponse,
  ScenarioRecord,
} from './shared/mvpContracts';
import {
  approveProjectBaseline,
  createProject,
  createScenario,
  deleteScenario,
  workspaceChangeChannel,
  type WorkspaceChange,
  fetchMvpBootstrap,
  fetchProjectWorkspace,
  freezeScenario,
  generateScenarioFromEstimate,
  patchProject,
  rememberOpenedProject,
  saveCatalog,
  saveOpenRouterSettings,
  updateScenario,
} from './api/mvpClient';
import { CatalogTab } from './components/mvp/CatalogTab';
import { EconomicsScenariosTab, type ExplorerCheck } from './components/mvp/EconomicsScenariosTab';
import { EstimateTab } from './components/mvp/EstimateTab';
import { ExportTab } from './components/mvp/ExportTab';
import { OperationsTab } from './components/mvp/OperationsTab';
import { OverviewTab } from './components/mvp/OverviewTab';
import { ProjectsTab } from './components/mvp/ProjectsTab';
import { ScheduleTab } from './components/mvp/ScheduleTab';
import { SettingsTab } from './components/mvp/SettingsTab';
import { ScenarioSaveQueue, type ScenarioSaveState } from './utils/scenarioSaveQueue';
import { estimateLinesRevision, variantEstimateIsCurrent } from './shared/variantEstimateRevision';

type NavTab =
  | 'overview'
  | 'projects'
  | 'estimate'
  | 'operations'
  | 'catalog'
  | 'schedule'
  | 'economics'
  | 'export'
  | 'settings';

const NAV_ITEMS: Array<{ id: NavTab; label: string; icon: typeof LayoutDashboard }> = [
  { id: 'overview', label: 'Обзор', icon: LayoutDashboard },
  { id: 'projects', label: 'Объекты', icon: FolderKanban },
  { id: 'estimate', label: 'Смета', icon: FileSpreadsheet },
  { id: 'operations', label: 'Работы', icon: Wrench },
  { id: 'catalog', label: 'Ресурсы и нормы', icon: BookOpen },
  { id: 'schedule', label: 'График и люди', icon: CalendarRange },
  { id: 'economics', label: 'Экономика и сценарии', icon: BarChart3 },
  { id: 'export', label: 'Экспорт ГПР', icon: Download },
  { id: 'settings', label: 'Настройки', icon: Settings },
];

export default function App() {
  const [activeTab, setActiveTab] = useState<NavTab>('overview');
  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [loadedWorkspace, setWorkspace] = useState<ProjectWorkspaceResponse | null>(null);
  // The selector is the authority for what can be displayed or exported.
  const workspace = loadedWorkspace?.project.id === activeProjectId ? loadedWorkspace : null;
  const [catalog, setCatalog] = useState<CatalogState | null>(null);
  const [importProfiles, setImportProfiles] = useState<ImportProfile[]>([]);
  const [openRouterSettings, setOpenRouterSettings] = useState<OpenRouterPublicSettings | null>(null);
  const [engineVersion, setEngineVersion] = useState('');
  const [storageMode, setStorageMode] = useState<'sqlite' | 'file' | 'memory'>('sqlite');
  const [runtimeEnvironment, setRuntimeEnvironment] = useState<'local' | 'cloud_preview'>('local');

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [revisionCheck, setRevisionCheck] = useState<{
    projectId: string; scenarioId: string; status: ExplorerCheck;
  } | null>(null);
  const [saveState, setSaveState] = useState<ScenarioSaveState>({ kind: 'ready' });
  const [savedRevision, setSavedRevision] = useState<string | null>(null);
  const [transitionMessage, setTransitionMessage] = useState<string | null>(null);
  const transition = useRef(false);
  const view = useRef(0);
  const selectedProject = useRef<string | null>(null);
  const selectProjectId = useCallback((id: string | null) => {
    selectedProject.current = id;
    setActiveProjectId(id);
  }, []);
  const ownsView = useCallback((id: string, generation: number) =>
    selectedProject.current === id && view.current === generation, []);
  const read = useRef<AbortController | null>(null);
  const acknowledged = useRef(0);
  const freshnessSignal = useRef(0);
  const selectionWrite = useRef<Promise<void>>(Promise.resolve());
  const projectSelectionWrite = useRef<Promise<void>>(Promise.resolve());
  const rememberSelection = (projectId: string, generation: number) => {
    // Serialize writes, rather than aborting an HTTP request that the server
    // may already have accepted. A queued obsolete selection is skipped.
    const next = projectSelectionWrite.current.then(async () => {
      if (ownsView(projectId, generation)) await rememberOpenedProject(projectId);
    });
    projectSelectionWrite.current = next.catch(() => {});
    return next;
  };
  const [writer] = useState(() => new ScenarioSaveQueue(updateScenario, setSaveState, (saved) => {
    ++acknowledged.current;
    setSavedRevision(saved.latestSnapshot?.id ?? null);
    setWorkspace(prev => prev?.project.id === saved.projectId
      ? { ...prev, scenarios: prev.scenarios.map(s => s.id === saved.id ? saved : s) }
      : prev);
  }));
  const changeView = useCallback(() => {
    ++view.current;
    read.current?.abort();
    writer.cancel();
    setSavedRevision(null);
    return view.current;
  }, [writer]);

  const loadWorkspace = useCallback(async (projectId: string, generation: number, keepEditor?: string) => {
    if (!ownsView(projectId, generation)) return false;
    read.current?.abort();
    const controller = new AbortController();
    read.current = controller;
    for (;;) {
      const revision = acknowledged.current;
      const signalAtStart = freshnessSignal.current;
      try {
        const ws = await fetchProjectWorkspace(projectId, controller.signal);
        if (controller.signal.aborted || !ownsView(projectId, generation)) return false;
        // A read already in flight cannot acknowledge a later revision hint.
        // The transition owns this read: keep its editor locked and read again.
        if (signalAtStart !== freshnessSignal.current) continue;
        if (ws.project.id !== projectId) throw new Error('Получены данные другого объекта. Откройте выбранный объект ещё раз.');
        // Never restore data read before a local save. A background probe still
        // owes the editor a verified answer, so retry against the saved revision.
        if (revision !== acknowledged.current) {
          if (keepEditor) continue;
          return false;
        }
        // A probe is not a navigation: another tab's project-wide selector must
        // not discard a draft in this window while its scenario still exists.
        setWorkspace(keepEditor && ws.project.activeScenarioId !== keepEditor && ws.scenarios.some(s => s.id === keepEditor)
          ? { ...ws, project: { ...ws.project, activeScenarioId: keepEditor } } : ws);
        setRevisionCheck(null);
        return true;
      } catch (err) {
        if (controller.signal.aborted || !ownsView(projectId, generation)) return false;
        if (signalAtStart !== freshnessSignal.current) continue;
        throw err;
      }
    }
  }, [ownsView]);

  const refreshAll = useCallback(
    async (generation: number) => {
      if (generation !== view.current) return;
      const boot = await fetchMvpBootstrap();
      if (generation !== view.current) return;
      setProjects(boot.projects);
      setCatalog(boot.catalog);
      setImportProfiles(boot.importProfiles);
      setOpenRouterSettings(boot.openRouterSettings);
      setEngineVersion(boot.engineVersion);
      setStorageMode(boot.storageMode);
      setRuntimeEnvironment(boot.runtimeEnvironment ?? 'local');

      const current = selectedProject.current;
      const targetId = boot.projects.some(p => p.id === current) ? current : boot.activeProjectId;
      selectProjectId(targetId);
      if (targetId) {
        await loadWorkspace(targetId, generation);
      } else {
        setWorkspace(null);
      }
    },
    [loadWorkspace, selectProjectId],
  );

  useEffect(() => {
    const generation = view.current;
    const controller = new AbortController();
    setLoading(true);
    setLoadError(null);
    fetchMvpBootstrap(controller.signal)
      .then(async (boot) => {
        if (controller.signal.aborted || generation !== view.current) return;
        setProjects(boot.projects);
        setCatalog(boot.catalog);
        setImportProfiles(boot.importProfiles);
        setOpenRouterSettings(boot.openRouterSettings);
        setEngineVersion(boot.engineVersion);
        setStorageMode(boot.storageMode);
        setRuntimeEnvironment(boot.runtimeEnvironment ?? 'local');
        if (boot.activeProjectId) {
          selectProjectId(boot.activeProjectId);
          await loadWorkspace(boot.activeProjectId, generation);
        }
      })
      .catch((err) => {
        if (controller.signal.aborted || generation !== view.current) return;
        setLoadError(err instanceof Error ? err.message : 'Ошибка загрузки рабочего пространства.');
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => { controller.abort(); changeView(); };
  }, [loadWorkspace, changeView, selectProjectId]);

  // Capture origin *when rendering the action*, not when an old promise calls
  // back. This distinguishes even A -> B -> A and switches of scenario in A.
  const renderedView = view.current;
  const isCurrentWorkspace = () => !transition.current && !!workspace && ownsView(workspace.project.id, renderedView);

  const persistedScenario = useMemo(() => {
    if (!workspace) return null;
    return (
      workspace.scenarios.find((s) => s.id === workspace.project.activeScenarioId) ??
      workspace.scenarios[0] ??
      null
    );
  }, [workspace]);
  // Never mix optimistic inputs with old confirmed totals or an old success label.
  const activeEdit = !persistedScenario?.isFrozen && saveState.kind !== 'ready' && saveState.draft.id === persistedScenario?.id
    && saveState.draft.projectId === workspace?.project.id ? saveState : null;
  const activeScenario = activeEdit?.draft ?? persistedScenario;
  const linkedEstimate = workspace?.estimateVersions.find(v => v.id === persistedScenario?.estimateVersionId) ?? null;
  const editorId = persistedScenario?.id;
  const editorSnapshot = persistedScenario?.latestSnapshot?.id ?? null;
  const editorFrozen = persistedScenario?.isFrozen;
  const linkedId = linkedEstimate?.id;
  const linkedRevision = linkedEstimate && estimateLinesRevision(linkedEstimate);
  const verifyRevision = useCallback((reason: 'estimate' | 'scenario') => {
    if (!activeProjectId || !editorId || selectedProject.current !== activeProjectId) return;
    // changeView increments the generation before the transition's render can
    // replace this listener. Its hints still belong to the selected project.
    if (!transition.current && !ownsView(activeProjectId, renderedView)) return;
    ++freshnessSignal.current;
    const check = { projectId: activeProjectId, scenarioId: editorId, status: reason };
    setRevisionCheck(check); // stop showing/applying candidates BEFORE waiting for the server
    if (transition.current) return; // the transition's workspace read will service this hint
    void loadWorkspace(activeProjectId, renderedView, editorId).catch(() => {
      // This is an optional freshness check, not a fatal initial load. Preserve
      // both the mounted editor and the queue's unacknowledged values / retry.
      setRevisionCheck(current => current === check ? { ...check, status: 'unavailable' } : current);
    });
  }, [activeProjectId, editorId, renderedView, ownsView, loadWorkspace]);
  useEffect(() => {
    if (!activeProjectId || !editorId) return;
    const channel = workspaceChangeChannel();
    const onChanged = ({ data }: MessageEvent<WorkspaceChange>) => {
      if (data?.projectId !== activeProjectId) return;
      // A clone or selection may be opening another editor in this project;
      // until the workspace arrives, don't filter hints against the old editor.
      if (transition.current) { verifyRevision('scenarioId' in data ? 'scenario' : 'estimate'); return; }
      if ('scenarioId' in data) {
        if (data.scenarioId === editorId && (data.snapshotId !== editorSnapshot || data.isFrozen !== editorFrozen)) verifyRevision('scenario');
      } else if (linkedId && data.versionId === linkedId && data.revision !== linkedRevision) verifyRevision('estimate');
    };
    const refresh = () => verifyRevision('scenario');
    const onVisible = () => { if (document.visibilityState === 'visible') refresh(); };
    channel?.addEventListener('message', onChanged);
    if (activeTab === 'economics') {
      window.addEventListener('focus', refresh);
      window.addEventListener('online', refresh);
      window.addEventListener('offline', refresh);
      document.addEventListener('visibilitychange', onVisible);
    }
    return () => {
      channel?.removeEventListener('message', onChanged);
      window.removeEventListener('focus', refresh);
      window.removeEventListener('online', refresh);
      window.removeEventListener('offline', refresh);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [activeProjectId, editorId, editorSnapshot, editorFrozen, linkedId, linkedRevision, activeTab, verifyRevision]);
  useLayoutEffect(() => {
    // A restore or server-side selection change can replace the active record
    // without going through either local switcher.
    if (saveState.kind !== 'ready' && !activeEdit) writer.cancel();
  }, [saveState, activeEdit, writer]);

  const activeEstimate = useMemo(() => {
    if (!workspace) return null;
    return (
      workspace.estimateVersions.find((e) => e.id === workspace.project.activeEstimateVersionId) ??
      workspace.estimateVersions[0] ??
      null
    );
  }, [workspace]);

  const activeBaseline = useMemo(() => {
    if (!workspace) return null;
    return (
      workspace.baselines.find((b) => b.id === workspace.project.baselineId) ??
      workspace.baselines[0] ??
      null
    );
  }, [workspace]);

  const handleUpdateScenario = (patch: Partial<ScenarioRecord>) => {
    if (isCurrentWorkspace() && persistedScenario && !persistedScenario.isFrozen) writer.edit(persistedScenario, patch);
  };

  const handleSelectProject = async (projectId: string) => {
    if (transition.current) return;
    const sameProject = projectId === activeProjectId && workspace?.project.id === projectId;
    const generation = sameProject ? view.current : changeView();
    if (!sameProject) setWorkspace(null); // Do not show the former object's controls during selection.
    selectProjectId(projectId);
    setActiveTab('overview');
    try {
      await rememberSelection(projectId, generation);
      await loadWorkspace(projectId, generation);
    }
    catch (err) {
      if (generation === view.current) setLoadError(err instanceof Error ? err.message : 'Не удалось открыть объект.');
    }
  };

  const handleCreateProject = async (payload: Parameters<typeof createProject>[0]) => {
    const generation = view.current;
    const res = await createProject(payload);
    if (generation !== view.current) return;
    const next = changeView();
    setWorkspace(null);
    selectProjectId(res.project.id);
    await rememberSelection(res.project.id, next);
    await refreshAll(next);
    if (next === view.current) setActiveTab('estimate');
  };

  const handleToggleArchive = async (project: ProjectRecord) => {
    const generation = view.current;
    await patchProject(project.id, { archived: !project.archived });
    await refreshAll(generation);
  };

  const handleSelectEstimateVersion = async (versionId: string) => {
    if (!workspace || !isCurrentWorkspace()) return;
    await patchProject(workspace.project.id, { activeEstimateVersionId: versionId });
    await loadWorkspace(workspace.project.id, renderedView);
  };

  // Mutations which may replace/freeze the active editor must own the workspace
  // from the initiating click until the authoritative workspace has arrived.
  // The ref guards callbacks even before React has rendered the disabled form.
  const runScenarioTransition = async (
    message: string, mutate: () => Promise<unknown>,
    options: { discardEdit?: boolean; targetTab?: NavTab } = {},
  ) => {
    if (!workspace || !isCurrentWorkspace()) throw new Error('Дождитесь обновления сценария.');
    if (!options.discardEdit && !writer.isReady()) throw new Error('Сначала сохраните изменения сценария.');
    const projectId = workspace.project.id;
    transition.current = true;
    setTransitionMessage(message);
    const generation = changeView();
    try {
      let mutationError: unknown;
      try { await mutate(); } catch (error) { mutationError = error; }
      // Even if the request failed, the server may have committed it before
      // the connection closed. Never unlock against an unverified old editor.
      try {
        if (!await loadWorkspace(projectId, generation)) throw new Error('Рабочее пространство изменилось.');
      } catch (error) {
        setLoadError(error instanceof Error ? error.message : 'Не удалось обновить рабочее пространство.');
        throw error;
      }
      if (mutationError) throw mutationError;
      if (options.targetTab && generation === view.current) setActiveTab(options.targetTab);
    } finally {
      transition.current = false;
      setTransitionMessage(null);
    }
  };

  const handleSelectScenario = async (scenarioId: string) => {
    if (!workspace || !isCurrentWorkspace() || persistedScenario?.id === scenarioId) return;
    const projectId = workspace.project.id;
    try {
      await runScenarioTransition('Открывается сценарий…', async () => {
        // Persist selection before showing editable inputs for the new scenario.
        const selecting = selectionWrite.current.then(async () => {
          await patchProject(projectId, { activeScenarioId: scenarioId });
        });
        selectionWrite.current = selecting.catch(() => {});
        await selecting;
      }, { discardEdit: true });
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Не удалось выбрать сценарий.');
    }
  };

  const handleGenerateScenarioOps = async (
    versionId: string,
    targetTab: NavTab = 'operations',
  ) => {
    if (!workspace || !isCurrentWorkspace()) return;
    await runScenarioTransition('Формируются операции…', async () => {
      if (activeScenario && !activeScenario.isFrozen) {
        await generateScenarioFromEstimate(activeScenario.id, versionId);
      } else {
        await createScenario(workspace.project.id, {
          name: 'Сценарий по смете',
          estimateVersionId: versionId,
          generateFromEstimate: true,
        });
      }
    }, { targetTab });
  };

  const handleCloneScenario = async (name: string) => {
    if (!workspace || !activeScenario) throw new Error('Сценарий недоступен.');
    await runScenarioTransition('Создаётся и открывается копия сценария…', () => createScenario(workspace.project.id, {
      name,
      cloneFromScenarioId: activeScenario.id,
    }));
  };

  const handleFreezeScenario = async (scenarioId: string) => {
    await runScenarioTransition('Фиксируется сценарий…', () => freezeScenario(scenarioId));
  };

  const handleDeleteScenario = async (scenarioId: string) => {
    await runScenarioTransition('Удаляется сценарий…', () => deleteScenario(scenarioId));
  };

  const handleApproveBaseline = async (title: string, confirmPreliminary: boolean) => {
    if (!workspace || !activeScenario?.latestSnapshot) throw new Error('Снимок сценария недоступен.');
    await runScenarioTransition('Утверждается базовый план…', () => approveProjectBaseline(workspace.project.id, {
      scenarioId: activeScenario.id,
      snapshotId: activeScenario.latestSnapshot!.id,
      title,
      confirmPreliminary,
    }));
  };

  // An immutable baseline can be downloaded even during a failed scenario edit.
  // Refresh only its artifact list; do not throw away the draft or clear its error.
  const handleExportCompleted = async () => {
    if (!workspace || !isCurrentWorkspace()) return;
    const projectId = workspace.project.id;
    const ws = await fetchProjectWorkspace(projectId);
    if (!isCurrentWorkspace() || ws.project.id !== projectId) return;
    setWorkspace(prev => prev?.project.id === projectId ? { ...prev, exports: ws.exports } : prev);
  };

  const handleSaveCatalog = async (next: CatalogState) => {
    const saved = await saveCatalog(next);
    setCatalog(saved);
  };

  const handleSaveOpenRouter = async (payload: {
    baseUrl: string;
    model: string;
    timeoutSeconds: number;
    consentGiven: boolean;
  }) => {
    const saved = await saveOpenRouterSettings(payload);
    setOpenRouterSettings(saved);
  };

  const currentTabLabel = NAV_ITEMS.find((n) => n.id === activeTab)?.label ?? 'Обзор';

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 text-sm text-slate-600">
        Загрузка рабочего пространства BuildPlan AI…
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 p-6">
        <div className="max-w-md rounded-xl border border-rose-200 bg-white p-6 text-sm text-rose-800">
          <div className="font-bold">Не удалось подключиться к локальному серверу</div>
          <p className="mt-2 text-xs text-slate-600">{loadError}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen bg-slate-50 text-slate-900">
      {/* Left Sidebar Navigation (248px) */}
      <aside className="hidden w-64 shrink-0 flex-col border-r border-slate-200 bg-white lg:flex">
        <div className="flex h-14 items-center border-b border-slate-200 px-5">
          <span className="font-display text-lg font-extrabold tracking-tight text-slate-900 whitespace-nowrap">
            BuildPlan AI
          </span>
        </div>

        {/* Active project switcher */}
        <div className="border-b border-slate-100 p-4">
          <label className="block text-[11px] font-medium text-slate-500">Активный объект</label>
          <select
            disabled={!!transitionMessage}
            value={activeProjectId ?? ''}
            onChange={(e) => void handleSelectProject(e.target.value)}
            className="mt-1 w-full truncate rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-slate-900 focus:border-blue-600 focus:bg-white focus:outline-none"
          >
            {projects
              .filter((p) => !p.archived || p.id === activeProjectId)
              .map((p) => (
                <option key={p.id} value={p.id}>
                  {p.code ? `${p.code} — ` : ''}
                  {p.name}{p.archived ? ' (архив)' : ''}
                </option>
              ))}
          </select>
        </div>

        {/* 9 MVP Screen Links */}
        <nav className="flex-1 space-y-0.5 p-3">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                disabled={!!transitionMessage}
                onClick={() => setActiveTab(item.id)}
                className={`flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm font-medium transition-colors whitespace-nowrap ${
                  isActive
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="border-t border-slate-100 px-5 py-3 text-[11px] text-slate-400">
          Локальный расчёт подрядчика · RUB
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top Bar Contract: Breadcrumb on left, 1 primary CTA on right */}
        <header className="sticky top-0 z-20 flex h-14 items-center justify-between gap-4 border-b border-slate-200 bg-white px-6">
          <div className="flex min-w-0 items-center gap-2 text-sm">
            <span className="font-display font-bold text-slate-900 lg:hidden whitespace-nowrap">
              BuildPlan AI
            </span>
            <span className="hidden truncate text-slate-500 sm:inline">
              {workspace?.project.name ?? 'Объекты'}
            </span>
            <span className="hidden text-slate-300 sm:inline" aria-hidden="true">
              /
            </span>
            <span className="font-semibold text-slate-900 whitespace-nowrap">
              {currentTabLabel}
            </span>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            {!transitionMessage && !persistedScenario?.isFrozen && !activeEdit && savedRevision && savedRevision === persistedScenario?.latestSnapshot?.id && (
              <span role="status" className="text-xs font-medium text-emerald-700">Изменения сохранены</span>
            )}
            <button
              type="button"
              disabled={!!transitionMessage}
              onClick={() => setActiveTab(activeTab === 'export' ? 'schedule' : 'export')}
              className="whitespace-nowrap rounded-lg bg-blue-700 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-blue-800"
            >
              {activeTab === 'export' ? 'Открыть график' : 'Выпустить ГПР'}
            </button>
          </div>
        </header>

        {/* Mobile quick nav strip */}
        <div className="flex gap-1 overflow-x-auto border-b border-slate-200 bg-white px-4 py-2 lg:hidden">
          {NAV_ITEMS.map((item) => (
            <button
              key={item.id}
              type="button"
              disabled={!!transitionMessage}
              onClick={() => setActiveTab(item.id)}
              className={`whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium ${
                activeTab === item.id ? 'bg-slate-900 text-white' : 'text-slate-600'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        {activeEdit && (
          <div
            role={activeEdit.kind === 'error' ? 'alert' : 'status'}
            className={`sticky top-14 z-10 border-b px-6 py-2 text-sm ${activeEdit.kind === 'error'
              ? 'border-rose-200 bg-rose-50 text-rose-900' : 'border-blue-200 bg-blue-50 text-blue-900'}`}
          >
            {activeEdit.kind === 'pending' ? 'Пересчитывается…' : (
              <>Не сохранено: {activeEdit.message}{' '}
                <button type="button" className="ml-2 underline" onClick={() => writer.retry()}>Повторить сохранение</button>
              </>
            )}
          </div>
        )}
        {transitionMessage && (
          <div role="status" className="sticky top-14 z-10 border-b border-blue-200 bg-blue-50 px-6 py-2 text-sm text-blue-900">
            {transitionMessage} Редактирование временно недоступно.
          </div>
        )}
        <main className="mx-auto w-full max-w-[1360px] flex-1 px-6 py-8">
          <fieldset disabled={!!transitionMessage} aria-busy={!!transitionMessage} className="min-w-0 border-0 p-0 disabled:[&_button]:cursor-not-allowed disabled:[&_input]:cursor-not-allowed">
          {activeTab === 'overview' && workspace && (
            <OverviewTab
              project={workspace.project}
              activeEstimate={activeEstimate}
              activeScenario={activeScenario}
              activeBaseline={activeBaseline}
              onNavigate={(tab) => setActiveTab(tab as NavTab)}
            />
          )}

          {activeTab === 'projects' && (
            <ProjectsTab
              projects={projects}
              activeProjectId={activeProjectId}
              onSelectProject={(id) => void handleSelectProject(id)}
              onCreateProject={handleCreateProject}
              onToggleArchive={handleToggleArchive}
            />
          )}

          {activeTab === 'estimate' && workspace && catalog && openRouterSettings && (
            <EstimateTab
              key={workspace.project.id}
              project={workspace.project}
              estimateVersions={workspace.estimateVersions}
              activeVersionId={workspace.project.activeEstimateVersionId}
              catalog={catalog}
              importProfiles={importProfiles}
              openRouterSettings={openRouterSettings}
              onSelectVersion={handleSelectEstimateVersion}
              onWorkspaceChanged={() => isCurrentWorkspace() ? refreshAll(renderedView) : Promise.resolve()}
              onGenerateScenarioOps={handleGenerateScenarioOps}
            />
          )}

          {activeTab === 'operations' && activeScenario && (
            <OperationsTab
              key={activeScenario.id}
              scenario={activeScenario}
              onUpdateScenario={handleUpdateScenario}
              onCloneScenario={handleCloneScenario}
            />
          )}

          {activeTab === 'catalog' && catalog && (
            <CatalogTab catalog={catalog} onSaveCatalog={handleSaveCatalog} />
          )}

          {activeTab === 'schedule' && (
            <ScheduleTab snapshot={activeScenario?.latestSnapshot ?? null} />
          )}

          {activeTab === 'economics' && workspace && activeScenario && (
            <EconomicsScenariosTab
              key={activeScenario.id}
              scenarios={workspace.scenarios}
              activeScenario={activeScenario}
              activeBaseline={activeBaseline}
              editState={activeEdit?.kind ?? 'ready'}
              estimateIsCurrent={variantEstimateIsCurrent(activeScenario, linkedEstimate)}
              revisionCheck={revisionCheck?.projectId === workspace.project.id && revisionCheck.scenarioId === activeScenario.id
                ? revisionCheck.status : null}
              onVerifyRevision={() => verifyRevision('scenario')}
              onRecalculateEstimate={() => runScenarioTransition('Обновляется расчёт по смете…', () => updateScenario(activeScenario.id, {}))}
              onSelectScenario={(sid) => void handleSelectScenario(sid)}
              onUpdateScenario={handleUpdateScenario}
              onApplyVariant={(snapshotId, patch) => runScenarioTransition('Применяется вариант…', () =>
                updateScenario(activeScenario.id, { ...patch, snapshotId }))}
              onCloneScenario={handleCloneScenario}
              onFreezeScenario={handleFreezeScenario}
              onDeleteScenario={handleDeleteScenario}
              onApproveBaseline={handleApproveBaseline}
            />
          )}

          {activeTab === 'export' && workspace && (
            <ExportTab
              key={`${workspace.project.id}/${activeScenario?.id ?? ''}`}
              project={workspace.project}
              activeScenario={activeScenario}
              activeBaseline={activeBaseline}
              exportsHistory={workspace.exports}
              editState={activeEdit?.kind ?? 'ready'}
              isCurrentView={isCurrentWorkspace}
              onRefreshPreview={async () => {
                if (!await loadWorkspace(workspace.project.id, renderedView)) throw new Error('Предпросмотр изменился. Обновите его ещё раз.');
              }}
              onExportCompleted={handleExportCompleted}
            />
          )}

          {activeTab === 'settings' && openRouterSettings && (
            <SettingsTab
              settings={openRouterSettings}
              importProfiles={importProfiles}
              storageMode={storageMode}
              runtimeEnvironment={runtimeEnvironment}
              engineVersion={engineVersion}
              onSaveSettings={handleSaveOpenRouter}
              onStorageRestored={() => refreshAll(renderedView)}
            />
          )}
          </fieldset>
        </main>
      </div>
    </div>
  );
}

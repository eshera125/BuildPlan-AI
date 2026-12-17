import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
  fetchMvpBootstrap,
  fetchProjectWorkspace,
  freezeScenario,
  generateScenarioFromEstimate,
  patchProject,
  saveCatalog,
  saveOpenRouterSettings,
  updateScenario,
} from './api/mvpClient';
import { CatalogTab } from './components/mvp/CatalogTab';
import { EconomicsScenariosTab } from './components/mvp/EconomicsScenariosTab';
import { EstimateTab } from './components/mvp/EstimateTab';
import { ExportTab } from './components/mvp/ExportTab';
import { OperationsTab } from './components/mvp/OperationsTab';
import { OverviewTab } from './components/mvp/OverviewTab';
import { ProjectsTab } from './components/mvp/ProjectsTab';
import { ScheduleTab } from './components/mvp/ScheduleTab';
import { SettingsTab } from './components/mvp/SettingsTab';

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
  const [workspace, setWorkspace] = useState<ProjectWorkspaceResponse | null>(null);
  const [catalog, setCatalog] = useState<CatalogState | null>(null);
  const [importProfiles, setImportProfiles] = useState<ImportProfile[]>([]);
  const [openRouterSettings, setOpenRouterSettings] = useState<OpenRouterPublicSettings | null>(null);
  const [engineVersion, setEngineVersion] = useState('');
  const [storageMode, setStorageMode] = useState<'sqlite' | 'file' | 'memory'>('sqlite');
  const [runtimeEnvironment, setRuntimeEnvironment] = useState<'local' | 'cloud_preview'>('local');

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isCalculating, setIsCalculating] = useState(false);

  const reqSeqRef = useRef(0);
  const latestAppliedSeqRef = useRef(0);
  const calcTimerRef = useRef<number | null>(null);
  const calcAbortRef = useRef<AbortController | null>(null);

  const loadWorkspace = useCallback(async (projectId: string) => {
    const ws = await fetchProjectWorkspace(projectId);
    setWorkspace(ws);
  }, []);

  const refreshAll = useCallback(
    async (preferredProjectId?: string) => {
      const boot = await fetchMvpBootstrap();
      setProjects(boot.projects);
      setCatalog(boot.catalog);
      setImportProfiles(boot.importProfiles);
      setOpenRouterSettings(boot.openRouterSettings);
      setEngineVersion(boot.engineVersion);
      setStorageMode(boot.storageMode);
      setRuntimeEnvironment(boot.runtimeEnvironment ?? 'local');

      const targetId = preferredProjectId ?? activeProjectId ?? boot.activeProjectId;
      if (targetId) {
        setActiveProjectId(targetId);
        await loadWorkspace(targetId);
      } else {
        setWorkspace(null);
      }
    },
    [activeProjectId, loadWorkspace],
  );

  useEffect(() => {
    setLoading(true);
    setLoadError(null);
    fetchMvpBootstrap()
      .then(async (boot) => {
        setProjects(boot.projects);
        setCatalog(boot.catalog);
        setImportProfiles(boot.importProfiles);
        setOpenRouterSettings(boot.openRouterSettings);
        setEngineVersion(boot.engineVersion);
        setStorageMode(boot.storageMode);
        setRuntimeEnvironment(boot.runtimeEnvironment ?? 'local');
        if (boot.activeProjectId) {
          setActiveProjectId(boot.activeProjectId);
          const ws = await fetchProjectWorkspace(boot.activeProjectId);
          setWorkspace(ws);
        }
      })
      .catch((err) => {
        setLoadError(err instanceof Error ? err.message : 'Ошибка загрузки рабочего пространства.');
      })
      .finally(() => setLoading(false));
  }, []);

  const activeScenario = useMemo(() => {
    if (!workspace) return null;
    return (
      workspace.scenarios.find((s) => s.id === workspace.project.activeScenarioId) ??
      workspace.scenarios[0] ??
      null
    );
  }, [workspace]);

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

  // Optimistic local state + debounced server recalculation with requestSeq stale-response protection (U02)
  const handleUpdateScenario = useCallback(
    (patch: Partial<ScenarioRecord>) => {
      if (!activeScenario) return;
      const merged: ScenarioRecord = { ...activeScenario, ...patch };
      setWorkspace((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          scenarios: prev.scenarios.map((s) => (s.id === merged.id ? merged : s)),
        };
      });

      if (calcTimerRef.current) window.clearTimeout(calcTimerRef.current);
      calcTimerRef.current = window.setTimeout(() => {
        calcAbortRef.current?.abort();
        const controller = new AbortController();
        calcAbortRef.current = controller;

        const seq = reqSeqRef.current + 1;
        reqSeqRef.current = seq;
        setIsCalculating(true);

        updateScenario(merged.id, { ...merged, requestSeq: seq }, controller.signal)
          .then((saved) => {
            if (seq < latestAppliedSeqRef.current) return;
            latestAppliedSeqRef.current = seq;
            setWorkspace((prev) => {
              if (!prev) return prev;
              return {
                ...prev,
                scenarios: prev.scenarios.map((s) => (s.id === saved.id ? saved : s)),
              };
            });
          })
          .catch((err) => {
            if (err instanceof DOMException && err.name === 'AbortError') return;
          })
          .finally(() => {
            if (seq === reqSeqRef.current) setIsCalculating(false);
          });
      }, 140);
    },
    [activeScenario],
  );

  const handleSelectProject = async (projectId: string) => {
    setActiveProjectId(projectId);
    await loadWorkspace(projectId);
    setActiveTab('overview');
  };

  const handleCreateProject = async (payload: Parameters<typeof createProject>[0]) => {
    const res = await createProject(payload);
    await refreshAll(res.project.id);
    setActiveTab('estimate');
  };

  const handleToggleArchive = async (project: ProjectRecord) => {
    await patchProject(project.id, { archived: !project.archived });
    await refreshAll();
  };

  const handleSelectEstimateVersion = async (versionId: string) => {
    if (!workspace) return;
    await patchProject(workspace.project.id, { activeEstimateVersionId: versionId });
    await loadWorkspace(workspace.project.id);
  };

  const handleSelectScenario = async (scenarioId: string) => {
    if (!workspace) return;
    await patchProject(workspace.project.id, { activeScenarioId: scenarioId });
    await loadWorkspace(workspace.project.id);
  };

  const handleGenerateScenarioOps = async (
    versionId: string,
    targetTab: NavTab = 'operations',
  ) => {
    if (!workspace) return;
    if (activeScenario && !activeScenario.isFrozen) {
      await generateScenarioFromEstimate(activeScenario.id, versionId);
    } else {
      await createScenario(workspace.project.id, {
        name: 'Сценарий по смете',
        estimateVersionId: versionId,
        generateFromEstimate: true,
      });
    }
    await loadWorkspace(workspace.project.id);
    setActiveTab(targetTab);
  };

  const handleCloneScenario = async (name: string) => {
    if (!workspace || !activeScenario) return;
    await createScenario(workspace.project.id, {
      name,
      cloneFromScenarioId: activeScenario.id,
    });
    await loadWorkspace(workspace.project.id);
  };

  const handleFreezeScenario = async (scenarioId: string) => {
    if (!workspace) return;
    await freezeScenario(scenarioId);
    await loadWorkspace(workspace.project.id);
  };

  const handleDeleteScenario = async (scenarioId: string) => {
    if (!workspace) return;
    await deleteScenario(scenarioId);
    await loadWorkspace(workspace.project.id);
  };

  const handleApproveBaseline = async (title: string, confirmPreliminary: boolean) => {
    if (!workspace || !activeScenario) return;
    await approveProjectBaseline(workspace.project.id, {
      scenarioId: activeScenario.id,
      title,
      confirmPreliminary,
    });
    await loadWorkspace(workspace.project.id);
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
            value={activeProjectId ?? ''}
            onChange={(e) => void handleSelectProject(e.target.value)}
            className="mt-1 w-full truncate rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-slate-900 focus:border-blue-600 focus:bg-white focus:outline-none"
          >
            {projects
              .filter((p) => !p.archived)
              .map((p) => (
                <option key={p.id} value={p.id}>
                  {p.code ? `${p.code} — ` : ''}
                  {p.name}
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
            <button
              type="button"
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
              onClick={() => setActiveTab(item.id)}
              className={`whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium ${
                activeTab === item.id ? 'bg-slate-900 text-white' : 'text-slate-600'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        <main className="mx-auto w-full max-w-[1360px] flex-1 px-6 py-8">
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
              project={workspace.project}
              estimateVersions={workspace.estimateVersions}
              activeVersionId={workspace.project.activeEstimateVersionId}
              catalog={catalog}
              importProfiles={importProfiles}
              openRouterSettings={openRouterSettings}
              onSelectVersion={(vid) => void handleSelectEstimateVersion(vid)}
              onWorkspaceChanged={() => refreshAll(workspace.project.id)}
              onGenerateScenarioOps={handleGenerateScenarioOps}
            />
          )}

          {activeTab === 'operations' && activeScenario && (
            <OperationsTab
              scenario={activeScenario}
              onUpdateScenario={handleUpdateScenario}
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
              scenarios={workspace.scenarios}
              activeScenario={activeScenario}
              activeBaseline={activeBaseline}
              isCalculating={isCalculating}
              onSelectScenario={(sid) => void handleSelectScenario(sid)}
              onUpdateScenario={handleUpdateScenario}
              onCloneScenario={handleCloneScenario}
              onFreezeScenario={handleFreezeScenario}
              onDeleteScenario={handleDeleteScenario}
              onApproveBaseline={handleApproveBaseline}
            />
          )}

          {activeTab === 'export' && workspace && (
            <ExportTab
              project={workspace.project}
              activeScenario={activeScenario}
              activeBaseline={activeBaseline}
              exportsHistory={workspace.exports}
              onExportCompleted={() => loadWorkspace(workspace.project.id)}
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
              onStorageRestored={() => refreshAll()}
            />
          )}
        </main>
      </div>
    </div>
  );
}

import { useRef, useState } from 'react';
import { Database, Download, ShieldCheck, Upload } from 'lucide-react';
import type { ImportProfile, OpenRouterPublicSettings } from '../../shared/mvpContracts';
import {
  downloadStorageBackup,
  restoreStorageBackup,
  triggerBlobDownload,
} from '../../api/mvpClient';
import { formatRuTimestamp } from '../../utils/formatters';

interface SettingsTabProps {
  settings: OpenRouterPublicSettings;
  importProfiles: ImportProfile[];
  storageMode: 'sqlite' | 'file' | 'memory';
  runtimeEnvironment: 'local' | 'cloud_preview';
  engineVersion: string;
  onSaveSettings: (payload: {
    baseUrl: string;
    model: string;
    timeoutSeconds: number;
    consentGiven: boolean;
  }) => Promise<void>;
  onStorageRestored: () => Promise<void>;
}

export function SettingsTab({
  settings,
  importProfiles,
  storageMode,
  runtimeEnvironment,
  engineVersion,
  onSaveSettings,
  onStorageRestored,
}: SettingsTabProps) {
  const restoreInputRef = useRef<HTMLInputElement | null>(null);
  const [baseUrl, setBaseUrl] = useState(settings.baseUrl);
  const [model, setModel] = useState(settings.model);
  const [timeoutSeconds, setTimeoutSeconds] = useState(settings.timeoutSeconds);
  const [consentGiven, setConsentGiven] = useState(settings.consentGiven);
  const [saving, setSaving] = useState(false);
  const [backupBusy, setBackupBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setNotice(null);
    setError(null);
    try {
      await onSaveSettings({
        baseUrl: baseUrl.trim(),
        model: model.trim(),
        timeoutSeconds,
        consentGiven,
      });
      setNotice('Настройки OpenRouter сохранены локально на сервере.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка сохранения настроек.');
    } finally {
      setSaving(false);
    }
  };

  const handleDownloadBackup = async (scope: 'full' | 'database_only') => {
    setBackupBusy(true);
    setError(null);
    setNotice(null);
    try {
      const { blob, fileName } = await downloadStorageBackup(scope);
      triggerBlobDownload(blob, fileName);
      setNotice(
        scope === 'full'
          ? `Полный архив (БД + исходные сметы) «${fileName}» выгружен с контрольными суммами SHA-256.`
          : `Резервная копия только базы данных «${fileName}» выгружена с контрольной суммой SHA-256.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка выгрузки резервной копии.');
    } finally {
      setBackupBusy(false);
    }
  };

  const handleRestoreFile = async (file: File) => {
    setBackupBusy(true);
    setError(null);
    setNotice(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as unknown;
      const res = await restoreStorageBackup(parsed);
      await onStorageRestored();
      const filesSuffix =
        res.restoredFilesCount !== undefined ? `, исходных файлов смет: ${res.restoredFilesCount}` : '';
      setNotice(
        `Восстановление завершено: объектов ${res.projectsCount}, версий смет ${res.estimateVersionsCount}, сценариев ${res.scenariosCount}, базовых планов ${res.baselinesCount}${filesSuffix}.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось восстановить резервную копию.');
    } finally {
      setBackupBusy(false);
    }
  };

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Настройки, хранилище и профили импорта</h1>
        <p className="mt-1 text-sm text-slate-600">
          Конфигурация опционального адаптера OpenRouter, резервное копирование SQLite и шаблоны колонок смет.
        </p>
      </div>

      <div className="grid grid-cols-1 gap-8 lg:grid-cols-12">
        <form
          onSubmit={handleSave}
          className="space-y-5 rounded-xl border border-slate-200 bg-white p-6 lg:col-span-7"
        >
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold text-slate-900">Интеграция OpenRouter (опционально)</h2>
            <span
              className={`text-xs font-semibold ${
                settings.apiKeyConfigured ? 'text-emerald-700' : 'text-slate-500'
              }`}
            >
              {settings.apiKeyConfigured
                ? 'Серверный ключ OPENROUTER_API_KEY задан'
                : 'Серверный ключ не задан (работает локальный режим)'}
            </span>
          </div>

          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5 text-xs text-slate-700">
            <div className="flex items-start gap-2">
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-blue-700" />
              <div className="space-y-1">
                <p>
                  API-ключ хранится исключительно в серверной переменной окружения{' '}
                  <code className="font-mono">OPENROUTER_API_KEY</code> (файл <code className="font-mono">.env</code>) и никогда не передаётся в браузер.
                </p>
                <p>
                  Вся математика сроков, численности, себестоимости и маржи всегда выполняется локально без сетевых запросов к ИИ.
                </p>
              </div>
            </div>
          </div>

          {notice && (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
              {notice}
            </div>
          )}
          {error && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
              {error}
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-slate-700">Base URL OpenRouter</label>
            <input
              type="url"
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900 focus:border-blue-600 focus:outline-none"
            />
            <p className="mt-1 text-[11px] text-slate-500">
              Для защиты API-ключа разрешён только HTTPS на официальных доменах OpenRouter (openrouter.ai, api.openrouter.ai).
            </p>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-700">
                Идентификатор модели (выбирается пользователем)
              </label>
              <input
                type="text"
                value={model}
                onChange={(e) => setModel(e.target.value)}
                placeholder="Например: openai/gpt-4o-mini или google/gemini-2.5-flash"
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900 focus:border-blue-600 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700">Таймаут, сек.</label>
              <input
                type="number"
                min={5}
                max={120}
                value={timeoutSeconds}
                onChange={(e) => setTimeoutSeconds(Number(e.target.value))}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900 focus:border-blue-600 focus:outline-none"
              />
            </div>
          </div>

          <label className="flex items-start gap-3 rounded-lg border border-slate-200 p-3 text-xs text-slate-700">
            <input
              type="checkbox"
              checked={consentGiven}
              onChange={(e) => setConsentGiven(e.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-slate-300 text-blue-700"
            />
            <span>
              Я подтверждаю согласие на отправку минимального контекста выбранных строк сметы (код, раздел, наименование, ед. изм. — без коммерческих цен и реквизитов) во внешний сервис OpenRouter при явном запуске ИИ-классификации.
            </span>
          </label>

          <button
            type="submit"
            disabled={saving}
            className="rounded-lg bg-blue-700 px-5 py-2 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
          >
            {saving ? 'Сохранение…' : 'Сохранить настройки'}
          </button>
        </form>

        <div className="space-y-6 lg:col-span-5">
          {/* Storage, Runtime & Backup/Restore */}
          <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-6 text-xs text-slate-600">
            <div className="flex items-center gap-2">
              <Database className="h-4 w-4 text-blue-700" />
              <h2 className="text-base font-bold text-slate-900">Хранилище и резервные копии</h2>
            </div>

            {runtimeEnvironment === 'cloud_preview' && (
              <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-amber-900">
                Приложение работает в облачной среде предпросмотра. Рекомендуется скачивать резервную копию (JSON) перед завершением сессии или разворачивать BuildPlan AI локально на ПК.
              </div>
            )}

            <dl className="space-y-2">
              <div className="flex justify-between">
                <dt className="text-slate-500">Расчётное ядро:</dt>
                <dd className="font-mono text-slate-900">{engineVersion}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500">Среда запуска:</dt>
                <dd className="font-medium text-slate-900">
                  {runtimeEnvironment === 'cloud_preview' ? 'Облачный Preview' : 'Локальный компьютер'}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500">Хранилище:</dt>
                <dd className="font-mono text-slate-900">
                  {storageMode === 'sqlite'
                    ? 'SQLite (data/buildplan.sqlite)'
                    : storageMode === 'file'
                      ? 'JSON-файл'
                      : 'Тестовая память'}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500">Валюта по умолчанию:</dt>
                <dd className="font-mono text-slate-900">RUB (₽)</dd>
              </div>
            </dl>

            <div className="flex flex-wrap gap-2 border-t border-slate-100 pt-3">
              <button
                type="button"
                disabled={backupBusy}
                onClick={() => void handleDownloadBackup('full')}
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3 py-1.5 font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
              >
                <Download className="h-3.5 w-3.5" />
                Полный архив (БД + сметы)
              </button>
              <button
                type="button"
                disabled={backupBusy}
                onClick={() => void handleDownloadBackup('database_only')}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50"
              >
                <Download className="h-3.5 w-3.5" />
                Только БД (JSON)
              </button>
              <input
                ref={restoreInputRef}
                type="file"
                accept=".json"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void handleRestoreFile(f);
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                disabled={backupBusy}
                onClick={() => restoreInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50"
              >
                <Upload className="h-3.5 w-3.5" />
                Восстановить из копии
              </button>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-6">
            <h2 className="text-base font-bold text-slate-900">Сохранённые профили импорта</h2>
            {importProfiles.length === 0 ? (
              <p className="mt-2 text-xs text-slate-500">
                Профили появятся после сохранения сопоставления колонок в мастере импорта сметы Excel.
              </p>
            ) : (
              <ul className="mt-3 divide-y divide-slate-100 text-xs">
                {importProfiles.map((p) => (
                  <li key={p.id} className="py-2.5">
                    <div className="font-semibold text-slate-900">{p.name}</div>
                    <div className="mt-0.5 text-slate-500">
                      Лист: {p.sheetName} · Заголовок: стр. {p.headerRowIndex} · Данные со стр.{' '}
                      {p.dataStartRowIndex} · {formatRuTimestamp(p.createdAt)}
                    </div>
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

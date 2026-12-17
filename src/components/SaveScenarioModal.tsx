import React, { useEffect, useState } from 'react';
import { X } from 'lucide-react';

interface SaveScenarioModalProps {
  open: boolean;
  defaultName: string;
  isSaving: boolean;
  onClose: () => void;
  onConfirm: (name: string) => void;
}

export const SaveScenarioModal: React.FC<SaveScenarioModalProps> = ({
  open,
  defaultName,
  isSaving,
  onClose,
  onConfirm,
}) => {
  const [name, setName] = useState(defaultName);

  useEffect(() => {
    if (open) {
      setName(defaultName);
    }
  }, [open, defaultName]);

  if (!open) {
    return null;
  }

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    onConfirm(name.trim());
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="save-scenario-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
    >
      <div className="w-full max-w-md rounded-lg border border-slate-200 bg-white p-6 shadow-lg">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2
              id="save-scenario-title"
              className="text-lg font-semibold text-slate-900"
            >
              Сохранить снимок сценария
            </h2>
            <p className="mt-1 text-sm text-slate-500">
              Снимок фиксирует текущие параметры и результат расчёта без изменения исходного демо-объекта.
            </p>
          </div>
          <button
            type="button"
            aria-label="Закрыть окно"
            onClick={onClose}
            className="rounded p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-5 space-y-4">
          <div>
            <label
              htmlFor="scenario-name-input"
              className="block text-sm font-medium text-slate-800"
            >
              Название сценария
            </label>
            <input
              id="scenario-name-input"
              type="text"
              required
              maxLength={120}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Например: 2 бригады — сдача в срок"
              className="mt-1.5 h-10 w-full rounded-md border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:border-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-700/20"
            />
          </div>

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-md border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap cursor-pointer"
            >
              Отмена
            </button>
            <button
              type="submit"
              disabled={isSaving || !name.trim()}
              className="rounded-md bg-blue-700 px-4 py-2 text-sm font-medium text-white hover:bg-blue-800 disabled:opacity-50 transition-colors whitespace-nowrap cursor-pointer"
            >
              {isSaving ? 'Сохранение…' : 'Сохранить снимок'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

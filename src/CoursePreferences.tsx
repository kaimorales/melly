import { useState } from 'react';
import { backend, nativeApp } from './backend';
import { SettingsView, providerName } from './SettingsView';
import type { CourseBootstrap, Settings } from './types';

export function CourseSettings({
  data,
  theme,
  refresh,
  report,
}: {
  data: CourseBootstrap;
  theme: string;
  refresh: () => Promise<CourseBootstrap>;
  report: (s: string) => void;
}) {
  const available = data.providers.filter(
    (p) => p.configured && !p.disabledReason && (!nativeApp || p.id !== 'mock'),
  );
  const [selection, setSelection] = useState(data.settings.defaultProvider);
  const [model, setModel] = useState(data.settings.defaultModel);
  const selected = available.find((p) => p.id === selection);
  const save = async (settings: Settings) => {
    await backend.invoke('save_settings', { settings });
    await refresh();
  };
  return (
    <div className="course-settings">
      <section className="course-settings-route">
        <h2>Study tutor</h2>
        <p>
          Choose which AI helps you study. Local models stay on your Mac; cloud tutors ask before sharing
          excerpts from a class.
        </p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (selected && model.trim())
              void save({ ...data.settings, defaultProvider: selected.id, defaultModel: model.trim() })
                .then(() => report('Study tutor saved.'))
                .catch((e) => report(String(e)));
          }}
        >
          <label>
            Provider
            <select
              value={selected?.id || ''}
              onChange={(e) => {
                const p = available.find((p) => p.id === e.target.value);
                setSelection(p?.id || '');
                setModel(p?.connection.modelId || '');
              }}
            >
              <option value="">Choose a provider</option>
              {available.map((p) => (
                <option key={p.id} value={p.id}>
                  {providerName(p)}
                </option>
              ))}
            </select>
          </label>
          <label>
            Model
            <input
              list="course-model-list"
              value={model}
              onChange={(e) => setModel(e.target.value)}
              disabled={!selected}
              placeholder="Model name"
            />
          </label>
          <datalist id="course-model-list">
            {(data.compatibleConnections?.find((p) => p.id === selection)?.models || []).map((m) => (
              <option key={m.id} value={m.id} />
            ))}
          </datalist>
          <button className="button" disabled={!selected || !model.trim()}>
            Save tutor
          </button>
        </form>
      </section>
      <SettingsView
        courseMode
        data={data}
        theme={theme}
        onSettings={save}
        refresh={refresh}
        report={report}
      />
    </div>
  );
}

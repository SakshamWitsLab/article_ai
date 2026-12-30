import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  RotateCcw,
} from 'lucide-react';
import { api, type ImageGenerationConfig } from '../api.ts';

interface ImageGenerationPanelProps {
  refreshKey: number;
}

const SOURCE_LABELS: Record<ImageGenerationConfig['apiKey']['source'], string> = {
  ui: 'saved in Stet',
  env: 'from the environment',
  default: 'built into Stet',
  none: 'not configured',
};

export function ImageGenerationPanel({ refreshKey }: ImageGenerationPanelProps) {
  const [config, setConfig] = useState<ImageGenerationConfig | null>(null);
  const [draftModels, setDraftModels] = useState<Array<{ id: string; enabled: boolean }>>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [keyDraft, setKeyDraft] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [savingKey, setSavingKey] = useState(false);
  const [savingModels, setSavingModels] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'error' | 'info'; message: string } | null>(null);

  const applyConfig = useCallback((next: ImageGenerationConfig) => {
    setConfig(next);
    setDraftModels(next.models.map((model) => ({ id: model.id, enabled: model.enabled })));
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const next = await api.getImageGenerationConfig();
      applyConfig(next);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : 'Could not load image settings.');
    } finally {
      setLoading(false);
    }
  }, [applyConfig]);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  const modelsDirty = useMemo(() => {
    if (!config) return false;
    if (draftModels.length !== config.models.length) return true;
    return config.models.some((model, index) => {
      const draft = draftModels[index];
      return !draft || draft.id !== model.id || draft.enabled !== model.enabled;
    });
  }, [config, draftModels]);

  const exhaustedCount = config ? config.models.filter((model) => model.exhausted).length : 0;
  const enabledCount = draftModels.filter((model) => model.enabled).length;

  const moveModel = (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= draftModels.length) return;
    setDraftModels((previous) => {
      const next = [...previous];
      const [item] = next.splice(index, 1);
      if (item) next.splice(target, 0, item);
      return next;
    });
  };

  const toggleModel = (index: number) => {
    const current = draftModels[index];
    if (!current) return;
    if (current.enabled && enabledCount <= 1) {
      setNotice({ tone: 'error', message: 'Keep at least one image model enabled.' });
      return;
    }
    setDraftModels((previous) => previous.map((model, i) => (i === index ? { ...model, enabled: !model.enabled } : model)));
  };

  const saveKey = async (event: FormEvent) => {
    event.preventDefault();
    const apiKey = keyDraft.trim();
    if (!apiKey) {
      setNotice({ tone: 'error', message: 'Paste a Gemini API key first.' });
      return;
    }
    setSavingKey(true);
    setNotice(null);
    try {
      const next = await api.updateImageGenerationConfig({ apiKey });
      applyConfig(next);
      setKeyDraft('');
      setShowKey(false);
      setNotice({ tone: 'info', message: 'API key saved on this computer.' });
    } catch (error) {
      setNotice({ tone: 'error', message: error instanceof Error ? error.message : 'The API key could not be saved.' });
    } finally {
      setSavingKey(false);
    }
  };

  const clearKey = async () => {
    setSavingKey(true);
    setNotice(null);
    try {
      const next = await api.updateImageGenerationConfig({ clearApiKey: true });
      applyConfig(next);
      setNotice({ tone: 'info', message: 'Saved key removed. Stet is using the environment or built-in fallback key.' });
    } catch (error) {
      setNotice({ tone: 'error', message: error instanceof Error ? error.message : 'The saved key could not be removed.' });
    } finally {
      setSavingKey(false);
    }
  };

  const saveModels = async () => {
    setSavingModels(true);
    setNotice(null);
    try {
      const next = await api.updateImageGenerationConfig({ models: draftModels });
      applyConfig(next);
      setNotice({ tone: 'info', message: 'Model order saved.' });
    } catch (error) {
      setNotice({ tone: 'error', message: error instanceof Error ? error.message : 'Model settings could not be saved.' });
    } finally {
      setSavingModels(false);
    }
  };

  const resetExhausted = async () => {
    setSavingModels(true);
    setNotice(null);
    try {
      const next = await api.updateImageGenerationConfig({ resetExhausted: true });
      applyConfig(next);
      setNotice({ tone: 'info', message: 'Exhausted models were reset and can be tried again.' });
    } catch (error) {
      setNotice({ tone: 'error', message: error instanceof Error ? error.message : 'Exhausted models could not be reset.' });
    } finally {
      setSavingModels(false);
    }
  };

  const restoreDefaults = async () => {
    setSavingModels(true);
    setNotice(null);
    try {
      const next = await api.updateImageGenerationConfig({ resetModels: true });
      applyConfig(next);
      setNotice({ tone: 'info', message: 'Default model order restored.' });
    } catch (error) {
      setNotice({ tone: 'error', message: error instanceof Error ? error.message : 'Default models could not be restored.' });
    } finally {
      setSavingModels(false);
    }
  };

  return (
    <div className="image-gen-panel">
      <p className="panel-copy">
        Write <code className="marker-code">{'({[ description ]})'}</code> in a paragraph, then use{' '}
        <strong>Generate images</strong> above the page. Each marker is replaced in place by the generated image, with the
        description as alt text.
      </p>

      {loading && !config ? (
        <p className="panel-empty">Loading image settings…</p>
      ) : loadError && !config ? (
        <div className="image-panel-error">
          <p className="inline-error">{loadError}</p>
          <button type="button" className="button button-quiet button-small" onClick={() => void load()}>
            Try again
          </button>
        </div>
      ) : config ? (
        <>
          <div className="image-key-block">
            <div className="image-subhead">
              <span>Gemini API key</span>
              <span className={`image-key-status${config.apiKey.configured ? ' is-ready' : ' is-missing'}`}>
                {config.apiKey.configured ? (
                  <>
                    <Check size={11} strokeWidth={2.4} /> {config.apiKey.masked} · {SOURCE_LABELS[config.apiKey.source]}
                  </>
                ) : (
                  <>
                    <AlertTriangle size={11} /> {SOURCE_LABELS.none}
                  </>
                )}
              </span>
            </div>
            <form className="image-key-form" onSubmit={(event) => void saveKey(event)}>
              <div className="image-key-input-row">
                <input
                  className="image-key-input"
                  type={showKey ? 'text' : 'password'}
                  value={keyDraft}
                  placeholder={config.apiKey.configured ? `Replace ${config.apiKey.masked}` : 'Paste Gemini API key'}
                  aria-label="Gemini API key"
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(event) => {
                    setKeyDraft(event.target.value);
                    if (notice) setNotice(null);
                  }}
                />
                <button
                  type="button"
                  className="icon-button icon-button-small"
                  aria-label={showKey ? 'Hide key' : 'Show key'}
                  title={showKey ? 'Hide key' : 'Show key'}
                  onClick={() => setShowKey((visible) => !visible)}
                >
                  {showKey ? <EyeOff size={14} /> : <Eye size={14} />}
                </button>
              </div>
              <div className="image-key-actions">
                <button
                  type="submit"
                  className="button button-quiet button-small"
                  disabled={savingKey || !keyDraft.trim()}
                >
                  {savingKey ? <Loader2 size={13} className="spin" /> : <KeyRound size={13} />}
                  Save key
                </button>
                {config.apiKey.source === 'ui' && (
                  <button
                    type="button"
                    className="button button-ghost button-small"
                    onClick={() => void clearKey()}
                    disabled={savingKey}
                  >
                    Clear saved key
                  </button>
                )}
              </div>
            </form>
          </div>

          <div className="image-models-block">
            <div className="image-subhead">
              <span>Models · quality-first fallback order</span>
              {exhaustedCount > 0 && <span className="image-key-status is-missing">{exhaustedCount} exhausted</span>}
            </div>
            <ol className="image-model-list">
              {draftModels.map((model, index) => {
                const state = config.models.find((entry) => entry.id === model.id);
                return (
                  <li key={model.id} className={`image-model-row${state?.exhausted ? ' is-exhausted' : ''}`}>
                    <div className="image-model-main">
                      <label className="image-model-enable" title={model.enabled ? 'Enabled' : 'Disabled'}>
                        <input
                          type="checkbox"
                          checked={model.enabled}
                          aria-label={`Enable ${model.id}`}
                          onChange={() => toggleModel(index)}
                        />
                        <span className="image-model-rank">{index + 1}</span>
                      </label>
                      <div className="image-model-body">
                        <code className="image-model-id">{model.id}</code>
                        {state?.exhausted && (
                          <span className="model-badge is-exhausted">
                            <AlertTriangle size={10} strokeWidth={2.2} /> Exhausted
                          </span>
                        )}
                        {state?.exhausted && state.exhaustedReason && (
                          <span className="image-model-reason">{state.exhaustedReason}</span>
                        )}
                      </div>
                    </div>
                    <div className="image-model-actions">
                      <button
                        type="button"
                        className="icon-button icon-button-small"
                        aria-label={`Move ${model.id} up`}
                        title="Higher priority"
                        disabled={index === 0}
                        onClick={() => moveModel(index, -1)}
                      >
                        <ChevronUp size={14} />
                      </button>
                      <button
                        type="button"
                        className="icon-button icon-button-small"
                        aria-label={`Move ${model.id} down`}
                        title="Lower priority"
                        disabled={index === draftModels.length - 1}
                        onClick={() => moveModel(index, 1)}
                      >
                        <ChevronDown size={14} />
                      </button>
                    </div>
                  </li>
                );
              })}
            </ol>
            <button
              type="button"
              className="button button-primary button-small button-full"
              disabled={!modelsDirty || savingModels || enabledCount === 0}
              onClick={() => void saveModels()}
            >
              {savingModels ? <Loader2 size={13} className="spin" /> : <Check size={13} />}
              Save model settings
            </button>
            <div className="image-model-footer-actions">
              <button
                type="button"
                className="button button-ghost button-small"
                disabled={exhaustedCount === 0 || savingModels}
                onClick={() => void resetExhausted()}
              >
                <RotateCcw size={12} /> Reset exhausted
              </button>
              <button
                type="button"
                className="button button-ghost button-small"
                disabled={savingModels}
                onClick={() => void restoreDefaults()}
              >
                Restore defaults
              </button>
            </div>
          </div>
        </>
      ) : null}

      {notice && <p className={notice.tone === 'error' ? 'inline-error' : 'image-panel-notice'}>{notice.message}</p>}
    </div>
  );
}

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Check, Eye, EyeOff, KeyRound, Loader2 } from 'lucide-react';
import { api, type ImageGenerationConfig } from '../api.ts';

interface ImageGenerationPanelProps {
  refreshKey: number;
}

const SOURCE_LABELS: Record<ImageGenerationConfig['apiToken']['source'], string> = {
  ui: 'saved in Stet',
  env: 'from the environment',
  none: 'not set',
};

export function ImageGenerationPanel({ refreshKey }: ImageGenerationPanelProps) {
  const [config, setConfig] = useState<ImageGenerationConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [accountDraft, setAccountDraft] = useState('');
  const [tokenDraft, setTokenDraft] = useState('');
  const [showToken, setShowToken] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'error' | 'info'; message: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      setConfig(await api.getImageGenerationConfig());
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : 'Could not load image settings.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  const saveCredentials = async (event: FormEvent) => {
    event.preventDefault();
    const accountId = accountDraft.trim();
    const apiToken = tokenDraft.trim();
    if (!accountId && !apiToken) {
      setNotice({ tone: 'error', message: 'Paste a Cloudflare account ID or API token first.' });
      return;
    }
    setSaving(true);
    setNotice(null);
    try {
      setConfig(
        await api.updateImageGenerationConfig({
          ...(accountId ? { accountId } : {}),
          ...(apiToken ? { apiToken } : {}),
        }),
      );
      setAccountDraft('');
      setTokenDraft('');
      setShowToken(false);
      setNotice({ tone: 'info', message: 'Cloudflare credentials saved on this computer.' });
    } catch (error) {
      setNotice({ tone: 'error', message: error instanceof Error ? error.message : 'The credentials could not be saved.' });
    } finally {
      setSaving(false);
    }
  };

  const clearCredentials = async () => {
    setSaving(true);
    setNotice(null);
    try {
      setConfig(await api.updateImageGenerationConfig({ clearCredentials: true }));
      setNotice({ tone: 'info', message: 'Saved credentials removed.' });
    } catch (error) {
      setNotice({ tone: 'error', message: error instanceof Error ? error.message : 'The saved credentials could not be removed.' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="image-gen-panel">
      <p className="panel-copy">
        Write <code className="marker-code">{'({[ description ]})'}</code> in a paragraph, then use{' '}
        <strong>Generate images</strong> above the page. Each marker is replaced in place by a FLUX.1 [schnell] image,
        with the description as alt text.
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
        <div className="image-key-block">
          <div className="image-subhead">
            <span>Cloudflare Workers AI · FLUX.1 schnell</span>
            <span className={`image-key-status${config.configured ? ' is-ready' : ' is-missing'}`}>
              {config.configured ? (
                <>
                  <Check size={11} strokeWidth={2.4} /> Ready
                </>
              ) : (
                <>Not configured</>
              )}
            </span>
          </div>
          <p className="panel-copy">
            Free Workers plan includes 10,000 neurons/day (roughly 50–170 images), no card required. In the Cloudflare
            dashboard open AI → Workers AI → Use REST API, copy the Account ID, and create an API token with Workers AI
            Read + Edit.
          </p>
          {config.accountId.configured && (
            <p className="panel-copy">
              Account ID: <code className="marker-code">{config.accountId.value}</code> ·{' '}
              {SOURCE_LABELS[config.accountId.source]}
              {config.apiToken.configured && (
                <>
                  {' '}
                  · Token: {config.apiToken.masked} · {SOURCE_LABELS[config.apiToken.source]}
                </>
              )}
            </p>
          )}
          <form className="image-key-form" onSubmit={(event) => void saveCredentials(event)}>
            <div className="image-key-input-row">
              <input
                className="image-key-input"
                type="text"
                value={accountDraft}
                placeholder={config.accountId.configured ? `Replace ${config.accountId.value}` : 'Cloudflare account ID'}
                aria-label="Cloudflare account ID"
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => {
                  setAccountDraft(event.target.value);
                  if (notice) setNotice(null);
                }}
              />
            </div>
            <div className="image-key-input-row">
              <input
                className="image-key-input"
                type={showToken ? 'text' : 'password'}
                value={tokenDraft}
                placeholder={config.apiToken.configured ? `Replace ${config.apiToken.masked}` : 'Workers AI API token'}
                aria-label="Cloudflare API token"
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => {
                  setTokenDraft(event.target.value);
                  if (notice) setNotice(null);
                }}
              />
              <button
                type="button"
                className="icon-button icon-button-small"
                aria-label={showToken ? 'Hide token' : 'Show token'}
                title={showToken ? 'Hide token' : 'Show token'}
                onClick={() => setShowToken((visible) => !visible)}
              >
                {showToken ? <EyeOff size={14} /> : <Eye size={14} />}
              </button>
            </div>
            <div className="image-key-actions">
              <button
                type="submit"
                className="button button-quiet button-small"
                disabled={saving || (!accountDraft.trim() && !tokenDraft.trim())}
              >
                {saving ? <Loader2 size={13} className="spin" /> : <KeyRound size={13} />}
                Save credentials
              </button>
              {(config.accountId.source === 'ui' || config.apiToken.source === 'ui') && (
                <button
                  type="button"
                  className="button button-ghost button-small"
                  onClick={() => void clearCredentials()}
                  disabled={saving}
                >
                  Clear saved credentials
                </button>
              )}
            </div>
          </form>
        </div>
      ) : null}

      {notice && <p className={notice.tone === 'error' ? 'inline-error' : 'image-panel-notice'}>{notice.message}</p>}
    </div>
  );
}

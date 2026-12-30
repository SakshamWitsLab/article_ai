import { useEffect, useMemo, useState, type KeyboardEvent } from 'react';
import {
  AlertTriangle,
  Check,
  CircleCheck,
  Clock,
  Copy,
  ExternalLink,
  Info,
  Loader2,
  Plug,
  Plus,
  RotateCcw,
  X,
} from 'lucide-react';
import {
  buildTransfer,
  countWords,
  extractPlainText,
  outlineFromDoc,
  preflightArticle,
  readingTime,
  type ArticleRecord,
  type TipTapDoc,
} from '@stet/shared';
import { api } from '../api.ts';
import { formatRelativeTime } from '../utils.ts';
import { ImageGenerationPanel } from './ImageGenerationPanel.tsx';

interface InspectorProps {
  doc: TipTapDoc;
  title: string;
  subtitle: string;
  tags: string[];
  article: ArticleRecord;
  onChangeTags: (tags: string[]) => void;
  onJumpToHeading: (index: number) => void;
  onClose: () => void;
  imageConfigRefreshKey: number;
}

function TagsEditor({ tags, onChange }: { tags: string[]; onChange: (tags: string[]) => void }) {
  const [draft, setDraft] = useState('');
  const [hint, setHint] = useState('');

  const addTags = (raw: string) => {
    const pieces = raw
      .split(',')
      .map((piece) => piece.trim().replace(/\s+/g, ' '))
      .filter(Boolean);
    if (pieces.length === 0) {
      setDraft('');
      return;
    }
    const next = [...tags];
    let message = '';
    for (const piece of pieces) {
      if (next.length >= 5) {
        message = 'Medium takes up to 5 tags.';
        break;
      }
      if (piece.length > 25) {
        message = 'Keep each tag to 25 characters or fewer.';
        continue;
      }
      if (next.some((tag) => tag.toLowerCase() === piece.toLowerCase())) continue;
      next.push(piece);
    }
    onChange(next);
    setDraft('');
    setHint(message);
  };

  const remove = (index: number) => {
    onChange(tags.filter((_, i) => i !== index));
    setHint('');
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter' || event.key === ',') {
      event.preventDefault();
      addTags(draft);
    } else if (event.key === 'Backspace' && draft === '' && tags.length > 0) {
      remove(tags.length - 1);
    }
  };

  return (
    <div className="tags-editor">
      <div className="tag-list">
        {tags.map((tag, index) => (
          <span className="tag-chip" key={`${tag}-${index}`}>
            {tag}
            <button type="button" aria-label={`Remove tag ${tag}`} onClick={() => remove(index)}>
              <X size={11} strokeWidth={2.2} />
            </button>
          </span>
        ))}
      </div>
      {tags.length < 5 && (
        <div className="tag-input-row">
          <Plus size={13} strokeWidth={2} aria-hidden />
          <input
            className="tag-input"
            value={draft}
            placeholder={tags.length === 0 ? 'Add a tag, press Enter' : 'Add another tag'}
            aria-label="Add a tag"
            onChange={(event) => {
              setDraft(event.target.value);
              if (hint) setHint('');
            }}
            onKeyDown={onKeyDown}
            onBlur={() => {
              if (draft.trim()) addTags(draft);
            }}
          />
          <span className="tag-count">{tags.length}/5</span>
        </div>
      )}
      {hint && <p className="tag-hint">{hint}</p>}
    </div>
  );
}

function PairingPanel({ article }: { article: ArticleRecord }) {
  const [pairing, setPairing] = useState<{ code: string; expiresAt: string } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [status, setStatus] = useState<'idle' | 'loading' | 'error'>('idle');
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!pairing) return undefined;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [pairing]);

  const secondsLeft = pairing ? Math.max(0, Math.floor((new Date(pairing.expiresAt).getTime() - now) / 1000)) : 0;
  const expired = Boolean(pairing) && secondsLeft <= 0;
  const minutes = Math.floor(secondsLeft / 60);
  const seconds = String(secondsLeft % 60).padStart(2, '0');

  const generate = async () => {
    setStatus('loading');
    setError('');
    setCopied(false);
    try {
      const result = await api.createPairingCode();
      setPairing(result);
      setStatus('idle');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not create a pairing code.');
      setStatus('error');
    }
  };

  const copy = async () => {
    if (!pairing) return;
    try {
      await navigator.clipboard.writeText(pairing.code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  const editedSinceTransfer = article.transferredAt && article.version > (article.transferredVersion ?? 0);

  return (
    <div className="pairing-panel">
      {article.transferredAt && (
        <div className="transfer-note">
          <div className="transfer-note-head">
            <CircleCheck size={15} strokeWidth={2} />
            <span>Sent to Medium {formatRelativeTime(article.transferredAt)}</span>
          </div>
          {article.mediumDraftUrl && (
            <a href={article.mediumDraftUrl} target="_blank" rel="noreferrer" className="text-link">
              Open the Medium draft <ExternalLink size={12} />
            </a>
          )}
          {editedSinceTransfer && <p className="transfer-subtle">This draft has changed since that transfer.</p>}
          {article.transferWarnings?.length > 0 && (
            <div className="transfer-warnings">
              <p className="transfer-warnings-title">
                <AlertTriangle size={12} aria-hidden />
                Last transfer reported {article.transferWarnings.length} warning{article.transferWarnings.length === 1 ? '' : 's'}
              </p>
              <ul>
                {article.transferWarnings.map((warning, index) => (
                  <li key={index}>{warning}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      <p className="panel-copy">
        Generate a one-time code, then enter it in the Stet extension on a Medium story editor. You review and publish in
        Medium yourself.
      </p>

      {pairing ? (
        <>
          <div className={`pairing-code${expired ? ' is-expired' : ''}`}>
            <span className="pairing-code-value">{pairing.code}</span>
            <button type="button" className="icon-button" onClick={copy} disabled={expired} aria-label="Copy pairing code" title="Copy code">
              {copied ? <Check size={15} /> : <Copy size={15} />}
            </button>
          </div>
          <div className="pairing-meta">
            {expired ? (
              <span>Code expired. Generate a new one.</span>
            ) : (
              <span>
                <Clock size={12} /> <span className="mono-num">{minutes}:{seconds}</span> left · single use
              </span>
            )}
          </div>
        </>
      ) : (
        <ol className="pairing-steps">
          <li>Open a new story in Medium and click the Stet extension.</li>
          <li>Paste a pairing code to connect it to this computer.</li>
          <li>Pick this draft, review the summary, and insert it into the Medium editor.</li>
        </ol>
      )}

      {status === 'error' && <p className="inline-error">{error}</p>}

      <button type="button" className="button button-quiet button-full" onClick={generate} disabled={status === 'loading'}>
        {status === 'loading' ? (
          <Loader2 size={14} className="spin" />
        ) : pairing ? (
          <RotateCcw size={14} />
        ) : (
          <Plug size={14} />
        )}
        {pairing ? 'Generate a new code' : 'Connect the extension'}
      </button>
    </div>
  );
}

export function Inspector({
  doc,
  title,
  subtitle,
  tags,
  article,
  onChangeTags,
  onJumpToHeading,
  onClose,
  imageConfigRefreshKey,
}: InspectorProps) {
  const plainText = useMemo(() => extractPlainText(doc), [doc]);
  const words = useMemo(() => countWords(plainText), [plainText]);
  const minutes = readingTime(words);
  const outline = useMemo(() => outlineFromDoc(doc), [doc]);
  const transfer = useMemo(() => buildTransfer(doc), [doc]);
  const preflight = useMemo(
    () => preflightArticle({ title, subtitle, tags, content: doc }),
    [title, subtitle, tags, doc],
  );
  const warnings = preflight.issues.filter((issue) => issue.severity === 'warning');
  const infos = preflight.issues.filter((issue) => issue.severity === 'info');

  return (
    <aside className="inspector" aria-label="Draft details">
      <div className="inspector-head">
        <h2 className="inspector-title">Draft details</h2>
        <button type="button" className="icon-button" onClick={onClose} aria-label="Close details panel">
          <X size={17} />
        </button>
      </div>

      <div className="inspector-scroll">
        <section className="panel-section">
          <div className="stats-row">
            <div className="stat">
              <span className="stat-value">{words.toLocaleString()}</span>
              <span className="stat-label">words</span>
            </div>
            <div className="stat">
              <span className="stat-value">{minutes}</span>
              <span className="stat-label">{minutes === 1 ? 'minute read' : 'minutes read'}</span>
            </div>
          </div>
          <div className="mini-stats">
            <span>{transfer.stats.blocks} blocks</span>
            {transfer.stats.images > 0 && <span>{transfer.stats.images} images</span>}
            {transfer.stats.codeBlocks > 0 && <span>{transfer.stats.codeBlocks} code</span>}
            {transfer.stats.formulas > 0 && <span>{transfer.stats.formulas} formulas</span>}
          </div>
        </section>

        <section className="panel-section">
          <h3 className="section-title">Tags</h3>
          <TagsEditor tags={tags} onChange={onChangeTags} />
        </section>

        <section className="panel-section">
          <h3 className="section-title">Outline</h3>
          {outline.length === 0 ? (
            <p className="panel-empty">Headings you add will collect here.</p>
          ) : (
            <ol className="outline-list">
              {outline.map((item) => (
                <li key={`${item.index}-${item.text}`}>
                  <button
                    type="button"
                    className={`outline-item outline-level-${item.level}`}
                    onClick={() => onJumpToHeading(item.index)}
                  >
                    {item.text}
                  </button>
                </li>
              ))}
            </ol>
          )}
        </section>

        <section className="panel-section">
          <div className="section-heading-row">
            <h3 className="section-title">Medium check</h3>
            <span className={`check-badge${warnings.length === 0 ? ' is-ready' : ''}`}>
              {warnings.length === 0 ? (
                <>
                  <Check size={12} strokeWidth={2.4} /> Ready
                </>
              ) : (
                <>
                  {warnings.length} {warnings.length === 1 ? 'warning' : 'warnings'}
                </>
              )}
            </span>
          </div>
          {preflight.issues.length === 0 ? (
            <p className="panel-empty">Everything in this draft has a place on Medium. Formulas will transfer as described below.</p>
          ) : (
            <ul className="issue-list">
              {[...warnings, ...infos].map((issue, index) => (
                <li key={`${issue.code}-${index}`} className={`issue issue-${issue.severity}`}>
                  {issue.severity === 'warning' ? (
                    <AlertTriangle size={14} strokeWidth={2} aria-hidden />
                  ) : (
                    <Info size={14} strokeWidth={2} aria-hidden />
                  )}
                  <span>{issue.message}</span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="panel-section">
          <h3 className="section-title">Image generation</h3>
          <ImageGenerationPanel refreshKey={imageConfigRefreshKey} />
        </section>

        <section className="panel-section">
          <h3 className="section-title">Send to Medium</h3>
          <PairingPanel article={article} />
        </section>
      </div>
    </aside>
  );
}

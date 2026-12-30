import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import katex from 'katex';
import { X } from 'lucide-react';

interface ModalProps {
  title: string;
  children: ReactNode;
  footer?: ReactNode;
  onClose: () => void;
  width?: 'narrow' | 'wide';
  labelledBy?: string;
}

export function Modal({ title, children, footer, onClose, width = 'narrow' }: ModalProps) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className={`modal modal-${width}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head">
          <h2 className="modal-title">{title}</h2>
          <button type="button" className="icon-button" aria-label="Close" onClick={onClose}>
            <X size={18} />
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}

export function ConfirmDialog({
  title,
  body,
  confirmLabel,
  onConfirm,
  onCancel,
}: {
  title: string;
  body: string;
  confirmLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <Modal
      title={title}
      onClose={onCancel}
      footer={
        <>
          <button type="button" className="button button-ghost" onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className="button button-danger" onClick={onConfirm} autoFocus>
            {confirmLabel}
          </button>
        </>
      }
    >
      <p className="modal-copy">{body}</p>
    </Modal>
  );
}

const MATH_EXAMPLES = ['E = mc^2', '\\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}', '\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}'];

export function MathDialog({
  mode,
  onApply,
  onClose,
}: {
  mode: 'inline' | 'block';
  onApply: (latex: string) => void;
  onClose: () => void;
}) {
  const [latex, setLatex] = useState('');
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const display = mode === 'block';

  useEffect(() => {
    const id = window.setTimeout(() => inputRef.current?.focus(), 30);
    return () => window.clearTimeout(id);
  }, []);

  const { html, error } = useMemo(() => {
    const source = latex.trim();
    if (!source) return { html: '', error: '' };
    try {
      return {
        html: katex.renderToString(source, { displayMode: display, throwOnError: true, strict: 'ignore' }),
        error: '',
      };
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : 'Could not parse that formula.';
      return { html: '', error: message.replace(/^KaTeX parse error:\s*/i, '') };
    }
  }, [latex, display]);

  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    const source = latex.trim();
    if (!source || error) return;
    onApply(source);
  };

  return (
    <Modal
      title={display ? 'Insert display formula' : 'Insert inline formula'}
      onClose={onClose}
      width="wide"
      footer={
        <>
          <span className="modal-hint">
            {display ? 'Becomes an image on Medium.' : 'Becomes Unicode text on Medium.'}
          </span>
          <button type="button" className="button button-ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form="math-form" className="button button-primary" disabled={!latex.trim() || Boolean(error)}>
            {display ? 'Insert formula' : 'Insert inline'}
          </button>
        </>
      }
    >
      <form id="math-form" className="math-dialog" onSubmit={submit}>
        <label className="field-label" htmlFor="math-latex">
          LaTeX
        </label>
        <textarea
          id="math-latex"
          ref={inputRef}
          className="math-textarea"
          rows={3}
          spellCheck={false}
          value={latex}
          placeholder={display ? 'E = mc^2' : 'x^2 + y^2 = r^2'}
          onChange={(event) => setLatex(event.target.value)}
          onKeyDown={(event) => {
            if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
              event.preventDefault();
              submit();
            }
          }}
        />
        <div className="math-examples">
          <span>Try</span>
          {MATH_EXAMPLES.map((example) => (
            <button key={example} type="button" className="math-example" onClick={() => setLatex(example)}>
              {example}
            </button>
          ))}
        </div>
        <div className="field-label">Preview</div>
        <div className={`math-preview-box${display ? ' is-display' : ''}`}>
          {error ? (
            <p className="math-error">{error}</p>
          ) : html ? (
            <div dangerouslySetInnerHTML={{ __html: html }} />
          ) : (
            <p className="math-placeholder">Your formula will appear here.</p>
          )}
        </div>
      </form>
    </Modal>
  );
}

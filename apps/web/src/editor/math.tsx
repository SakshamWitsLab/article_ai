import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { InputRule, Node, mergeAttributes } from '@tiptap/core';
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from '@tiptap/react';
import katex from 'katex';

function renderKatex(latex: string, displayMode: boolean): string {
  const source = latex.trim() || '\\text{formula}';
  try {
    return katex.renderToString(source, {
      displayMode,
      throwOnError: false,
      strict: 'ignore',
      trust: false,
      output: 'htmlAndMathml',
    });
  } catch {
    return `<code>${source.replace(/[<>&]/g, (ch) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' })[ch] ?? ch)}</code>`;
  }
}

function MathNodeViewInner({ node, updateAttributes, deleteNode, editor, selected, display }: NodeViewProps & { display: boolean }) {
  const latex = String(node.attrs.latex ?? '');
  const [editing, setEditing] = useState(latex.trim() === '');
  const [draft, setDraft] = useState(latex);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (editing) {
      const id = window.setTimeout(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      }, 0);
      return () => window.clearTimeout(id);
    }
    setDraft(latex);
    return undefined;
  }, [editing, latex]);

  const rendered = useMemo(() => renderKatex(latex, display), [latex, display]);
  const preview = useMemo(() => (editing ? renderKatex(draft, false) : ''), [draft, editing]);

  const commit = () => {
    const value = draft.trim();
    if (!value) {
      if (latex.trim()) {
        setDraft(latex);
        setEditing(false);
      } else {
        deleteNode();
      }
      return;
    }
    if (value !== latex) updateAttributes({ latex: value });
    setEditing(false);
  };

  const cancel = () => {
    if (latex.trim()) {
      setDraft(latex);
      setEditing(false);
    } else {
      deleteNode();
    }
  };

  const onInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    event.stopPropagation();
    if (event.key === 'Enter') {
      event.preventDefault();
      commit();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      cancel();
    }
  };

  return (
    <NodeViewWrapper
      as={display ? 'div' : 'span'}
      className={[
        display ? 'math-block-node' : 'math-inline-node',
        selected ? 'is-selected' : '',
        editing ? 'is-editing' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      data-math-block={display ? 'true' : undefined}
      data-math-inline={display ? undefined : 'true'}
      contentEditable={false}
      data-latex={latex}
    >
      {editing ? (
        <span className="math-edit" onMouseDown={(event) => event.stopPropagation()}>
          <span className="math-preview" dangerouslySetInnerHTML={{ __html: preview }} />
          <input
            ref={inputRef}
            className="math-input"
            value={draft}
            spellCheck={false}
            autoComplete="off"
            placeholder={display ? 'E = mc^2' : 'x^2 + y^2 = r^2'}
            aria-label="LaTeX formula"
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={onInputKeyDown}
          />
          <button
            type="button"
            className="math-done"
            onMouseDown={(event) => event.preventDefault()}
            onClick={commit}
          >
            Done
          </button>
        </span>
      ) : (
        <span
          className="math-render"
          role="button"
          tabIndex={-1}
          title={editor.isEditable ? 'Click to edit formula' : undefined}
          onClick={() => {
            if (editor.isEditable) {
              setDraft(latex);
              setEditing(true);
            }
          }}
          dangerouslySetInnerHTML={{ __html: rendered }}
        />
      )}
    </NodeViewWrapper>
  );
}

function createMathView(display: boolean) {
  return function BoundMathNodeView(props: NodeViewProps) {
    return <MathNodeViewInner {...props} display={display} />;
  };
}

export const MathInline = Node.create({
  name: 'mathInline',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,

  addAttributes() {
    return {
      latex: { default: '' },
    };
  },

  parseHTML() {
    return [{ tag: 'span[data-math-inline]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ['span', mergeAttributes(HTMLAttributes, { 'data-math-inline': 'true' }), String(HTMLAttributes.latex ?? '')];
  },

  addNodeView() {
    return ReactNodeViewRenderer(createMathView(false), { stopEvent: () => true });
  },

  addInputRules() {
    const type = this.type;
    return [
      new InputRule({
        // A pair of single-dollar delimiters with non-space content. Using a
        // raw InputRule consumes both delimiters; nodeInputRule would leave
        // the surrounding `$` characters in the paragraph.
        find: /\$([^$\s](?:[^$\n]*[^$\s])?)\$$/,
        handler: ({ state, range, match }) => {
          const latex = (match[1] ?? '').trim();
          if (!latex) return null;
          state.tr.replaceWith(range.from, range.to, type.create({ latex }));
        },
      }),
    ];
  },
});

export const MathBlock = Node.create({
  name: 'mathBlock',
  group: 'block',
  atom: true,
  selectable: true,

  addAttributes() {
    return {
      latex: { default: '' },
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-math-block]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-math-block': 'true' }), String(HTMLAttributes.latex ?? '')];
  },

  addNodeView() {
    return ReactNodeViewRenderer(createMathView(true), { stopEvent: () => true });
  },
});

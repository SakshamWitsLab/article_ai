import { useEffect, useReducer, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { Editor } from '@tiptap/core';
import {
  Bold,
  Code,
  Image as ImageIcon,
  Italic,
  Link2,
  List,
  ListOrdered,
  Loader2,
  Redo2,
  Sigma,
  Sparkles,
  Strikethrough,
  Undo2,
  Unlink,
} from 'lucide-react';
import { normalizeHref } from '../utils.ts';

export function useEditorTick(editor: Editor): void {
  const [, force] = useReducer((value: number) => value + 1, 0);
  useEffect(() => {
    const handler = () => force();
    editor.on('transaction', handler);
    editor.on('selectionUpdate', handler);
    editor.on('focus', handler);
    editor.on('blur', handler);
    return () => {
      editor.off('transaction', handler);
      editor.off('selectionUpdate', handler);
      editor.off('focus', handler);
      editor.off('blur', handler);
    };
  }, [editor]);
}

function ToolButton({
  label,
  active = false,
  disabled = false,
  onClick,
  children,
}: {
  label: string;
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className={`tool-button${active ? ' is-active' : ''}`}
      title={label}
      aria-label={label}
      aria-pressed={active}
      disabled={disabled}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

const LANGUAGES = [
  { value: '', label: 'Plain text' },
  { value: 'javascript', label: 'JavaScript' },
  { value: 'typescript', label: 'TypeScript' },
  { value: 'python', label: 'Python' },
  { value: 'bash', label: 'Shell' },
  { value: 'json', label: 'JSON' },
  { value: 'sql', label: 'SQL' },
  { value: 'xml', label: 'HTML / XML' },
  { value: 'css', label: 'CSS' },
  { value: 'java', label: 'Java' },
  { value: 'c', label: 'C' },
  { value: 'cpp', label: 'C++' },
  { value: 'go', label: 'Go' },
  { value: 'rust', label: 'Rust' },
  { value: 'markdown', label: 'Markdown' },
  { value: 'yaml', label: 'YAML' },
];

export interface EditorToolbarProps {
  editor: Editor;
  uploading: number;
  onPickImage: () => void;
  onOpenMath: (mode: 'inline' | 'block') => void;
  imageMarkerCount?: number;
  generatingImages?: boolean;
  onGenerateImages?: () => void;
}

export function EditorToolbar({
  editor,
  uploading,
  onPickImage,
  onOpenMath,
  imageMarkerCount = 0,
  generatingImages = false,
  onGenerateImages,
}: EditorToolbarProps) {
  useEditorTick(editor);
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkUrl, setLinkUrl] = useState('');
  const linkInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (linkOpen) {
      setLinkUrl(String(editor.getAttributes('link').href ?? ''));
      const id = window.setTimeout(() => {
        linkInputRef.current?.focus();
        linkInputRef.current?.select();
      }, 0);
      return () => window.clearTimeout(id);
    }
    return undefined;
  }, [linkOpen, editor]);

  const blockValue = editor.isActive('codeBlock')
    ? 'code'
    : editor.isActive('heading', { level: 2 })
      ? 'h2'
      : editor.isActive('heading', { level: 3 })
        ? 'h3'
        : editor.isActive('blockquote')
          ? 'quote'
          : 'paragraph';

  const setBlock = (value: string) => {
    const chain = editor.chain().focus();
    if (value === 'paragraph') chain.setParagraph().run();
    else if (value === 'h2') chain.setHeading({ level: 2 }).run();
    else if (value === 'h3') chain.setHeading({ level: 3 }).run();
    else if (value === 'quote') chain.toggleBlockquote().run();
    else if (value === 'code') chain.toggleCodeBlock().run();
  };

  const applyLink = (event?: FormEvent) => {
    event?.preventDefault();
    const href = normalizeHref(linkUrl);
    if (!href) {
      editor.chain().focus().extendMarkRange('link').unsetLink().run();
    } else {
      editor.chain().focus().extendMarkRange('link').setLink({ href }).run();
    }
    setLinkOpen(false);
  };

  const canLink = !editor.state.selection.empty || editor.isActive('link');
  const codeLanguage = String(editor.getAttributes('codeBlock').language ?? '');

  return (
    <div className="format-bar" role="toolbar" aria-label="Formatting">
      <div className="format-bar-inner">
        <select
          className="block-select"
          aria-label="Block type"
          value={blockValue}
          onChange={(event) => setBlock(event.target.value)}
        >
          <option value="paragraph">Text</option>
          <option value="h2">Heading</option>
          <option value="h3">Subheading</option>
          <option value="quote">Quote</option>
          <option value="code">Code block</option>
        </select>

        <span className="tool-divider" />

        <ToolButton label="Bold (⌘B)" active={editor.isActive('bold')} onClick={() => editor.chain().focus().toggleBold().run()}>
          <Bold size={16} strokeWidth={2} />
        </ToolButton>
        <ToolButton label="Italic (⌘I)" active={editor.isActive('italic')} onClick={() => editor.chain().focus().toggleItalic().run()}>
          <Italic size={16} strokeWidth={2} />
        </ToolButton>
        <ToolButton label="Strikethrough" active={editor.isActive('strike')} onClick={() => editor.chain().focus().toggleStrike().run()}>
          <Strikethrough size={16} strokeWidth={2} />
        </ToolButton>
        <ToolButton label="Inline code" active={editor.isActive('code')} onClick={() => editor.chain().focus().toggleCode().run()}>
          <Code size={16} strokeWidth={2} />
        </ToolButton>

        <div className="toolbar-link-wrap">
          <ToolButton
            label={editor.isActive('link') ? 'Edit link' : 'Add link'}
            active={editor.isActive('link') || linkOpen}
            disabled={!canLink}
            onClick={() => setLinkOpen((open) => !open)}
          >
            <Link2 size={16} strokeWidth={2} />
          </ToolButton>
          {linkOpen && (
            <form className="link-popover" onSubmit={applyLink}>
              <input
                ref={linkInputRef}
                className="link-input"
                value={linkUrl}
                placeholder="Paste or type a link"
                aria-label="Link URL"
                onChange={(event) => setLinkUrl(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    event.preventDefault();
                    setLinkOpen(false);
                    editor.commands.focus();
                  }
                }}
              />
              <button type="submit" className="link-apply">
                {linkUrl.trim() ? 'Apply' : 'Remove'}
              </button>
            </form>
          )}
        </div>

        <span className="tool-divider" />

        <ToolButton label="Bulleted list" active={editor.isActive('bulletList')} onClick={() => editor.chain().focus().toggleBulletList().run()}>
          <List size={16} strokeWidth={2} />
        </ToolButton>
        <ToolButton label="Numbered list" active={editor.isActive('orderedList')} onClick={() => editor.chain().focus().toggleOrderedList().run()}>
          <ListOrdered size={16} strokeWidth={2} />
        </ToolButton>

        <span className="tool-divider" />

        <ToolButton label="Insert image" onClick={onPickImage}>
          {uploading > 0 ? <Loader2 size={16} className="spin" /> : <ImageIcon size={16} strokeWidth={2} />}
        </ToolButton>
        <ToolButton label="Insert display formula" onClick={() => onOpenMath('block')}>
          <Sigma size={16} strokeWidth={2} />
          <span className="tool-glyph">block</span>
        </ToolButton>
        <ToolButton label="Insert inline formula" onClick={() => onOpenMath('inline')}>
          <Sigma size={16} strokeWidth={2} />
          <span className="tool-glyph">inline</span>
        </ToolButton>

        {imageMarkerCount > 0 && onGenerateImages && (
          <>
            <span className="tool-divider" />
            <button
              type="button"
              className="tool-generate-button"
              title="Generate images for every ({[ ... ]}) marker"
              aria-label={generatingImages ? 'Generating images' : 'Generate images'}
              disabled={generatingImages}
              onMouseDown={(event) => event.preventDefault()}
              onClick={onGenerateImages}
            >
              {generatingImages ? (
                <Loader2 size={15} className="spin" />
              ) : (
                <Sparkles size={15} strokeWidth={2} />
              )}
              <span className="tool-generate-label">{generatingImages ? 'Generating…' : 'Generate images'}</span>
              {!generatingImages && <span className="tool-generate-count">{imageMarkerCount}</span>}
            </button>
          </>
        )}

        {editor.isActive('codeBlock') && (
          <>
            <span className="tool-divider" />
            <select
              className="language-select"
              aria-label="Code language"
              value={LANGUAGES.some((language) => language.value === codeLanguage) ? codeLanguage : ''}
              onChange={(event) =>
                editor.chain().focus().updateAttributes('codeBlock', { language: event.target.value || null }).run()
              }
            >
              {LANGUAGES.map((language) => (
                <option key={language.value} value={language.value}>
                  {language.label}
                </option>
              ))}
            </select>
          </>
        )}

        <span className="toolbar-spacer" />

        <ToolButton label="Undo (⌘Z)" disabled={!editor.can().undo()} onClick={() => editor.chain().focus().undo().run()}>
          <Undo2 size={16} strokeWidth={2} />
        </ToolButton>
        <ToolButton label="Redo (⇧⌘Z)" disabled={!editor.can().redo()} onClick={() => editor.chain().focus().redo().run()}>
          <Redo2 size={16} strokeWidth={2} />
        </ToolButton>
      </div>
    </div>
  );
}

export function BubbleToolbar({ editor }: { editor: Editor }) {
  useEditorTick(editor);
  const [linkOpen, setLinkOpen] = useState(false);
  const [url, setUrl] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (linkOpen) {
      setUrl(String(editor.getAttributes('link').href ?? ''));
      const id = window.setTimeout(() => inputRef.current?.focus(), 0);
      return () => window.clearTimeout(id);
    }
    return undefined;
  }, [linkOpen, editor]);

  const apply = () => {
    const href = normalizeHref(url);
    if (href) editor.chain().focus().extendMarkRange('link').setLink({ href }).run();
    else editor.chain().focus().extendMarkRange('link').unsetLink().run();
    setLinkOpen(false);
    setUrl('');
  };

  if (linkOpen) {
    return (
      <div className="bubble-menu bubble-link-form">
        <input
          ref={inputRef}
          className="bubble-input"
          value={url}
          placeholder="Paste a link"
          aria-label="Link URL"
          onChange={(event) => setUrl(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              apply();
            } else if (event.key === 'Escape') {
              event.preventDefault();
              setLinkOpen(false);
            }
          }}
        />
        <button type="button" className="bubble-apply" onMouseDown={(event) => event.preventDefault()} onClick={apply}>
          Apply
        </button>
      </div>
    );
  }

  return (
    <div className="bubble-menu">
      <button
        type="button"
        className={`bubble-button${editor.isActive('bold') ? ' is-active' : ''}`}
        title="Bold"
        aria-label="Bold"
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => editor.chain().focus().toggleBold().run()}
      >
        <Bold size={15} />
      </button>
      <button
        type="button"
        className={`bubble-button${editor.isActive('italic') ? ' is-active' : ''}`}
        title="Italic"
        aria-label="Italic"
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => editor.chain().focus().toggleItalic().run()}
      >
        <Italic size={15} />
      </button>
      <button
        type="button"
        className={`bubble-button${editor.isActive('strike') ? ' is-active' : ''}`}
        title="Strikethrough"
        aria-label="Strikethrough"
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => editor.chain().focus().toggleStrike().run()}
      >
        <Strikethrough size={15} />
      </button>
      <button
        type="button"
        className={`bubble-button${editor.isActive('code') ? ' is-active' : ''}`}
        title="Inline code"
        aria-label="Inline code"
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => editor.chain().focus().toggleCode().run()}
      >
        <Code size={15} />
      </button>
      <span className="bubble-divider" />
      {editor.isActive('link') ? (
        <>
          <button
            type="button"
            className="bubble-button is-active"
            title="Edit link"
            aria-label="Edit link"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => setLinkOpen(true)}
          >
            <Link2 size={15} />
          </button>
          <button
            type="button"
            className="bubble-button"
            title="Remove link"
            aria-label="Remove link"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => editor.chain().focus().extendMarkRange('link').unsetLink().run()}
          >
            <Unlink size={15} />
          </button>
        </>
      ) : (
        <button
          type="button"
          className="bubble-button"
          title="Add link"
          aria-label="Add link"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => setLinkOpen(true)}
        >
          <Link2 size={15} />
        </button>
      )}
    </div>
  );
}

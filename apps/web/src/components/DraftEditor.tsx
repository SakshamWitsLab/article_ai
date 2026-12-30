import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type RefObject,
} from 'react';
import { BubbleMenu, EditorContent, useEditor } from '@tiptap/react';
import { isTextSelection, type Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import Link from '@tiptap/extension-link';
import Placeholder from '@tiptap/extension-placeholder';
import CodeBlockLowlight from '@tiptap/extension-code-block-lowlight';
import { common, createLowlight } from 'lowlight';
import {
  AlertTriangle,
  Archive,
  Check,
  Copy,
  FileCode,
  FileJson,
  FileText,
  Loader2,
  Menu,
  MoreHorizontal,
  PanelRight,
  Sparkles,
  X,
} from 'lucide-react';
import { collectImageMarkers, type ArticleRecord, type TipTapDoc } from '@stet/shared';
import { ApiError, api } from '../api.ts';
import { cx } from '../utils.ts';
import { ImageBlock } from '../editor/ImageBlock.tsx';
import { MathBlock, MathInline } from '../editor/math.tsx';
import { createSlashExtension, type SlashActions } from '../editor/SlashCommand.tsx';
import { BubbleToolbar, EditorToolbar } from './EditorToolbar.tsx';
import { Inspector } from './Inspector.tsx';
import { MathDialog } from './Dialogs.tsx';

const lowlight = createLowlight(common);
const ACCEPTED_IMAGES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
const SAVE_DEBOUNCE_MS = 700;
const SAVE_MAX_WAIT_MS = 2000;

type SaveState = 'saved' | 'dirty' | 'saving' | 'error' | 'conflict';
type ExportFormat = 'md' | 'html' | 'json';

interface DraftEditorProps {
  article: ArticleRecord;
  onSaved: (article: ArticleRecord) => void;
  onArchive: () => Promise<void> | void;
  onDuplicate: () => Promise<void> | void;
  onReload: () => void;
  flushRef: RefObject<(() => Promise<void>) | null>;
  onOpenSidebar: () => void;
  inspectorOpen: boolean;
  onInspectorOpenChange: (open: boolean) => void;
}

function useAutoGrow(ref: RefObject<HTMLTextAreaElement | null>, value: string) {
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    element.style.height = 'auto';
    element.style.height = `${element.scrollHeight}px`;
  }, [ref, value]);
}

export function DraftEditor({
  article,
  onSaved,
  onArchive,
  onDuplicate,
  onReload,
  flushRef,
  onOpenSidebar,
  inspectorOpen,
  onInspectorOpenChange,
}: DraftEditorProps) {
  const [title, setTitle] = useState(article.title);
  const [subtitle, setSubtitle] = useState(article.subtitle);
  const [tags, setTags] = useState<string[]>(article.tags);
  const [doc, setDoc] = useState<TipTapDoc>(article.content);
  const [saveState, setSaveState] = useState<SaveState>('saved');
  const [saveError, setSaveError] = useState('');
  const [uploading, setUploading] = useState(0);
  const [generatingImages, setGeneratingImages] = useState<{ total: number } | null>(null);
  const [imageConfigVersion, setImageConfigVersion] = useState(0);
  const [mathMode, setMathMode] = useState<'inline' | 'block' | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [toast, setToast] = useState<{ message: string; tone: 'error' | 'info' } | null>(null);

  const titleValueRef = useRef(article.title);
  const subtitleValueRef = useRef(article.subtitle);
  const tagsValueRef = useRef(article.tags);
  const contentRef = useRef(article.content);
  const versionRef = useRef(article.version);
  const conflictVersionRef = useRef(article.version);
  const conflictRef = useRef(false);
  const revRef = useRef(0);
  const savedRevRef = useRef(0);
  const chainRef = useRef<Promise<void>>(Promise.resolve());
  const timerRef = useRef<number | null>(null);
  const maxTimerRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const onSavedRef = useRef(onSaved);
  onSavedRef.current = onSaved;
  const scheduleSaveRef = useRef<(() => void) | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const titleElRef = useRef<HTMLTextAreaElement>(null);
  const subtitleElRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const actionsRef = useRef<SlashActions>({ pickImage: () => {}, openMath: () => {} });
  const onDocChangeRef = useRef<(next: TipTapDoc) => void>(() => {});
  const uploadFilesRef = useRef<(files: File[], position?: number) => void>(() => {});
  const imageMarkerCount = useMemo(() => collectImageMarkers(doc).length, [doc]);

  useAutoGrow(titleElRef, title);
  useAutoGrow(subtitleElRef, subtitle);

  useEffect(() => {
    document.title = title.trim() ? `${title.trim()} — Stet` : 'Stet';
    return () => {
      document.title = 'Stet';
    };
  }, [title]);

  const showToast = useCallback((message: string, tone: 'error' | 'info' = 'error') => {
    setToast({ message, tone });
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 4500);
  }, []);

  const enqueueSave = useCallback(async (): Promise<void> => {
    if (conflictRef.current) return;
    const run = async () => {
      const targetRev = revRef.current;
      if (targetRev <= savedRevRef.current || conflictRef.current) return;
      setSaveState('saving');
      try {
        const updated = await api.updateArticle(article.id, {
          title: titleValueRef.current,
          subtitle: subtitleValueRef.current,
          content: contentRef.current,
          tags: tagsValueRef.current,
          baseVersion: versionRef.current,
        });
        versionRef.current = updated.version;
        savedRevRef.current = targetRev;
        onSavedRef.current(updated);
        if (revRef.current > savedRevRef.current) {
          setSaveState('dirty');
          scheduleSaveRef.current?.();
        } else {
          setSaveState('saved');
        }
      } catch (error) {
        if (error instanceof ApiError && error.status === 409) {
          const current = error.payload.article as ArticleRecord | undefined;
          if (current) conflictVersionRef.current = current.version;
          conflictRef.current = true;
          setSaveState('conflict');
        } else {
          setSaveError(error instanceof Error ? error.message : 'The draft could not be saved.');
          setSaveState('error');
        }
      }
    };
    const next = chainRef.current.then(run, run);
    chainRef.current = next.then(
      () => undefined,
      () => undefined,
    );
    await next;
  }, [article.id]);

  const scheduleSave = useCallback(() => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      if (maxTimerRef.current !== null) {
        window.clearTimeout(maxTimerRef.current);
        maxTimerRef.current = null;
      }
      void enqueueSave();
    }, SAVE_DEBOUNCE_MS);
    // Continuous typing keeps resetting the debounce. Save anyway once input
    // has been flowing for a couple of seconds so nothing stays unsaved.
    if (maxTimerRef.current === null) {
      maxTimerRef.current = window.setTimeout(() => {
        maxTimerRef.current = null;
        if (timerRef.current !== null) {
          window.clearTimeout(timerRef.current);
          timerRef.current = null;
        }
        void enqueueSave();
      }, SAVE_MAX_WAIT_MS);
    }
  }, [enqueueSave]);
  scheduleSaveRef.current = scheduleSave;

  const markDirty = useCallback(() => {
    revRef.current += 1;
    if (conflictRef.current) return;
    setSaveState((previous) => (previous === 'saving' ? previous : 'dirty'));
    scheduleSave();
  }, [scheduleSave]);

  const flush = useCallback(async () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (maxTimerRef.current !== null) {
      window.clearTimeout(maxTimerRef.current);
      maxTimerRef.current = null;
    }
    await enqueueSave();
    await chainRef.current;
    if (conflictRef.current) throw new Error('Resolve the save conflict before leaving this draft.');
  }, [enqueueSave]);

  useEffect(() => {
    flushRef.current = flush;
    return () => {
      if (flushRef.current === flush) flushRef.current = null;
    };
  }, [flush, flushRef]);

  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (revRef.current > savedRevRef.current) {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', beforeUnload);
    return () => {
      window.removeEventListener('beforeunload', beforeUnload);
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      if (maxTimerRef.current !== null) window.clearTimeout(maxTimerRef.current);
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  const slashExtension = useMemo(
    () =>
      createSlashExtension({
        pickImage: () => actionsRef.current.pickImage(),
        openMath: (mode) => actionsRef.current.openMath(mode),
      }),
    [],
  );

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        codeBlock: false,
        heading: { levels: [2, 3] },
      }),
      Link.configure({
        openOnClick: false,
        autolink: true,
        linkOnPaste: true,
        HTMLAttributes: { rel: 'noopener noreferrer nofollow', target: '_blank' },
      }),
      Placeholder.configure({
        placeholder: 'Start writing, or type / for headings, images, formulas and more…',
      }),
      CodeBlockLowlight.configure({ lowlight }),
      ImageBlock,
      MathInline,
      MathBlock,
      slashExtension,
    ],
    content: article.content,
    editorProps: {
      attributes: {
        class: 'prose-editor',
        spellcheck: 'true',
        autocapitalize: 'sentences',
      },
      handleDrop(view, event, _slice, moved) {
        if (moved) return false;
        const files = Array.from(event.dataTransfer?.files ?? []).filter((file) => file.type.startsWith('image/'));
        if (files.length === 0) return false;
        event.preventDefault();
        const position = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos;
        uploadFilesRef.current(files, position);
        return true;
      },
      handlePaste(view, event) {
        const files = Array.from(event.clipboardData?.files ?? []).filter((file) => file.type.startsWith('image/'));
        if (files.length === 0) return false;
        event.preventDefault();
        uploadFilesRef.current(files, view.state.selection.from);
        return true;
      },
    },
    onUpdate: ({ editor: current }) => {
      onDocChangeRef.current(current.getJSON() as TipTapDoc);
    },
  });

  onDocChangeRef.current = (next) => {
    contentRef.current = next;
    setDoc(next);
    markDirty();
  };

  useEffect(() => {
    actionsRef.current = {
      pickImage: () => fileInputRef.current?.click(),
      openMath: (mode) => setMathMode(mode),
    };
  }, []);

  useEffect(() => {
    if (!menuOpen) return undefined;
    const onPointerDown = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) setMenuOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen]);

  const uploadFiles = useCallback(
    (files: File[], position?: number) => {
      if (!editor || files.length === 0) return;
      const images = files.filter((file) => ACCEPTED_IMAGES.has(file.type));
      if (images.length === 0) {
        showToast('Only PNG, JPEG, WebP or GIF images can be added.');
        return;
      }
      if (images.some((file) => file.size > MAX_IMAGE_BYTES)) {
        showToast('Images must be smaller than 15 MB.');
        return;
      }
      setUploading((count) => count + images.length);
      void (async () => {
        const results = await Promise.allSettled(images.map((file) => api.uploadAsset(file)));
        const nodes = results.flatMap((result) =>
          result.status === 'fulfilled'
            ? [
                {
                  type: 'imageBlock',
                  attrs: { assetId: result.value.id, alt: '', caption: '' },
                },
              ]
            : [],
        );
        const failures = results.filter((result) => result.status === 'rejected') as PromiseRejectedResult[];
        if (nodes.length > 0) {
          if (position !== undefined) {
            editor.chain().focus().insertContentAt(position, nodes).run();
          } else {
            editor.chain().focus().insertContent(nodes).run();
          }
        }
        if (failures.length > 0) {
          const first = failures[0]?.reason;
          showToast(first instanceof Error ? first.message : 'An image could not be uploaded.');
        }
        setUploading((count) => Math.max(0, count - images.length));
      })();
    },
    [editor, showToast],
  );
  uploadFilesRef.current = uploadFiles;

  const handleGenerateImages = async () => {
    if (!editor || generatingImages) return;
    const pending = collectImageMarkers(contentRef.current);
    if (pending.length === 0) {
      showToast('Add an image marker like ({[ description ]}) to a paragraph first.', 'info');
      return;
    }
    setGeneratingImages({ total: pending.length });
    try {
      try {
        await flush();
      } catch {
        return;
      }
      const result = await api.generateImages(article.id, { baseVersion: versionRef.current });
      if (result.generated.length > 0) {
        contentRef.current = result.article.content;
        editor.commands.setContent(result.article.content, false);
        setDoc(result.article.content);
        versionRef.current = result.article.version;
        revRef.current += 1;
        savedRevRef.current = revRef.current;
        setSaveState('saved');
        onSaved(result.article);
      }
      setImageConfigVersion((value) => value + 1);
      if (result.failed.length > 0) {
        const detail = result.failed.map((item) => `${item.description}: ${item.error}`).join(' · ');
        showToast(
          result.generated.length > 0
            ? `Generated ${result.generated.length} of ${result.markersFound} images. Failed — ${detail}`
            : `No images generated. ${detail}`,
          'error',
        );
      } else {
        showToast(
          `Generated ${result.generated.length} image${result.generated.length === 1 ? '' : 's'} and replaced the marker${result.generated.length === 1 ? '' : 's'}.`,
          'info',
        );
      }
    } catch (error) {
      setImageConfigVersion((value) => value + 1);
      showToast(error instanceof Error ? error.message : 'Images could not be generated.', 'error');
    } finally {
      setGeneratingImages(null);
    }
  };

  const handleTitleChange = (event: ChangeEvent<HTMLTextAreaElement>) => {
    const value = event.target.value.slice(0, 200);
    titleValueRef.current = value;
    setTitle(value);
    markDirty();
  };

  const handleSubtitleChange = (event: ChangeEvent<HTMLTextAreaElement>) => {
    const value = event.target.value.slice(0, 300);
    subtitleValueRef.current = value;
    setSubtitle(value);
    markDirty();
  };

  const handleTagsChange = useCallback(
    (next: string[]) => {
      tagsValueRef.current = next;
      setTags(next);
      markDirty();
    },
    [markDirty],
  );

  const applyMath = (latex: string) => {
    if (!editor || !mathMode) return;
    if (mathMode === 'block') {
      editor.chain().focus().insertContent([{ type: 'mathBlock', attrs: { latex } }, { type: 'paragraph' }]).run();
    } else {
      editor.chain().focus().insertContent({ type: 'mathInline', attrs: { latex } }).run();
    }
    setMathMode(null);
  };

  const jumpToHeading = (index: number) => {
    const headings = document.querySelectorAll<HTMLElement>('.paper .ProseMirror h2, .paper .ProseMirror h3');
    headings[index]?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  const runExport = async (format: ExportFormat) => {
    setMenuOpen(false);
    try {
      await flush();
    } catch {
      return;
    }
    const anchor = document.createElement('a');
    anchor.href = `/api/articles/${encodeURIComponent(article.id)}/export?format=${format}`;
    anchor.rel = 'noopener';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  };

  const handleMenuDuplicate = async () => {
    setMenuOpen(false);
    try {
      await flush();
    } catch {
      return;
    }
    await onDuplicate();
  };

  const handleMenuArchive = async () => {
    setMenuOpen(false);
    try {
      await flush();
    } catch {
      return;
    }
    await onArchive();
  };

  const resolveConflict = () => {
    conflictRef.current = false;
    versionRef.current = conflictVersionRef.current;
    setSaveState('dirty');
    void enqueueSave();
  };

  const saveLabel = (() => {
    switch (saveState) {
      case 'saving':
        return 'Saving…';
      case 'dirty':
        return 'Unsaved changes';
      case 'error':
        return 'Not saved';
      case 'conflict':
        return 'Needs attention';
      default:
        return 'All changes saved';
    }
  })();

  return (
    <>
      <div className="editor-column">
        <header className="topbar">
          <div className="topbar-left">
            <button type="button" className="icon-button mobile-menu-button" onClick={onOpenSidebar} aria-label="Open drafts">
              <Menu size={19} />
            </button>
            {saveState === 'error' ? (
              <button type="button" className="save-status is-error" onClick={() => void enqueueSave()} title={saveError}>
                <AlertTriangle size={14} />
                <span>Not saved · Retry</span>
              </button>
            ) : (
              <div className={`save-status is-${saveState}`} title={saveLabel}>
                {saveState === 'saving' ? (
                  <Loader2 size={14} className="spin" />
                ) : saveState === 'saved' ? (
                  <Check size={14} strokeWidth={2.4} />
                ) : saveState === 'conflict' ? (
                  <AlertTriangle size={14} />
                ) : (
                  <span className="status-dot" />
                )}
                <span>{saveLabel}</span>
              </div>
            )}
          </div>
          <div className="topbar-right">
            <button
              type="button"
              className={cx('icon-button topbar-icon', inspectorOpen && 'is-active')}
              onClick={() => onInspectorOpenChange(!inspectorOpen)}
              aria-label={inspectorOpen ? 'Hide draft details' : 'Show draft details'}
              aria-pressed={inspectorOpen}
              title="Draft details"
            >
              <PanelRight size={18} />
            </button>
            <div className="more-wrap" ref={menuRef}>
              <button
                type="button"
                className={cx('icon-button topbar-icon', menuOpen && 'is-active')}
                onClick={() => setMenuOpen((open) => !open)}
                aria-label="Draft actions"
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                title="Draft actions"
              >
                <MoreHorizontal size={19} />
              </button>
              {menuOpen && (
                <div className="more-menu" role="menu">
                  <button type="button" role="menuitem" onClick={() => void handleMenuDuplicate()}>
                    <Copy size={15} /> Duplicate draft
                  </button>
                  <div className="menu-separator" />
                  <button type="button" role="menuitem" onClick={() => void runExport('md')}>
                    <FileText size={15} /> Export Markdown
                  </button>
                  <button type="button" role="menuitem" onClick={() => void runExport('html')}>
                    <FileCode size={15} /> Export HTML
                  </button>
                  <button type="button" role="menuitem" onClick={() => void runExport('json')}>
                    <FileJson size={15} /> Export JSON
                  </button>
                  <div className="menu-separator" />
                  <button type="button" role="menuitem" className="menu-danger" onClick={() => void handleMenuArchive()}>
                    <Archive size={15} /> Archive draft
                  </button>
                </div>
              )}
            </div>
          </div>
        </header>

        {saveState === 'conflict' && (
          <div className="conflict-banner" role="alert">
            <AlertTriangle size={16} />
            <span>This draft was saved somewhere else after you opened it. Your latest edits are not saved yet.</span>
            <div className="conflict-actions">
              <button type="button" className="button button-primary button-small" onClick={resolveConflict}>
                Keep my edits
              </button>
              <button type="button" className="button button-ghost button-small" onClick={onReload}>
                Load latest
              </button>
            </div>
          </div>
        )}

        <div className="editor-scroll">
          <div className="paper-column">
            {editor && (
              <EditorToolbar
                editor={editor}
                uploading={uploading}
                onPickImage={() => fileInputRef.current?.click()}
                onOpenMath={(mode) => setMathMode(mode)}
                imageMarkerCount={imageMarkerCount}
                generatingImages={generatingImages !== null}
                onGenerateImages={() => void handleGenerateImages()}
              />
            )}

            {generatingImages ? (
              <div className="image-marker-strip is-generating" role="status">
                <Loader2 size={14} className="spin" aria-hidden />
                <span>
                  Generating {generatingImages.total} image{generatingImages.total === 1 ? '' : 's'}… This can take a moment.
                </span>
              </div>
            ) : imageMarkerCount > 0 ? (
              <div className="image-marker-strip" role="status">
                <Sparkles size={14} aria-hidden />
                <span>
                  {imageMarkerCount} image marker{imageMarkerCount === 1 ? '' : 's'} found. Text between{' '}
                  <code className="marker-code">{'({[ … ]})'}</code> becomes the image prompt — use{' '}
                  <strong>Generate images</strong> in the toolbar.
                </span>
              </div>
            ) : null}

            <article
              className={cx('paper', uploading > 0 && 'is-uploading', generatingImages !== null && 'is-generating')}
              inert={generatingImages !== null}
            >
              <textarea
                ref={titleElRef}
                className="title-input"
                value={title}
                rows={1}
                placeholder="Title"
                aria-label="Title"
                maxLength={200}
                spellCheck
                readOnly={generatingImages !== null}
                onChange={handleTitleChange}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    subtitleElRef.current?.focus();
                  }
                }}
              />
              <textarea
                ref={subtitleElRef}
                className="subtitle-input"
                value={subtitle}
                rows={1}
                placeholder="Add a subtitle or short summary…"
                aria-label="Subtitle"
                maxLength={300}
                spellCheck
                readOnly={generatingImages !== null}
                onChange={handleSubtitleChange}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    editor?.commands.focus('start');
                  }
                }}
              />

              <div className="editor-body">
                {editor ? (
                  <>
                    <EditorContent editor={editor} />
                    <BubbleMenu
                      editor={editor}
                      shouldShow={({ state }) =>
                        isTextSelection(state.selection) &&
                        !state.selection.empty &&
                        state.doc.textBetween(state.selection.from, state.selection.to).length > 0
                      }
                      tippyOptions={{ duration: 90, placement: 'top', maxWidth: 'none', offset: [0, 10], theme: 'stet' }}
                    >
                      <BubbleToolbar editor={editor} />
                    </BubbleMenu>
                  </>
                ) : (
                  <div className="editor-loading">Opening the page…</div>
                )}
              </div>
            </article>

            <p className="editor-footnote">
              {generatingImages
                ? `Generating ${generatingImages.total} ${generatingImages.total === 1 ? 'image' : 'images'} with Gemini…`
                : uploading > 0
                  ? `Uploading ${uploading} ${uploading === 1 ? 'image' : 'images'}…`
                  : 'Drafts save automatically to this computer.'}
            </p>
          </div>
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif"
          multiple
          hidden
          onChange={(event) => {
            const files = Array.from(event.target.files ?? []);
            event.target.value = '';
            uploadFiles(files);
          }}
        />
      </div>

      {inspectorOpen && (
        <>
          <div className="inspector-backdrop" onClick={() => onInspectorOpenChange(false)} aria-hidden="true" />
          <Inspector
            doc={doc}
            title={title}
            subtitle={subtitle}
            tags={tags}
            article={article}
            onChangeTags={handleTagsChange}
            onJumpToHeading={jumpToHeading}
            onClose={() => onInspectorOpenChange(false)}
            imageConfigRefreshKey={imageConfigVersion}
          />
        </>
      )}

      {mathMode && <MathDialog mode={mathMode} onApply={applyMath} onClose={() => setMathMode(null)} />}

      {toast && (
        <div className={`toast toast-${toast.tone}`} role="status">
          <span>{toast.message}</span>
          <button type="button" aria-label="Dismiss" onClick={() => setToast(null)}>
            <X size={14} />
          </button>
        </div>
      )}
    </>
  );
}

export type { Editor };

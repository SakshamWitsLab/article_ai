import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, Menu, Plus, X } from 'lucide-react';
import type { ArticleRecord, ArticleStatus, ArticleSummary } from '@stet/shared';
import { api } from './api.ts';
import { cx, displayTitle } from './utils.ts';
import { Sidebar } from './components/Sidebar.tsx';
import { DraftEditor } from './components/DraftEditor.tsx';
import { ConfirmDialog } from './components/Dialogs.tsx';

function byUpdatedDesc(a: ArticleSummary, b: ArticleSummary): number {
  return b.updatedAt.localeCompare(a.updatedAt);
}

function BootScreen() {
  return (
    <div className="boot-screen">
      <div className="boot-mark" aria-hidden="true">
        <svg viewBox="0 0 32 32" width="44" height="44" fill="none">
          <rect width="32" height="32" rx="8" fill="#3d5afe" />
          <path d="M11 22c4 0 5.5-1.7 5.5-4.3V14c0-2.6-1.5-4.3-5.5-4.3" stroke="#fbfbf7" strokeWidth="2.8" strokeLinecap="round" />
          <circle cx="22" cy="12" r="2.2" fill="#fbfbf7" />
        </svg>
      </div>
      <h1 className="boot-word">Stet</h1>
      <p className="boot-copy">Opening your desk…</p>
    </div>
  );
}

export default function App() {
  const [drafts, setDrafts] = useState<ArticleSummary[]>([]);
  const [archived, setArchived] = useState<ArticleSummary[]>([]);
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [currentArticle, setCurrentArticle] = useState<ArticleRecord | null>(null);
  const [booting, setBooting] = useState(true);
  const [bootError, setBootError] = useState('');
  const [articleLoading, setArticleLoading] = useState(false);
  const [tab, setTab] = useState<ArticleStatus>('draft');
  const [search, setSearch] = useState('');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(() => typeof window !== 'undefined' && window.innerWidth >= 1260);
  const [deleteTarget, setDeleteTarget] = useState<ArticleSummary | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [globalError, setGlobalError] = useState('');

  const flushRef = useRef<(() => Promise<void>) | null>(null);
  const currentIdRef = useRef<string | null>(null);
  const requestSeq = useRef(0);
  const bootRanRef = useRef(false);

  const setCurrent = useCallback((article: ArticleRecord | null, nonce = 0) => {
    currentIdRef.current = article?.id ?? null;
    setCurrentId(article?.id ?? null);
    setCurrentArticle(article);
    setReloadNonce(nonce);
  }, []);

  const fetchLists = useCallback(async (): Promise<[ArticleSummary[], ArticleSummary[]]> => {
    const [nextDrafts, nextArchived] = await Promise.all([api.listArticles('draft'), api.listArticles('archived')]);
    setDrafts(nextDrafts);
    setArchived(nextArchived);
    return [nextDrafts, nextArchived];
  }, []);

  const boot = useCallback(async () => {
    setBooting(true);
    setBootError('');
    try {
      let [nextDrafts, nextArchived] = await Promise.all([api.listArticles('draft'), api.listArticles('archived')]);
      if (nextDrafts.length === 0 && nextArchived.length === 0) {
        const created = await api.createArticle({});
        nextDrafts = [created];
      }
      setDrafts(nextDrafts);
      setArchived(nextArchived);
      if (nextDrafts.length > 0) {
        const first = nextDrafts[0]!;
        const article = await api.getArticle(first.id);
        setCurrent(article);
      }
      setBooting(false);
    } catch (error) {
      setBootError(error instanceof Error ? error.message : 'The app could not load your drafts.');
      setBooting(false);
    }
  }, [setCurrent]);

  useEffect(() => {
    if (bootRanRef.current) return;
    bootRanRef.current = true;
    void boot();
  }, [boot]);

  const errorText = (error: unknown, fallback: string) => (error instanceof Error ? error.message : fallback);

  const flushBeforeLeaving = useCallback(async (): Promise<boolean> => {
    try {
      await flushRef.current?.();
      return true;
    } catch (error) {
      setGlobalError(errorText(error, 'Resolve the save issue before leaving this draft.'));
      return false;
    }
  }, []);

  const openDraft = useCallback(
    async (id: string) => {
      if (id === currentIdRef.current) {
        setSidebarOpen(false);
        return;
      }
      if (!(await flushBeforeLeaving())) return;
      setGlobalError('');
      const seq = ++requestSeq.current;
      setArticleLoading(true);
      setSidebarOpen(false);
      if (window.innerWidth < 1260) setInspectorOpen(false);
      try {
        const article = await api.getArticle(id);
        if (seq !== requestSeq.current) return;
        setCurrent(article);
      } catch (error) {
        setGlobalError(errorText(error, 'That draft could not be opened.'));
      } finally {
        if (seq === requestSeq.current) setArticleLoading(false);
      }
    },
    [flushBeforeLeaving, setCurrent],
  );

  const createDraft = useCallback(async () => {
    if (!(await flushBeforeLeaving())) return;
    setGlobalError('');
    try {
      const article = await api.createArticle({});
      setDrafts((previous) => [article, ...previous.filter((item) => item.id !== article.id)]);
      setTab('draft');
      setSearch('');
      setSidebarOpen(false);
      setReloadNonce(0);
      setCurrent(article);
      window.setTimeout(() => document.querySelector<HTMLTextAreaElement>('.title-input')?.focus(), 40);
    } catch (error) {
      setGlobalError(errorText(error, 'A new draft could not be created.'));
    }
  }, [flushBeforeLeaving, setCurrent]);

  const handleSaved = useCallback((updated: ArticleRecord) => {
    setCurrentArticle((previous) => (previous && previous.id === updated.id ? updated : previous));
    setDrafts((previous) => {
      const rest = previous.filter((item) => item.id !== updated.id);
      return updated.status === 'draft' ? [updated, ...rest].sort(byUpdatedDesc) : rest;
    });
    setArchived((previous) => {
      const rest = previous.filter((item) => item.id !== updated.id);
      return updated.status === 'archived' ? [updated, ...rest].sort(byUpdatedDesc) : rest;
    });
  }, []);

  const handleArchive = useCallback(async () => {
    const id = currentIdRef.current;
    if (!id) return;
    try {
      await api.archiveArticle(id);
      const [nextDrafts] = await fetchLists();
      if (nextDrafts.length > 0) {
        const next = await api.getArticle(nextDrafts[0]!.id);
        setCurrent(next);
      } else {
        setCurrent(null);
      }
      setInspectorOpen(window.innerWidth >= 1260);
    } catch (error) {
      setGlobalError(errorText(error, 'The draft could not be archived.'));
    }
  }, [fetchLists, setCurrent]);

  const handleDuplicate = useCallback(async () => {
    const id = currentIdRef.current;
    if (!id) return;
    try {
      const copy = await api.duplicateArticle(id);
      await fetchLists();
      setTab('draft');
      setSearch('');
      setSidebarOpen(false);
      setCurrent(copy);
    } catch (error) {
      setGlobalError(errorText(error, 'The draft could not be duplicated.'));
    }
  }, [fetchLists, setCurrent]);

  const handleReload = useCallback(async () => {
    const id = currentIdRef.current;
    if (!id) return;
    try {
      const article = await api.getArticle(id);
      setCurrent(article, reloadNonce + 1);
    } catch (error) {
      setGlobalError(errorText(error, 'The latest version could not be loaded.'));
    }
  }, [reloadNonce, setCurrent]);

  const handleRestore = useCallback(
    async (id: string) => {
      if (!(await flushBeforeLeaving())) return;
      try {
        await api.restoreArticle(id);
        await fetchLists();
        const article = await api.getArticle(id);
        setTab('draft');
        setSearch('');
        setSidebarOpen(false);
        setCurrent(article);
      } catch (error) {
        setGlobalError(errorText(error, 'The draft could not be restored.'));
      }
    },
    [fetchLists, flushBeforeLeaving, setCurrent],
  );

  const confirmDelete = useCallback(async () => {
    const target = deleteTarget;
    if (!target) return;
    setDeleteTarget(null);
    try {
      await api.deleteArticle(target.id);
      await fetchLists();
    } catch (error) {
      setGlobalError(errorText(error, 'The draft could not be deleted.'));
    }
  }, [deleteTarget, fetchLists]);

  const handleDeleteRequest = useCallback((target: ArticleSummary) => setDeleteTarget(target), []);

  return (
    <div className="app-shell">
      <div className={cx('sidebar-slot', sidebarOpen && 'is-open')}>
        <Sidebar
          drafts={drafts}
          archived={archived}
          currentId={currentId}
          tab={tab}
          search={search}
          onTabChange={setTab}
          onSearchChange={setSearch}
          onSelect={(id) => void openDraft(id)}
          onNew={() => void createDraft()}
          onRestore={(id) => void handleRestore(id)}
          onAskDelete={handleDeleteRequest}
        />
      </div>
      {sidebarOpen && <div className="sidebar-backdrop" onClick={() => setSidebarOpen(false)} aria-hidden="true" />}

      <main className="workspace">
        {globalError && (
          <div className="global-banner" role="alert">
            <AlertTriangle size={15} />
            <span>{globalError}</span>
            <button type="button" aria-label="Dismiss" onClick={() => setGlobalError('')}>
              <X size={14} />
            </button>
          </div>
        )}

        {booting ? (
          <BootScreen />
        ) : bootError ? (
          <div className="fatal-screen">
            <div className="fatal-icon">
              <AlertTriangle size={22} />
            </div>
            <h1 className="fatal-title">The desk didn’t open.</h1>
            <p className="fatal-copy">{bootError}</p>
            <button type="button" className="button button-primary" onClick={() => void boot()}>
              Try again
            </button>
          </div>
        ) : currentArticle ? (
          <>
            {articleLoading && <div className="loading-bar" aria-hidden="true" />}
            <DraftEditor
              key={`${currentArticle.id}:${reloadNonce}`}
              article={currentArticle}
              onSaved={handleSaved}
              onArchive={handleArchive}
              onDuplicate={handleDuplicate}
              onReload={() => void handleReload()}
              flushRef={flushRef}
              onOpenSidebar={() => setSidebarOpen(true)}
              inspectorOpen={inspectorOpen}
              onInspectorOpenChange={setInspectorOpen}
            />
          </>
        ) : (
          <div className="empty-workspace">
            <button type="button" className="icon-button mobile-menu-button empty-menu" onClick={() => setSidebarOpen(true)} aria-label="Open drafts">
              <Menu size={19} />
            </button>
            <div className="empty-inner">
              <h1 className="empty-title">Nothing on the desk.</h1>
              <p className="empty-copy">
                {archived.length > 0
                  ? 'Your active drafts are empty. Restore one from the archive, or begin something new.'
                  : 'Start with a blank page. It saves as you type, right here on this computer.'}
              </p>
              <button type="button" className="button button-primary button-large" onClick={() => void createDraft()}>
                <Plus size={17} /> Start a new draft
              </button>
            </div>
          </div>
        )}
      </main>

      {deleteTarget && (
        <ConfirmDialog
          title="Delete this draft permanently?"
          body={`“${displayTitle(deleteTarget.title)}” and its local database record will be removed. This can’t be undone.`}
          confirmLabel="Delete permanently"
          onConfirm={() => void confirmDelete()}
          onCancel={() => setDeleteTarget(null)}
        />
      )}
    </div>
  );
}

import { useMemo } from 'react';
import { Archive, HardDrive, Plus, RotateCcw, Search, Trash2, X } from 'lucide-react';
import type { ArticleStatus, ArticleSummary } from '@stet/shared';
import { displayTitle, formatRelativeTime } from '../utils.ts';

interface SidebarProps {
  drafts: ArticleSummary[];
  archived: ArticleSummary[];
  currentId: string | null;
  tab: ArticleStatus;
  search: string;
  onTabChange: (tab: ArticleStatus) => void;
  onSearchChange: (value: string) => void;
  onSelect: (id: string) => void;
  onNew: () => void;
  onRestore: (id: string) => void;
  onAskDelete: (article: ArticleSummary) => void;
}

function matches(article: ArticleSummary, query: string): boolean {
  if (!query) return true;
  const haystack = `${article.title} ${article.subtitle} ${article.excerpt} ${article.tags.join(' ')}`.toLowerCase();
  return haystack.includes(query.toLowerCase());
}

export function Sidebar({
  drafts,
  archived,
  currentId,
  tab,
  search,
  onTabChange,
  onSearchChange,
  onSelect,
  onNew,
  onRestore,
  onAskDelete,
}: SidebarProps) {
  const list = tab === 'draft' ? drafts : archived;
  const filtered = useMemo(() => list.filter((article) => matches(article, search.trim())), [list, search]);

  return (
    <aside className="sidebar" aria-label="Drafts">
      <div className="brand-row">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            <svg viewBox="0 0 32 32" width="26" height="26" fill="none">
              <rect width="32" height="32" rx="8" fill="#3d5afe" />
              <path d="M11 22c4 0 5.5-1.7 5.5-4.3V14c0-2.6-1.5-4.3-5.5-4.3" stroke="#fbfbf7" strokeWidth="2.8" strokeLinecap="round" />
              <circle cx="22" cy="12" r="2.2" fill="#fbfbf7" />
            </svg>
          </span>
          <span className="brand-word">Stet</span>
        </div>
        <span className="brand-note">drafting desk</span>
      </div>

      <button type="button" className="new-draft-button" onClick={onNew}>
        <Plus size={17} strokeWidth={2.2} />
        New draft
      </button>

      <div className="sidebar-search">
        <Search size={15} strokeWidth={2} aria-hidden />
        <input
          value={search}
          onChange={(event) => onSearchChange(event.target.value)}
          placeholder="Search drafts"
          aria-label="Search drafts"
        />
        {search && (
          <button type="button" aria-label="Clear search" onClick={() => onSearchChange('')}>
            <X size={13} strokeWidth={2.2} />
          </button>
        )}
      </div>

      <div className="sidebar-tabs" role="tablist" aria-label="Draft status">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'draft'}
          className={`sidebar-tab${tab === 'draft' ? ' is-active' : ''}`}
          onClick={() => onTabChange('draft')}
        >
          Drafts <span className="tab-count">{drafts.length}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'archived'}
          className={`sidebar-tab${tab === 'archived' ? ' is-active' : ''}`}
          onClick={() => onTabChange('archived')}
        >
          Archived <span className="tab-count">{archived.length}</span>
        </button>
      </div>

      <div className="draft-list" role="list">
        {filtered.length === 0 ? (
          <div className="sidebar-empty">
            {search.trim() ? (
              <p>No {tab === 'draft' ? 'draft' : 'archived draft'} matches “{search.trim()}”.</p>
            ) : tab === 'draft' ? (
              <>
                <p>Nothing on the desk yet.</p>
                <button type="button" className="sidebar-empty-action" onClick={onNew}>
                  Start a draft
                </button>
              </>
            ) : (
              <p>Archived drafts land here. Nothing is lost when you tidy up.</p>
            )}
          </div>
        ) : tab === 'draft' ? (
          filtered.map((article) => {
            const active = article.id === currentId;
            return (
              <button
                key={article.id}
                type="button"
                role="listitem"
                className={`draft-card${active ? ' is-active' : ''}`}
                onClick={() => onSelect(article.id)}
                aria-current={active ? 'true' : undefined}
              >
                <span className="draft-card-title">{displayTitle(article.title)}</span>
                {article.excerpt ? (
                  <span className="draft-card-excerpt">{article.excerpt}</span>
                ) : (
                  <span className="draft-card-excerpt is-empty">Empty draft</span>
                )}
                <span className="draft-card-meta">
                  <span>{article.wordCount.toLocaleString()} words</span>
                  <span className="meta-dot" aria-hidden>·</span>
                  <span>{formatRelativeTime(article.updatedAt)}</span>
                </span>
              </button>
            );
          })
        ) : (
          filtered.map((article) => (
            <div key={article.id} role="listitem" className="draft-card archived-card">
              <span className="draft-card-title">{displayTitle(article.title)}</span>
              {article.excerpt && <span className="draft-card-excerpt">{article.excerpt}</span>}
              <span className="draft-card-meta">
                <Archive size={12} strokeWidth={1.8} aria-hidden />
                <span>Archived {formatRelativeTime(article.updatedAt)}</span>
              </span>
              <div className="archived-actions">
                <button type="button" className="archived-btn" onClick={() => onRestore(article.id)}>
                  <RotateCcw size={13} strokeWidth={2} /> Restore
                </button>
                <button
                  type="button"
                  className="archived-btn archived-btn-danger"
                  onClick={() => onAskDelete(article)}
                  aria-label={`Delete ${displayTitle(article.title)} permanently`}
                >
                  <Trash2 size={13} strokeWidth={2} /> Delete
                </button>
              </div>
            </div>
          ))
        )}
      </div>

      <div className="sidebar-foot">
        <HardDrive size={14} strokeWidth={1.8} aria-hidden />
        <span>Saved on this computer only</span>
      </div>
    </aside>
  );
}

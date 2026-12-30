/* Stet extension popup. */
(() => {
  const DEFAULT_SERVER_URL = 'http://127.0.0.1:4317';
  const SERVER_KEY = 'serverUrl';
  const LAST_TRANSFER_KEY = 'lastTransfer';
  const EXTENSION_VERSION = '0.1.1';

  // A tab id may be supplied only by the automated test harness. Real popup
  // clicks always use the active tab.
  const testTabId = (() => {
    const raw = new URLSearchParams(location.search).get('tabId');
    return raw && /^\d+$/.test(raw) ? Number(raw) : undefined;
  })();

  const state = {
    route: 'boot',
    config: { serverUrl: DEFAULT_SERVER_URL, token: '' },
    pairServerInput: '',
    pairCodeInput: '',
    pairError: null,
    pairing: false,
    fromSettings: false,

    tab: null,
    tabLoading: true,
    articles: [],
    listLoading: false,
    listError: null,

    selected: null,
    payload: null,
    payloadLoading: false,
    payloadError: null,
    approved: false,
    starting: false,
    copyState: 'idle',
    copyError: null,
    copyHtml: '',
    copyText: '',
    copyNote: null,
    mediaCopyNote: null,

    progress: { stage: '', message: 'Starting…' },
    result: null,
    lastTransfer: null,
    bootError: null,
  };

  const view = document.getElementById('view');
  const pill = document.getElementById('connection-pill');
  const settingsBtn = document.getElementById('settings-btn');
  const toastEl = document.getElementById('toast');
  let toastTimer = null;

  // -------------------------------------------------------------------------
  // Small helpers
  // -------------------------------------------------------------------------

  function escapeHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function dataUriToBlob(dataUri) {
    const value = String(dataUri || '');
    const comma = value.indexOf(',');
    if (!value.startsWith('data:') || comma < 0) throw new Error('The image data is not available.');
    const header = value.slice(5, comma);
    const payload = value.slice(comma + 1);
    const mime = header.split(';')[0] || 'image/png';
    if (!/;base64/i.test(header)) {
      return new Blob([decodeURIComponent(payload)], { type: mime });
    }
    const binary = atob(payload.replace(/\s+/g, ''));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return new Blob([bytes], { type: mime });
  }

  function normalizeServerInput(value) {
    let raw = String(value ?? '').trim();
    if (!raw) return DEFAULT_SERVER_URL;
    if (!/^https?:\/\//i.test(raw)) raw = `http://${raw}`;
    try {
      const url = new URL(raw);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
      return url.origin;
    } catch {
      return null;
    }
  }

  function timeAgo(iso) {
    const time = new Date(iso).getTime();
    if (!Number.isFinite(time)) return '';
    const diff = Math.max(0, Date.now() - time);
    const minutes = Math.floor(diff / 60000);
    if (minutes < 1) return 'just now';
    if (minutes < 60) return `${minutes}m ago`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours}h ago`;
    const days = Math.floor(hours / 24);
    if (days < 7) return `${days}d ago`;
    return new Date(time).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }

  function hostOf(url) {
    try {
      return new URL(url).host;
    } catch {
      return 'Medium';
    }
  }

  function isSafeHttpUrl(value) {
    try {
      const url = new URL(value);
      return url.protocol === 'http:' || url.protocol === 'https:';
    } catch {
      return false;
    }
  }

  function sendBackground(message) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(message, (response) => {
          const lastError = chrome.runtime.lastError;
          if (lastError) {
            resolve({ ok: false, error: lastError.message || 'The extension did not respond.' });
            return;
          }
          resolve(response ?? { ok: false, error: 'The extension did not respond.' });
        });
      } catch (error) {
        resolve({ ok: false, error: error instanceof Error ? error.message : 'The extension did not respond.' });
      }
    });
  }

  function showToast(text, tone = 'ok') {
    toastEl.textContent = text;
    toastEl.className = `toast is-visible toast-${tone}`;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastEl.className = 'toast';
    }, 2600);
  }

  function updateHeader() {
    const paired = Boolean(state.config.token);
    pill.textContent = paired ? 'Connected' : 'Not connected';
    pill.className = `pill ${paired ? 'pill-ok' : 'pill-muted'}`;
  }

  // -------------------------------------------------------------------------
  // Icons
  // -------------------------------------------------------------------------

  const icons = {
    check: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>',
    alert: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3.5 2.8 19.5h18.4L12 3.5Z"/><path d="M12 9.5v4.2"/><circle cx="12" cy="16.5" r=".7" fill="currentColor" stroke="none"/></svg>',
    info: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v5"/><circle cx="12" cy="7.6" r=".7" fill="currentColor" stroke="none"/></svg>',
    refresh: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4.5V11h-6.5"/></svg>',
    chevron: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 5 7 7-7 7"/></svg>',
    insert: '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 16V4"/><path d="m7 8.5 5-5 5 5"/><path d="M4.5 15v3.2a1.8 1.8 0 0 0 1.8 1.8h11.4a1.8 1.8 0 0 0 1.8-1.8V15"/></svg>',
    external: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13 5h6v6"/><path d="M19 5 11 13"/><path d="M9 6H6.5A1.5 1.5 0 0 0 5 7.5v10A1.5 1.5 0 0 0 6.5 19h10a1.5 1.5 0 0 0 1.5-1.5V15"/></svg>',
    copy: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="8.5" y="8.5" width="11" height="11" rx="2"/><path d="M15.5 8.5V6.7A1.7 1.7 0 0 0 13.8 5H6.7A1.7 1.7 0 0 0 5 6.7v7.1a1.7 1.7 0 0 0 1.7 1.7h1.8"/></svg>',
    task: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="3"/><path d="m8.5 12 2.4 2.4 4.6-5"/></svg>',
    globe: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18"/><path d="M12 3c2.6 2.5 4 5.5 4 9s-1.4 6.5-4 9c-2.6-2.5-4-5.5-4-9s1.4-6.5 4-9Z"/></svg>',
  };

  // -------------------------------------------------------------------------
  // Rendering
  // -------------------------------------------------------------------------

  function render() {
    updateHeader();
    view.innerHTML = renderRoute();
    if (state.route === 'pair' && !state.autoFocusDone) {
      state.autoFocusDone = true;
      const codeInput = document.getElementById('code-input');
      if (codeInput && state.config.token === '') codeInput.focus();
    }
  }

  function renderRoute() {
    switch (state.route) {
      case 'pair':
        return renderPair();
      case 'list':
        return renderList();
      case 'review':
        return renderReview();
      case 'progress':
        return renderProgress();
      case 'result':
        return renderResult();
      case 'settings':
        return renderSettings();
      case 'boot':
      default:
        return renderBoot();
    }
  }

  function renderBoot() {
    return `
      <section class="boot-view">
        <div class="spinner" aria-hidden="true"></div>
        <p class="boot-copy">Opening your desk…</p>
      </section>`;
  }

  function renderPair() {
    const serverValue = state.pairServerInput || state.config.serverUrl || DEFAULT_SERVER_URL;
    return `
      <section class="pair-view">
        ${
          state.config.token
            ? `<div class="review-top"><button class="link-btn back-btn" type="button" data-action="settings-back">← Back to settings</button></div>`
            : ''
        }
        <div class="eyebrow">Connect this browser</div>
        <h1 class="hero-title">Bring approved drafts into Medium.</h1>
        <p class="hero-copy">Pair once with your local Stet desk. After that, each approved draft pastes into the Medium story you have open — and stops before Publish.</p>

        <form id="pair-form" class="form-card" novalidate>
          <label class="field" for="server-input">
            <span>Stet server</span>
            <input id="server-input" name="server" type="text" inputmode="url" spellcheck="false" autocomplete="off" value="${escapeHtml(serverValue)}" placeholder="http://127.0.0.1:4317" />
          </label>
          <label class="field" for="code-input">
            <span>Pairing code</span>
            <input id="code-input" name="code" class="code-input" type="text" inputmode="latin" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="6" value="${escapeHtml(state.pairCodeInput)}" placeholder="ABC123" aria-describedby="pair-code-hint" />
          </label>
          <p id="pair-code-hint" class="field-hint">Six characters. Uppercase or lowercase both work.</p>
          ${state.pairError ? `<div class="inline-error" role="alert">${escapeHtml(state.pairError)}</div>` : ''}
          <button class="btn btn-primary btn-block" type="submit" ${state.pairing ? 'disabled' : ''}>
            ${state.pairing ? '<span class="btn-spinner" aria-hidden="true"></span>Pairing…' : 'Pair extension'}
          </button>
        </form>

        <ol class="steps">
          <li><span class="step-num">1</span><span>Open a draft in Stet and find <strong>Medium check</strong> in the right-hand panel.</span></li>
          <li><span class="step-num">2</span><span>Choose <strong>Connect the extension</strong> to generate a one-time 6-character code.</span></li>
          <li><span class="step-num">3</span><span>Enter the code here within ten minutes. Each code works once.</span></li>
        </ol>
      </section>`;
  }

  function targetState() {
    if (state.tabLoading && !state.tab) {
      return { tone: 'idle', icon: '<span class="mini-spinner" aria-hidden="true"></span>', title: 'Checking the open tab…', detail: 'Looking for a Medium story editor.' };
    }
    const tab = state.tab;
    if (!tab) {
      return { tone: 'warn', icon: icons.alert, title: 'Could not check the open tab', detail: 'Close this popup and try again.' };
    }
    if (!tab.isMedium) {
      return {
        tone: 'warn',
        icon: icons.globe,
        title: 'Open a Medium story first',
        detail: 'Stet pastes into the Medium tab that is open when you click it. Start a new story, then click the Stet icon again.',
        needsNewStory: true,
      };
    }
    if (!tab.ready) {
      return {
        tone: 'warn',
        icon: icons.alert,
        title: 'This Medium page is not a story editor',
        detail: tab.error || 'Open medium.com/new-story or a draft’s edit page, then click the Stet icon again.',
        needsNewStory: true,
      };
    }

    const missing = [];
    if (!tab.hasTitle) missing.push('title');
    if (!tab.hasSubtitle) missing.push('subtitle');
    let detail;
    if (tab.hasBodyContent && tab.titleText) detail = 'The open story already has a title and body. Inserting will replace both.';
    else if (tab.hasBodyContent) detail = 'The open story already has body text. Inserting will replace it.';
    else if (tab.titleText) detail = 'The open story already has a title. Inserting will replace it.';
    else detail = 'The story is empty and ready for a draft.';
    if (missing.length) {
      detail += ` No ${missing.join(' or ')} field was detected, so it will be pasted at the top of the body.`;
    }
    return {
      tone: 'ready',
      icon: icons.check,
      title: 'Medium story ready',
      detail,
      detailTitle: tab.url,
    };
  }

  function renderTargetCard() {
    const target = targetState();
    return `
      <div class="target-card target-${target.tone}">
        <span class="target-icon" aria-hidden="true">${target.icon}</span>
        <div class="target-copy">
          <div class="target-title">${escapeHtml(target.title)}</div>
          <div class="target-detail" ${target.detailTitle ? `title="${escapeHtml(target.detailTitle)}"` : ''}>${escapeHtml(target.detail)}</div>
        </div>
        <button class="icon-btn subtle" type="button" data-action="refresh-context" title="Check the open tab again" aria-label="Check the open tab again" ${state.tabLoading ? 'disabled' : ''}>${icons.refresh}</button>
      </div>
      ${
        target.tone !== 'ready'
          ? `<div class="target-actions">
              <button class="btn btn-secondary btn-small" type="button" data-action="open-new-story">${icons.external} Open a new Medium story</button>
            </div>`
          : ''
      }`;
  }

  function renderLastBanner() {
    const last = state.lastTransfer;
    if (!last) return '';
    const ok = Boolean(last.ok);
    return `
      <div class="last-banner ${ok ? 'is-ok' : 'is-fail'}">
        <div class="last-copy">
          <strong>${ok ? 'Last transfer inserted' : 'Last transfer failed'}</strong>
          <span>${escapeHtml(last.title || 'Untitled draft')} · ${escapeHtml(timeAgo(last.at))}</span>
        </div>
        <button class="link-btn" type="button" data-action="view-last">Details</button>
        <button class="last-dismiss" type="button" data-action="dismiss-last" aria-label="Dismiss last transfer" title="Dismiss">×</button>
      </div>`;
  }

  function renderDraftRow(article) {
    const warnings = Number(article.warningCount) || 0;
    const inserted = article.transferredAt && article.transferredVersion === article.version;
    const meta = [
      `${Number(article.wordCount) || 0} word${Number(article.wordCount) === 1 ? '' : 's'}`,
      timeAgo(article.updatedAt),
    ];
    if (inserted) meta.push(`inserted ${timeAgo(article.transferredAt)}`);
    return `
      <button class="draft-row" type="button" data-action="open-draft" data-id="${escapeHtml(article.id)}">
        <span class="draft-main">
          <span class="draft-title">${escapeHtml(article.title || 'Untitled draft')}</span>
          <span class="draft-excerpt">${escapeHtml(article.excerpt || 'No words yet.')}</span>
          <span class="draft-meta">${escapeHtml(meta.filter(Boolean).join(' · '))}</span>
        </span>
        <span class="draft-side">
          ${
            warnings > 0
              ? `<span class="badge badge-warn">${warnings} warning${warnings === 1 ? '' : 's'}</span>`
              : `<span class="badge badge-ready">Ready</span>`
          }
          <span class="draft-chevron" aria-hidden="true">${icons.chevron}</span>
        </span>
      </button>`;
  }

  function renderList() {
    let draftsHtml;
    if (state.listLoading && !state.articles.length) {
      draftsHtml = `
        <div class="skeleton-list" aria-label="Loading drafts">
          ${[0, 1, 2].map(() => '<div class="skeleton-row"><span class="skeleton sk-title"></span><span class="skeleton sk-line"></span><span class="skeleton sk-short"></span></div>').join('')}
        </div>`;
    } else if (state.listError) {
      draftsHtml = `
        <div class="empty-card is-error">
          <div class="empty-title">Could not load drafts</div>
          <p>${escapeHtml(state.listError)}</p>
          <button class="btn btn-secondary btn-small" type="button" data-action="reload-list">${icons.refresh} Try again</button>
        </div>`;
    } else if (!state.articles.length) {
      draftsHtml = `
        <div class="empty-card">
          <div class="empty-icon" aria-hidden="true">${icons.task}</div>
          <div class="empty-title">No drafts on this desk</div>
          <p>Write something in Stet, then come back here to send it to Medium.</p>
        </div>`;
    } else {
      draftsHtml = `<div class="draft-list">${state.articles.map(renderDraftRow).join('')}</div>`;
    }

    return `
      <section class="list-view">
        ${renderTargetCard()}
        ${renderLastBanner()}
        <div class="section-heading">
          <h1 class="section-title">Drafts on this desk</h1>
          <span class="count-pill">${state.articles.length}</span>
          <button class="icon-btn subtle heading-refresh" type="button" data-action="reload-list" title="Reload drafts" aria-label="Reload drafts" ${state.listLoading ? 'disabled' : ''}>${icons.refresh}</button>
        </div>
        ${draftsHtml}
      </section>`;
  }

  function renderIssue(issue) {
    const severity = issue && issue.severity === 'warning' ? 'warning' : 'info';
    return `
      <li class="issue issue-${severity}">
        <span class="issue-icon" aria-hidden="true">${severity === 'warning' ? icons.alert : icons.info}</span>
        <span>${escapeHtml(issue && issue.message ? issue.message : 'Check this draft before sending.')}</span>
      </li>`;
  }

  function renderDestinationSummary() {
    const tab = state.tab;
    if (state.tabLoading && !tab) {
      return `<p class="destination-line is-idle"><span class="mini-spinner" aria-hidden="true"></span>Checking the open tab…</p>`;
    }
    if (!tab || !tab.isMedium) {
      return `
        <p class="destination-line is-warn">${icons.alert}<span>The active tab is not Medium. Open a Medium story, then click the Stet icon again.</span></p>
        <button class="link-btn" type="button" data-action="refresh-context">${icons.refresh} Check the open tab again</button>`;
    }
    if (!tab.ready) {
      return `
        <p class="destination-line is-warn">${icons.alert}<span>${escapeHtml(tab.error || 'No Medium story editor was found in the active tab.')}</span></p>
        <button class="link-btn" type="button" data-action="refresh-context">${icons.refresh} Check the open tab again</button>`;
    }
    const notes = [];
    if (tab.titleText) notes.push('existing title');
    if (tab.hasBodyContent) notes.push('existing body content');
    const missing = [];
    if (!tab.hasTitle) missing.push('title');
    if (!tab.hasSubtitle) missing.push('subtitle');
    return `
      <p class="destination-line is-ok">${icons.check}<span>Open Medium story editor on <strong>${escapeHtml(hostOf(tab.url))}</strong></span></p>
      ${notes.length ? `<p class="destination-note">The open story has ${escapeHtml(notes.join(' and '))}. Inserting will replace ${notes.length === 2 ? 'both' : 'it'}.</p>` : `<p class="destination-note">The open story is empty.</p>`}
      ${missing.length ? `<p class="destination-note">No ${escapeHtml(missing.join(' or '))} field detected; ${missing.length === 2 ? 'they' : 'it'} will be pasted at the top of the body.</p>` : ''}`;
  }

  function canApprove() {
    return Boolean(state.payload && state.payload.stats && state.payload.stats.blocks > 0 && state.tab && state.tab.ready);
  }

  function canInsert() {
    return canApprove() && state.approved && !state.starting;
  }

  function renderCopyFallback(compact = false) {
    if (state.copyState === 'loading') {
      return `<div class="copy-fallback"><span class="copy-note"><span class="mini-spinner" aria-hidden="true"></span>Preparing a manual-copy fallback…</span></div>`;
    }
    if (state.copyState === 'ready') {
      return `
        <div class="copy-fallback">
          <button class="link-btn copy-btn" type="button" data-action="copy-rich" id="copy-html-btn">${icons.copy} ${compact ? 'Copy rich HTML instead' : 'Copy rich HTML for manual paste'}</button>
          ${state.copyNote ? `<p class="copy-note ${state.copyNote.ok ? 'is-ok' : 'is-error'}">${escapeHtml(state.copyNote.text)}</p>` : ''}
        </div>`;
    }
    if (state.copyState === 'error') {
      return `<div class="copy-fallback"><p class="copy-note is-error">Manual copy unavailable: ${escapeHtml(state.copyError || 'Could not prepare the HTML.')}</p></div>`;
    }
    return '';
  }

  function renderReview() {
    const payload = state.payload;
    const top = `
      <div class="review-top">
        <button class="link-btn back-btn" type="button" data-action="back-to-list">← All drafts</button>
        ${payload ? `<span class="version-chip" title="Draft version">v${escapeHtml(payload.article.version)}</span>` : ''}
      </div>`;

    if (state.payloadLoading && !payload) {
      return `
        <section class="review-view">
          ${top}
          <div class="review-skeleton" aria-label="Loading approval sheet">
            <span class="skeleton sk-eyebrow"></span>
            <span class="skeleton sk-headline"></span>
            <span class="skeleton sk-headline short"></span>
            <div class="skeleton-stats">${[0, 1, 2, 3].map(() => '<span class="skeleton sk-stat"></span>').join('')}</div>
            <span class="skeleton sk-line"></span>
            <span class="skeleton sk-line"></span>
            <span class="skeleton sk-line short"></span>
          </div>
        </section>`;
    }

    if (!payload) {
      return `
        <section class="review-view">
          ${top}
          <div class="empty-card is-error">
            <div class="empty-title">Could not open this draft</div>
            <p>${escapeHtml(state.payloadError || 'The draft could not be prepared for transfer.')}</p>
            <button class="btn btn-secondary btn-small" type="button" data-action="retry-open">Try again</button>
          </div>
        </section>`;
    }

    const article = payload.article;
    const stats = payload.stats || {};
    const issues = Array.isArray(payload.issues) ? payload.issues : [];
    const tags = Array.isArray(article.tags) ? article.tags : [];
    const blocks = Number(stats.blocks) || 0;
    const alreadyInserted =
      article.transferredAt && article.transferredVersion === article.version
        ? `This version was inserted into Medium ${timeAgo(article.transferredAt)}. You can still send it again if needed.`
        : '';
    const approvable = canApprove();
    const warningCount = issues.filter((issue) => issue && issue.severity === 'warning').length;

    return `
      <section class="review-view">
        ${top}
        <div class="approval-sheet">
          <div class="sheet-head">
            <div class="eyebrow">Approval sheet</div>
            <h1 class="review-title">${escapeHtml(article.title || 'Untitled draft')}</h1>
            ${
              article.subtitle
                ? `<p class="review-subtitle">${escapeHtml(article.subtitle)}</p>`
                : `<p class="review-subtitle is-empty">No subtitle</p>`
            }
            ${tags.length ? `<div class="chip-row">${tags.map((tag) => `<span class="tag-chip">${escapeHtml(tag)}</span>`).join('')}</div>` : ''}
          </div>

          <div class="stat-grid">
            <div class="stat"><strong>${Number(stats.words) || 0}</strong><span>words</span></div>
            <div class="stat"><strong>${blocks}</strong><span>blocks</span></div>
            <div class="stat"><strong>${Number(stats.images) || 0}</strong><span>images</span></div>
            <div class="stat"><strong>${Number(stats.formulas) || 0}</strong><span>formulas</span></div>
            <div class="stat"><strong>${Number(stats.codeBlocks) || 0}</strong><span>code</span></div>
          </div>

          <div class="sheet-section">
            <h2 class="sheet-heading">
              Before you send
              ${
                warningCount > 0
                  ? `<span class="badge badge-warn">${warningCount} warning${warningCount === 1 ? '' : 's'}</span>`
                  : issues.length
                    ? `<span class="badge badge-info">${issues.length} note${issues.length === 1 ? '' : 's'}</span>`
                    : `<span class="badge badge-ready">All clear</span>`
              }
            </h2>
            ${
              issues.length
                ? `<ul class="issue-list">${issues.map(renderIssue).join('')}</ul>`
                : `<p class="all-clear">No transfer warnings for this draft.</p>`
            }
          </div>

          <div class="sheet-section destination-box">
            <h2 class="sheet-heading">Destination</h2>
            ${renderDestinationSummary()}
          </div>

          ${alreadyInserted ? `<p class="already-note">${icons.info}<span>${escapeHtml(alreadyInserted)}</span></p>` : ''}

          <div class="approve-box">
            ${
              blocks === 0
                ? `<div class="inline-error">This draft has no body content yet. Add some in Stet before sending it to Medium.</div>`
                : ''
            }
            <label class="approve-check ${approvable ? '' : 'is-disabled'}">
              <input id="approve" type="checkbox" ${approvable && state.approved ? 'checked' : ''} ${approvable ? '' : 'disabled'} />
              <span>I reviewed this draft and approve inserting <strong>version ${escapeHtml(article.version)}</strong> into the open Medium story. This replaces the story’s existing content.</span>
            </label>
            ${
              state.tab && state.tab.ready && (state.tab.titleText || state.tab.hasBodyContent)
                ? `<p class="replace-warning">The open Medium story already has ${escapeHtml([state.tab.titleText ? 'a title' : '', state.tab.hasBodyContent ? 'body content' : ''].filter(Boolean).join(' and '))}. Inserting will replace it.</p>`
                : ''
            }
            ${
              !state.tab || !state.tab.ready
                ? `<p class="approve-hint">No ready Medium story editor in the active tab. Open one in Medium, then click the Stet icon again.</p>`
                : ''
            }
            <button class="btn btn-primary btn-block btn-insert" id="insert-btn" type="button" data-action="insert" ${canInsert() ? '' : 'disabled'}>
              ${icons.insert} Insert into Medium draft
            </button>
            <p class="approve-footnote">Pastes into the open Medium story and stops. Nothing is published. Chrome may briefly show a paste-helper notice on that tab.</p>
            ${renderCopyFallback()}
          </div>
        </div>
      </section>`;
  }

  function renderProgress() {
    const payload = state.payload;
    return `
      <section class="progress-view">
        <div class="progress-orbit" aria-hidden="true"><span></span></div>
        <div class="eyebrow">Sending to Medium</div>
        <h1 class="progress-title">${escapeHtml((payload && payload.article && payload.article.title) || 'Approved draft')}</h1>
        <p id="progress-message" class="progress-message">${escapeHtml(state.progress.message || 'Starting…')}</p>
        <p class="progress-footnote">Keep the Medium tab open. Stet is pasting and checking the result — this can take a few seconds for large images.</p>
      </section>`;
  }

  function verificationRows(result) {
    const v = result && result.verification;
    if (!v) return '';
    const rows = [];
    if (typeof v.text === 'boolean') {
      rows.push(`<li class="check-row ${v.text ? 'is-ok' : 'is-warn'}"><span>Article text</span><strong>${v.text ? 'Confirmed in editor' : 'Check manually'}</strong></li>`);
    }
    if (v.images && Number(v.images.expected) > 0) {
      const ok = Number(v.images.found) === Number(v.images.expected);
      rows.push(`<li class="check-row ${ok ? 'is-ok' : 'is-warn'}"><span>Images &amp; display formulas</span><strong>${escapeHtml(v.images.found)} of ${escapeHtml(v.images.expected)} found</strong></li>`);
    }
    if (v.codeBlocks && Number(v.codeBlocks.expected) > 0) {
      const ok = Number(v.codeBlocks.found) >= Number(v.codeBlocks.expected);
      rows.push(`<li class="check-row ${ok ? 'is-ok' : 'is-warn'}"><span>Code blocks</span><strong>${ok ? `${escapeHtml(v.codeBlocks.found)} found` : `${escapeHtml(v.codeBlocks.found)} of ${escapeHtml(v.codeBlocks.expected)} found`}</strong></li>`);
    }
    if (!rows.length) return '';
    return `<ul class="check-list">${rows.join('')}</ul>`;
  }

  function renderResult() {
    const result = state.result || { ok: false, error: 'No transfer result is available.' };
    const ok = Boolean(result.ok);
    const warnings = Array.isArray(result.warnings) ? result.warnings : [];
    const failedMedia = Array.isArray(result.failedMedia) ? result.failedMedia : [];
    const canCopyMedia = failedMedia.some((item) => item && item.dataUri);
    const canRetry = Boolean(state.payload && result.articleId && state.payload.article.id === result.articleId);
    const hasTab = Boolean(result.tabId);
    const copyNote = state.mediaCopyNote;
    return `
      <section class="result-view">
        <div class="result-hero ${ok ? 'is-ok' : 'is-fail'}">
          <div class="result-mark" aria-hidden="true">${ok ? icons.check : icons.alert}</div>
          <div class="eyebrow">${ok ? 'Inserted into Medium — not published' : 'Insertion did not finish'}</div>
          <h1 class="result-title">${ok ? 'Review it in Medium.' : 'Check the Medium tab.'}</h1>
          <p class="result-copy">
            ${
              ok
                ? failedMedia.length
                  ? 'The text and code are in your open Medium story, but some images or formulas still need a quick manual copy. Stet stopped before Publish.'
                  : 'The approved draft is in your open Medium story. Stet stopped before Publish. Check the title, images, and formulas, then publish from Medium yourself.'
                : escapeHtml(result.error || 'The draft could not be inserted into Medium.')
            }
          </p>
        </div>

        <div class="result-card">
          <div class="result-article">
            <span>${escapeHtml(result.title || 'Untitled draft')}</span>
            ${result.version ? `<span class="version-chip">v${escapeHtml(result.version)}</span>` : ''}
          </div>
          <div class="result-meta">${escapeHtml(timeAgo(result.at))}${result.replacedBody ? ' · replaced the existing body' : ''}${result.receiptSaved === false ? ' · receipt not saved in Stet' : ''}</div>
          ${verificationRows(result)}
        </div>

        ${
          failedMedia.length
            ? `<div class="warning-panel media-recovery">
                <h2>${failedMedia.length} media item${failedMedia.length === 1 ? '' : 's'} need${failedMedia.length === 1 ? 's' : ''} a manual paste</h2>
                <p>Medium did not accept ${failedMedia.length === 1 ? 'this item' : 'these items'} automatically. Each one has a visible placeholder where it belongs in the story. Use Copy image below, then click that placeholder in Medium and press ⌘V (Mac) or Ctrl+V (Windows).</p>
                <ul class="failed-media-list">
                  ${failedMedia
                    .map(
                      (item, index) => `<li class="failed-media-row">
                        <span class="failed-media-info"><strong>${escapeHtml(item.kind === 'formula' ? 'Display formula' : 'Image')}</strong><span>${escapeHtml(item.label || item.filename || 'Media item')}</span></span>
                        ${
                          item.dataUri
                            ? `<button class="btn btn-secondary btn-small" type="button" data-action="copy-media" data-media-index="${index}">${icons.copy} Copy image</button>`
                            : ''
                        }
                      </li>`,
                    )
                    .join('')}
                </ul>
                ${
                  !canCopyMedia
                    ? `<p class="media-copy-note">Copy buttons are shown right after insertion. Right-click the image or formula in Stet and choose “Copy image” to add it manually.</p>`
                    : ''
                }
                ${copyNote ? `<p class="media-copy-note ${copyNote.ok ? 'is-ok' : 'is-error'}">${escapeHtml(copyNote.text)}</p>` : ''}
              </div>`
            : ''
        }
        ${
          warnings.length
            ? `<div class="warning-panel">
                <h2>${ok ? 'Give these a quick check in Medium' : 'Details'}</h2>
                <ul>${warnings.map((warning) => `<li>${escapeHtml(warning)}</li>`).join('')}</ul>
              </div>`
            : ''
        }
        ${
          result.mayHaveChanged && !ok
            ? `<div class="warning-panel"><h2>The Medium draft may have changed</h2><p>Part of the insertion ran before the failure. Look at the open Medium story before trying again so you do not create duplicates.</p></div>`
            : ''
        }

        <div class="result-actions">
          ${
            ok
              ? `${hasTab ? `<button class="btn btn-primary btn-block" type="button" data-action="go-medium">${icons.external} Go to the Medium tab</button>` : ''}`
              : `${canRetry ? `<button class="btn btn-primary btn-block" type="button" data-action="retry">Back to the approval sheet</button>` : ''}
                 ${canRetry ? renderCopyFallback(true) : ''}`
          }
          <button class="btn btn-secondary btn-block" type="button" data-action="back-to-list">Back to drafts</button>
        </div>
        <p class="result-footnote">Stet never clicks Publish, adds tags in Medium, or touches payment and distribution controls. You stay in charge of the final step.</p>
      </section>`;
  }

  function renderSettings() {
    const paired = Boolean(state.config.token);
    return `
      <section class="settings-view">
        <div class="review-top">
          <button class="link-btn back-btn" type="button" data-action="settings-back">← Back</button>
        </div>
        <div class="eyebrow">Extension settings</div>
        <h1 class="hero-title small">${paired ? 'Paired with your desk.' : 'Not paired yet.'}</h1>
        <div class="settings-card">
          <div class="settings-row"><span>Stet server</span><code>${escapeHtml(state.config.serverUrl)}</code></div>
          <div class="settings-row"><span>Connection</span><span class="${paired ? 'status-ok' : 'status-off'}">${paired ? 'Paired' : 'Not paired'}</span></div>
          <div class="settings-row"><span>Extension</span><code>v${EXTENSION_VERSION}</code></div>
        </div>
        <p class="settings-copy">Pairing uses a one-time code generated in Stet’s Medium check panel. The token lives only in this browser and can be revoked by unpairing here or deleting the token in Stet.</p>
        ${
          paired
            ? `<button class="btn btn-secondary btn-block" type="button" data-action="change-pairing">Pair again with a new code</button>
               <button class="btn btn-danger-ghost btn-block" type="button" data-action="unpair">Unpair this extension</button>
               <p class="settings-copy small">To point Stet at a different server, unpair and pair again using the new address.</p>`
            : `<button class="btn btn-primary btn-block" type="button" data-action="change-pairing">Enter a pairing code</button>`
        }
      </section>`;
  }

  // -------------------------------------------------------------------------
  // Data flows
  // -------------------------------------------------------------------------

  async function fetchContext() {
    state.tabLoading = true;
    const response = await sendBackground({ type: 'stet:context', tabId: testTabId });
    if (response && response.ok) {
      return {
        id: response.tabId ?? null,
        isMedium: Boolean(response.isMedium),
        ready: Boolean(response.ready),
        url: response.url || '',
        hasTitle: Boolean(response.hasTitle),
        hasSubtitle: Boolean(response.hasSubtitle),
        hasBody: Boolean(response.hasBody),
        hasBodyContent: Boolean(response.hasBodyContent),
        titleText: response.titleText || '',
        bodyChars: Number(response.bodyChars) || 0,
        error: response.error || null,
      };
    }
    return {
      id: null,
      isMedium: false,
      ready: false,
      url: '',
      hasTitle: false,
      hasSubtitle: false,
      hasBody: false,
      hasBodyContent: false,
      titleText: '',
      bodyChars: 0,
      error: (response && response.error) || 'Could not check the open tab.',
    };
  }

  async function refreshContextOnly() {
    state.tabLoading = true;
    // Update the refresh button state without a full re-render if possible.
    const refreshButtons = view.querySelectorAll('[data-action="refresh-context"]');
    refreshButtons.forEach((button) => button.setAttribute('disabled', ''));
    const context = await fetchContext();
    state.tab = context;
    state.tabLoading = false;
  }

  async function refreshContextAndRender() {
    await refreshContextOnly();
    if (state.route === 'review' && !state.tab.ready) state.approved = false;
    if (state.route === 'review' && state.payload && state.payload.stats && state.payload.stats.blocks === 0) state.approved = false;
    if (state.route === 'list' || state.route === 'review') render();
    else updateHeader();
  }

  async function loadArticles() {
    state.listLoading = true;
    state.listError = null;
    if (state.route === 'list') render();
    const response = await sendBackground({ type: 'stet:list' });
    state.listLoading = false;
    if (response && response.ok) {
      state.articles = Array.isArray(response.articles) ? response.articles : [];
      if (state.route === 'list') render();
      return;
    }
    if (response && (response.code === 'UNPAIRED' || response.status === 401)) {
      await handleUnpaired(response.error);
      return;
    }
    state.listError = (response && response.error) || 'Could not load drafts from Stet.';
    if (state.route === 'list') render();
  }

  async function handleUnpaired(message) {
    state.config.token = '';
    try {
      await chrome.storage.local.remove(['token']);
    } catch {
      // storage may be unavailable in odd browser states; the UI still resets
    }
    state.route = 'pair';
    state.pairError = message || 'Pair this extension with Stet to continue.';
    state.articles = [];
    state.payload = null;
    state.selected = null;
    state.approved = false;
    state.tab = null;
    state.tabLoading = false;
    updateHeader();
    render();
  }

  async function openList() {
    state.route = 'list';
    state.selected = null;
    state.payload = null;
    state.payloadLoading = false;
    state.payloadError = null;
    state.approved = false;
    state.starting = false;
    state.copyState = 'idle';
    state.copyError = null;
    state.copyHtml = '';
    state.copyText = '';
    state.copyNote = null;
    state.mediaCopyNote = null;
    render();
    await refreshContextOnly();
    if (state.route === 'list') {
      state.tabLoading = false;
      render();
    }
  }

  async function prefetchCopy(payload) {
    const articleId = payload.article.id;
    const version = payload.article.version;
    state.copyState = 'loading';
    state.copyError = null;
    const response = await sendBackground({ type: 'stet:prepare-copy', payload });
    if (state.route !== 'review' || !state.payload || state.payload.article.id !== articleId || state.payload.article.version !== version) {
      return;
    }
    if (response && response.ok) {
      state.copyHtml = response.html || '';
      state.copyText = response.plainText || '';
      state.copyState = 'ready';
    } else {
      state.copyState = 'error';
      state.copyError = (response && response.error) || 'Could not prepare the HTML.';
    }
    updateCopyUi();
  }

  function updateCopyUi() {
    // Copy state can resolve while the user is looking at the review screen.
    // Re-render only when the approval box is not actively in use.
    const active = document.activeElement;
    if (active && active.id === 'approve') return;
    if (state.route === 'review' && state.payload) render();
    else if (state.route === 'result') render();
  }

  async function openReview(articleId, summary) {
    const article = state.articles.find((item) => item.id === articleId) || summary || null;
    state.route = 'review';
    state.selected = article;
    state.payload = null;
    state.payloadError = null;
    state.payloadLoading = true;
    state.approved = false;
    state.starting = false;
    state.copyState = 'idle';
    state.copyError = null;
    state.copyHtml = '';
    state.copyText = '';
    state.copyNote = null;
    state.mediaCopyNote = null;
    render();

    const contextPromise = fetchContext();
    const payloadPromise = sendBackground({ type: 'stet:payload', articleId });

    state.tabLoading = true;
    const [context, payloadResponse] = await Promise.all([contextPromise, payloadPromise]);
    if (state.route !== 'review' || !state.selected || state.selected.id !== articleId) return;

    state.tab = context;
    state.tabLoading = false;
    if (payloadResponse && payloadResponse.ok && payloadResponse.payload) {
      state.payload = payloadResponse.payload;
      state.payloadError = null;
      if (!state.tab.ready || !state.payload.stats || state.payload.stats.blocks === 0) state.approved = false;
    } else if (payloadResponse && (payloadResponse.code === 'UNPAIRED' || payloadResponse.status === 401)) {
      await handleUnpaired(payloadResponse.error);
      return;
    } else {
      state.payload = null;
      state.payloadError = (payloadResponse && payloadResponse.error) || 'The draft could not be prepared for transfer.';
    }
    state.payloadLoading = false;
    render();

    if (state.payload) {
      // Resolve image/formula bytes now so the manual-copy fallback can be
      // written synchronously from a later click.
      void prefetchCopy(state.payload);
    }
  }

  async function startPair(event) {
    event.preventDefault();
    if (state.pairing) return;

    const serverInput = document.getElementById('server-input');
    const codeInput = document.getElementById('code-input');
    state.pairServerInput = serverInput ? serverInput.value : state.pairServerInput;
    state.pairCodeInput = codeInput ? codeInput.value : state.pairCodeInput;
    const normalizedServer = normalizeServerInput(state.pairServerInput);
    const code = String(state.pairCodeInput || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!normalizedServer) {
      state.pairError = 'Enter a valid server address, like http://127.0.0.1:4317';
      render();
      return;
    }
    if (code.length !== 6) {
      state.pairError = 'Enter the 6-character pairing code shown in Stet.';
      render();
      return;
    }

    state.pairing = true;
    state.pairError = null;
    render();

    const response = await sendBackground({ type: 'stet:pair', serverUrl: normalizedServer, code });
    state.pairing = false;
    if (!response || !response.ok) {
      state.pairError = (response && response.error) || 'Could not pair with Stet.';
      render();
      const input = document.getElementById('code-input');
      if (input) input.focus();
      return;
    }

    state.config.token = 'paired';
    state.config.serverUrl = response.serverUrl || normalizedServer;
    state.pairCodeInput = '';
    state.pairError = null;
    state.lastTransfer = null;
    state.autoFocusDone = true;
    showToast('Extension paired. You are connected to Stet.');
    await openList();
    void loadArticles();
  }

  async function unpair() {
    await sendBackground({ type: 'stet:unpair' });
    state.config.token = '';
    state.pairCodeInput = '';
    state.pairError = null;
    state.pairServerInput = state.config.serverUrl;
    state.articles = [];
    state.lastTransfer = null;
    state.tab = null;
    state.tabLoading = false;
    state.payload = null;
    state.route = 'pair';
    state.autoFocusDone = true;
    showToast('Extension unpaired.');
    render();
  }

  function syncInsertButton() {
    const button = document.getElementById('insert-btn');
    if (button) button.disabled = !canInsert();
  }

  async function startInsert() {
    if (!canInsert() || state.starting) return;
    const payload = state.payload;
    const tabId = state.tab.id;
    state.starting = true;
    state.route = 'progress';
    state.progress = { stage: 'start', message: 'Starting transfer…' };
    render();

    const response = await sendBackground({ type: 'stet:transfer', tabId, payload });
    state.starting = false;

    if (response && response.result) {
      handleResult(response.result);
      return;
    }
    handleResult({
      ok: false,
      articleId: payload.article.id,
      title: payload.article.title,
      version: payload.article.version,
      error: (response && response.error) || 'The transfer failed before it reached Medium.',
      warnings: [],
      tabId,
      at: new Date().toISOString(),
    });
  }

  function handleResult(result) {
    const normalized = { ...result };
    if (normalized.ok) {
      normalized.replacedBody = normalized.replacedBody ?? (state.tab && (state.tab.hasBodyContent || Boolean(state.tab.titleText)));
      const index = state.articles.findIndex((article) => article.id === normalized.articleId);
      if (index >= 0) {
        state.articles[index] = {
          ...state.articles[index],
          mediumDraftUrl: normalized.mediumDraftUrl || state.articles[index].mediumDraftUrl,
          transferredAt: normalized.at,
          transferredVersion: normalized.version,
        };
      }
    }
    state.result = normalized;
    state.lastTransfer = normalized;
    state.mediaCopyNote = null;
    state.approved = false;
    state.route = 'result';
    render();
  }

  async function copyRichHtml() {
    if (state.copyState !== 'ready' || !state.copyHtml) return;
    try {
      const item = new ClipboardItem({
        'text/html': new Blob([state.copyHtml], { type: 'text/html' }),
        'text/plain': new Blob([state.copyText || ''], { type: 'text/plain' }),
      });
      await navigator.clipboard.write([item]);
      state.copyNote = {
        ok: true,
        text: 'Copied. Click inside the Medium story body and press ⌘V (Mac) or Ctrl+V (Windows). Medium accepts text and code this way; images and display formulas may need to be added individually. Add the title and subtitle in Medium yourself.',
      };
      if (testTabId === undefined) showToast('Rich HTML copied.');
    } catch (error) {
      state.copyNote = {
        ok: false,
        text: `Could not copy automatically: ${error instanceof Error ? error.message : 'clipboard error'}. Select the article in Stet and copy it from there instead.`,
      };
    }
    if (state.route === 'review' || state.route === 'result') render();
  }

  async function copyFailedMedia(index) {
    const result = state.result;
    const item = result && Array.isArray(result.failedMedia) ? result.failedMedia[index] : null;
    if (!item) return;
    if (!item.dataUri) {
      state.mediaCopyNote = {
        ok: false,
        text: 'Copy buttons are only available right after insertion. Right-click the image or formula in Stet and choose “Copy image”.',
      };
      render();
      return;
    }
    try {
      const blob = dataUriToBlob(item.dataUri);
      const clipboardItem = new ClipboardItem({ [blob.type || 'image/png']: blob });
      await navigator.clipboard.write([clipboardItem]);
      state.mediaCopyNote = {
        ok: true,
        text: `Copied ${item.label || 'the image'}. In Medium, click its placeholder and press ⌘V (Mac) or Ctrl+V (Windows) to paste over it.`,
      };
      if (testTabId === undefined) showToast('Image copied.');
    } catch (error) {
      state.mediaCopyNote = {
        ok: false,
        text: `Could not copy the image automatically: ${error instanceof Error ? error.message : 'clipboard error'}. Right-click the image or formula in Stet and choose “Copy image”.`,
      };
    }
    if (state.route === 'result') render();
  }

  async function goToMediumTab() {
    const result = state.result;
    if (!result) return;
    try {
      if (result.tabId) {
        const tab = await chrome.tabs.update(result.tabId, { active: true });
        if (tab && tab.windowId !== undefined && chrome.windows && chrome.windows.update) {
          try {
            await chrome.windows.update(tab.windowId, { focused: true });
          } catch {
            // focusing the window is best-effort
          }
        }
        return;
      }
      if (result.mediumDraftUrl && isSafeHttpUrl(result.mediumDraftUrl)) {
        await chrome.tabs.create({ url: result.mediumDraftUrl });
      }
    } catch {
      if (result.mediumDraftUrl && isSafeHttpUrl(result.mediumDraftUrl)) {
        try {
          await chrome.tabs.create({ url: result.mediumDraftUrl });
        } catch {
          showToast('Could not switch to the Medium tab.', 'error');
        }
      } else {
        showToast('Could not switch to the Medium tab.', 'error');
      }
    }
  }

  function openNewStory() {
    chrome.tabs.create({ url: 'https://medium.com/new-story' }).catch(() => {
      showToast('Could not open Medium.', 'error');
    });
  }

  async function dismissLast() {
    state.lastTransfer = null;
    try {
      await chrome.storage.local.remove(LAST_TRANSFER_KEY);
    } catch {
      // ignore
    }
    if (state.route === 'list') render();
  }

  // -------------------------------------------------------------------------
  // Event wiring
  // -------------------------------------------------------------------------

  view.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target.closest('[data-action]') : null;
    if (!target || !view.contains(target)) return;
    const action = target.getAttribute('data-action');

    switch (action) {
      case 'refresh-context':
        void refreshContextAndRender();
        break;
      case 'open-new-story':
        openNewStory();
        break;
      case 'reload-list':
        void loadArticles();
        break;
      case 'open-draft': {
        const id = target.getAttribute('data-id');
        if (id) void openReview(id);
        break;
      }
      case 'back-to-list':
        void openList();
        break;
      case 'retry-open':
        if (state.selected) void openReview(state.selected.id);
        break;
      case 'retry':
        if (state.result && state.result.articleId && state.payload && state.result.articleId === state.payload.article.id) {
          void openReview(state.result.articleId, state.selected);
        }
        break;
      case 'insert':
        void startInsert();
        break;
      case 'copy-rich':
        void copyRichHtml();
        break;
      case 'copy-media': {
        const index = Number(target.getAttribute('data-media-index'));
        if (Number.isInteger(index) && index >= 0) void copyFailedMedia(index);
        break;
      }
      case 'go-medium':
        void goToMediumTab();
        break;
      case 'view-last':
        if (state.lastTransfer) {
          state.result = state.lastTransfer;
          state.mediaCopyNote = null;
          state.route = 'result';
          render();
        }
        break;
      case 'dismiss-last':
        void dismissLast();
        break;
      case 'change-pairing':
        state.pairServerInput = state.config.serverUrl;
        state.pairCodeInput = '';
        state.pairError = null;
        state.route = 'pair';
        state.autoFocusDone = false;
        render();
        break;
      case 'unpair':
        void unpair();
        break;
      case 'settings-back':
        if (state.config.token) {
          state.route = state.route === 'settings' ? 'list' : 'settings';
          render();
        } else {
          state.route = 'pair';
          render();
        }
        break;
      default:
        break;
    }
  });

  view.addEventListener('change', (event) => {
    const target = event.target;
    if (target && target.id === 'approve') {
      state.approved = Boolean(target.checked);
      syncInsertButton();
    }
  });

  view.addEventListener('submit', (event) => {
    if (event.target && event.target.id === 'pair-form') {
      void startPair(event);
    }
  });

  view.addEventListener('input', (event) => {
    const target = event.target;
    if (!(target instanceof HTMLInputElement)) return;
    if (target.id === 'server-input') {
      state.pairServerInput = target.value;
    }
    if (target.id === 'code-input') {
      const cleaned = target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
      if (target.value !== cleaned) target.value = cleaned;
      state.pairCodeInput = cleaned;
    }
  });

  settingsBtn.addEventListener('click', () => {
    if (state.route === 'settings') {
      state.route = state.config.token ? 'list' : 'pair';
    } else {
      if (!state.config.token && state.route !== 'pair') {
        state.route = 'pair';
      } else {
        state.route = 'settings';
      }
      state.fromSettings = false;
    }
    render();
  });

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message.type !== 'string') return false;
    if (message.type === 'stet:popup-copy-image') {
      // The background worker asks the open popup to put an image on the
      // clipboard while it still has document focus; then the worker sends a
      // trusted paste shortcut to the Medium tab.
      (async () => {
        try {
          const blob = dataUriToBlob(message.dataUri);
          await navigator.clipboard.write([
            new ClipboardItem({ [blob.type || message.mime || 'image/png']: blob }),
          ]);
          sendResponse({ ok: true });
        } catch (error) {
          sendResponse({
            ok: false,
            error: error instanceof Error ? error.message : 'The popup could not write the image to the clipboard.',
          });
        }
      })();
      return true;
    }
    if (message.type !== 'stet:progress') return false;
    state.progress = { stage: message.stage || '', message: message.message || 'Working…' };
    if (state.route === 'progress') {
      const messageEl = document.getElementById('progress-message');
      if (messageEl) messageEl.textContent = state.progress.message;
    }
    return false;
  });

  // Keep the popup honest if storage changes elsewhere (for example, another
  // popup or an updated last-transfer receipt).
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.lastTransfer) {
      state.lastTransfer = changes.lastTransfer.newValue || null;
    }
  });

  // -------------------------------------------------------------------------
  // Boot
  // -------------------------------------------------------------------------

  async function boot() {
    state.route = 'boot';
    render();
    let stored = {};
    try {
      stored = await chrome.storage.local.get([SERVER_KEY, 'token', LAST_TRANSFER_KEY]);
    } catch {
      stored = {};
    }
    const serverUrl = normalizeServerInput(stored[SERVER_KEY] || DEFAULT_SERVER_URL) || DEFAULT_SERVER_URL;
    const hasToken = typeof stored.token === 'string' && stored.token.length > 0;
    state.config = { serverUrl, token: hasToken ? stored.token : '' };
    state.pairServerInput = serverUrl;
    state.lastTransfer = stored[LAST_TRANSFER_KEY] || null;

    if (!hasToken) {
      state.route = 'pair';
      state.tabLoading = false;
      render();
      return;
    }

    state.route = 'list';
    state.listLoading = true;
    state.tabLoading = true;
    render();

    const [context, listResponse] = await Promise.all([
      fetchContext(),
      sendBackground({ type: 'stet:list' }),
    ]);
    state.tab = context;
    state.tabLoading = false;
    state.listLoading = false;

    if (listResponse && listResponse.ok) {
      state.articles = Array.isArray(listResponse.articles) ? listResponse.articles : [];
    } else if (listResponse && (listResponse.code === 'UNPAIRED' || listResponse.status === 401)) {
      await handleUnpaired(listResponse.error);
      return;
    } else {
      state.listError = (listResponse && listResponse.error) || 'Could not load drafts from Stet.';
    }
    render();
  }

  void boot();
})();

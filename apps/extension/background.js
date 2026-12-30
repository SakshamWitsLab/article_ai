/* Stet extension service worker.
 * Talks to the local Stet server, resolves images/formulas to data URIs, and
 * coordinates insertion into the active Medium story tab. It never publishes.
 */

const DEFAULT_SERVER_URL = 'http://127.0.0.1:4317';
const SERVER_KEY = 'serverUrl';
const TOKEN_KEY = 'token';
const LAST_TRANSFER_KEY = 'lastTransfer';

let transferInFlight = false;
const debuggerTabs = new Set();

function isMacPlatform() {
  const platform =
    (typeof navigator !== 'undefined' && (navigator.userAgentData?.platform || navigator.platform)) || '';
  return /mac/i.test(platform);
}

async function detachDebugger(tabId) {
  if (tabId === null || tabId === undefined || !debuggerTabs.has(Number(tabId))) return;
  debuggerTabs.delete(Number(tabId));
  try {
    await chrome.debugger.detach({ tabId: Number(tabId) });
  } catch {
    // The tab may already be closed or detached.
  }
}

async function ensureDebugger(tabId) {
  const id = Number(tabId);
  if (!Number.isFinite(id)) throw new Error('No Medium tab is available for the paste shortcut.');
  if (debuggerTabs.has(id)) return;
  try {
    await chrome.debugger.attach({ tabId: id }, '1.3');
    debuggerTabs.add(id);
    return;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/already attached/i.test(message)) {
      // A leftover attach from a restarted worker can still be ours; probe it.
      try {
        await chrome.debugger.sendCommand({ tabId: id }, 'Runtime.evaluate', {
          expression: '1',
          returnByValue: true,
        });
        debuggerTabs.add(id);
        return;
      } catch {
        throw new Error('Close DevTools on the Medium tab and try again. Chrome allows only one debugger attachment at a time.');
      }
    }
    throw new Error(`Chrome could not attach its paste helper to the Medium tab: ${message}`);
  }
}

async function sendTrustedPaste(tabId) {
  await ensureDebugger(tabId);
  const id = Number(tabId);
  const modifiers = isMacPlatform() ? 4 : 2; // CDP: 4 = Meta/Command, 2 = Ctrl
  const key = {
    key: 'v',
    code: 'KeyV',
    windowsVirtualKeyCode: 86,
    nativeVirtualKeyCode: 86,
    modifiers,
  };
  await chrome.debugger.sendCommand({ tabId: id }, 'Input.dispatchKeyEvent', {
    type: 'rawKeyDown',
    ...key,
    commands: ['paste'],
  });
  await chrome.debugger.sendCommand({ tabId: id }, 'Input.dispatchKeyEvent', {
    type: 'keyUp',
    ...key,
  });
}

function requestPopupCopyImage(dataUri, mime) {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage(
        { type: 'stet:popup-copy-image', dataUri, mime: mime || 'image/png' },
        (response) => {
          const lastError = chrome.runtime.lastError;
          if (lastError) {
            resolve({ ok: false, error: lastError.message || 'The popup is not open to write the clipboard image.' });
            return;
          }
          resolve(response || { ok: false, error: 'The popup did not answer the clipboard request.' });
        },
      );
    } catch (error) {
      resolve({ ok: false, error: error instanceof Error ? error.message : 'Could not ask the popup to copy the image.' });
    }
  });
}

class ApiError extends Error {
  constructor(message, status = 0, data = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.data = data;
  }
}

function normalizeServerUrl(value) {
  let raw = String(value ?? '').trim();
  if (!raw) raw = DEFAULT_SERVER_URL;
  if (!/^https?:\/\//i.test(raw)) raw = `http://${raw}`;
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('Enter a valid server address, like http://127.0.0.1:4317');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('The Stet server address must start with http:// or https://');
  }
  return url.origin;
}

async function loadConfig() {
  const stored = await chrome.storage.local.get([SERVER_KEY, TOKEN_KEY]);
  let serverUrl = DEFAULT_SERVER_URL;
  try {
    serverUrl = normalizeServerUrl(stored[SERVER_KEY] || DEFAULT_SERVER_URL);
  } catch {
    serverUrl = DEFAULT_SERVER_URL;
  }
  return {
    serverUrl,
    token: typeof stored[TOKEN_KEY] === 'string' ? stored[TOKEN_KEY] : '',
  };
}

function errorPayload(error) {
  if (error instanceof ApiError) {
    if (error.status === 401) {
      return {
        ok: false,
        code: 'UNPAIRED',
        error: 'This extension is not paired with Stet, or its pairing was revoked. Generate a new code in Stet and pair again.',
      };
    }
    return { ok: false, code: error.status === 0 ? 'OFFLINE' : `HTTP_${error.status}`, error: error.message };
  }
  return { ok: false, error: error instanceof Error ? error.message : 'Something went wrong in the extension.' };
}

async function apiJson(config, path, options = {}) {
  const { method = 'GET', body, auth = true } = options;
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (auth && config.token) headers.Authorization = `Bearer ${config.token}`;

  let response;
  try {
    response = await fetch(`${config.serverUrl}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(`Could not reach Stet at ${config.serverUrl}. Is the local server running?`, 0);
  }

  const text = await response.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  if (!response.ok) {
    const message = data && typeof data.error === 'string' ? data.error : `Stet returned an error (${response.status}).`;
    throw new ApiError(message, response.status, data);
  }
  return data;
}

async function fetchBinary(config, path) {
  let response;
  try {
    response = await fetch(`${config.serverUrl}${path}`, {
      headers: { Authorization: `Bearer ${config.token}` },
      cache: 'no-store',
    });
  } catch {
    throw new ApiError(`Could not reach Stet at ${config.serverUrl}. Is the local server running?`, 0);
  }
  if (!response.ok) {
    let message = `Stet returned an error (${response.status}).`;
    try {
      const data = await response.json();
      if (data && typeof data.error === 'string') message = data.error;
    } catch {
      // keep the generic message
    }
    throw new ApiError(message, response.status);
  }
  const buffer = await response.arrayBuffer();
  const mime = (response.headers.get('content-type') || 'application/octet-stream').split(';')[0].trim();
  return { bytes: new Uint8Array(buffer), mime };
}

function bytesToBase64(bytes) {
  const chunkSize = 0x8000;
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode.apply(null, bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

function toDataUri(mime, bytes) {
  return `data:${mime || 'application/octet-stream'};base64,${bytesToBase64(bytes)}`;
}

async function resolvePayload(payload, config) {
  const fullHtml = String(payload.html ?? '');
  const placeholderHtml = typeof payload.placeholderHtml === 'string' ? payload.placeholderHtml : fullHtml;
  const plainText = String(payload.plainText ?? '');
  const replacements = new Map();
  const assetData = new Map();
  const formulaData = new Map();

  for (const asset of Array.isArray(payload.assets) ? payload.assets : []) {
    const token = asset.token || `{{stet-asset:${asset.id}}}`;
    try {
      const binary = await fetchBinary(config, `/api/extension/assets/${encodeURIComponent(asset.id)}`);
      const uri = toDataUri(binary.mime || asset.mime, binary.bytes);
      replacements.set(token, uri);
      assetData.set(asset.id, { dataUri: uri, mime: binary.mime || asset.mime, filename: asset.filename });
    } catch (error) {
      throw new Error(`Could not load the image “${asset.filename || asset.id}”: ${error.message}`);
    }
  }

  for (const formula of Array.isArray(payload.formulas) ? payload.formulas : []) {
    const token = formula.token || `{{stet-formula:${formula.hash}}}`;
    try {
      const binary = await fetchBinary(config, `/api/extension/formulas/${encodeURIComponent(formula.hash)}.png`);
      const uri = toDataUri('image/png', binary.bytes);
      replacements.set(token, uri);
      formulaData.set(formula.hash, { dataUri: uri });
    } catch (error) {
      throw new Error(`Could not load a display formula image: ${error.message}`);
    }
  }

  let resolvedHtml = fullHtml;
  for (const [token, uri] of replacements) {
    resolvedHtml = resolvedHtml.split(token).join(uri);
  }
  const leftover = resolvedHtml.match(/\{\{stet-(?:asset|formula):[^}]+\}\}/);
  const placeholderLeftover = placeholderHtml.match(/\{\{stet-(?:asset|formula):[^}]+\}\}/);
  if (leftover || placeholderLeftover) {
    const token = (leftover || placeholderLeftover)[0];
    throw new Error(`A media reference could not be resolved (${token}). Prepare the draft again from Stet.`);
  }

  const media = [];
  for (const entry of Array.isArray(payload.media) ? payload.media : []) {
    let dataUri = '';
    if (entry.kind === 'formula') {
      dataUri = (formulaData.get(entry.hash) || {}).dataUri || '';
      if (!dataUri && entry.hash) {
        try {
          const binary = await fetchBinary(config, `/api/extension/formulas/${encodeURIComponent(entry.hash)}.png`);
          dataUri = toDataUri('image/png', binary.bytes);
        } catch {
          dataUri = '';
        }
      }
    } else if (entry.assetId) {
      dataUri = (assetData.get(entry.assetId) || {}).dataUri || '';
      if (!dataUri) {
        try {
          const binary = await fetchBinary(config, `/api/extension/assets/${encodeURIComponent(entry.assetId)}`);
          dataUri = toDataUri(binary.mime || entry.mime, binary.bytes);
        } catch {
          dataUri = '';
        }
      }
    }
    if (!dataUri) {
      const what = entry.kind === 'formula' ? 'a display formula image' : `the image “${entry.filename || entry.alt || entry.assetId || 'image'}”`;
      throw new Error(`Could not load ${what}. Prepare the draft again from Stet.`);
    }
    media.push({
      ...entry,
      filename: entry.filename || (entry.kind === 'formula' ? 'formula.png' : 'image.png'),
      mime: entry.mime || (entry.kind === 'formula' ? 'image/png' : 'application/octet-stream'),
      dataUri,
    });
  }

  return { html: resolvedHtml, placeholderHtml, plainText, media };
}

function stripMediaData(result) {
  if (!result || !Array.isArray(result.failedMedia)) return result;
  return {
    ...result,
    failedMedia: result.failedMedia.map((item) => {
      const copy = { ...item };
      delete copy.dataUri;
      return copy;
    }),
  };
}

function progress(stage, message) {
  chrome.runtime.sendMessage({ type: 'stet:progress', stage, message }).catch(() => {});
}

function isMediumUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && (url.hostname === 'medium.com' || url.hostname.endsWith('.medium.com'));
  } catch {
    return false;
  }
}

async function getTargetTab(tabId) {
  if (tabId !== undefined && tabId !== null) {
    return chrome.tabs.get(Number(tabId));
  }
  const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tabs[0] ?? null;
}

async function sendToTab(tabId, message, injectIfMissing = true) {
  try {
    return await chrome.tabs.sendMessage(tabId, message);
  } catch (firstError) {
    if (!injectIfMissing) throw firstError;
    try {
      await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
    } catch {
      throw firstError;
    }
    return chrome.tabs.sendMessage(tabId, message);
  }
}

async function getContext(tabId) {
  const base = { ok: true, tabId: null, isMedium: false, ready: false, url: '' };
  let tab;
  try {
    tab = await getTargetTab(tabId);
  } catch {
    return { ...base, error: 'Open a Medium story tab first.' };
  }
  if (!tab || !tab.id) return { ...base, error: 'Open a Medium story tab first.' };

  const url = tab.url || tab.pendingUrl || '';
  if (!isMediumUrl(url)) {
    return { ...base, tabId: tab.id, url };
  }

  let status;
  try {
    status = await sendToTab(tab.id, { type: 'stet:status' }, true);
  } catch {
    return {
      ...base,
      tabId: tab.id,
      isMedium: true,
      url,
      error: 'Could not reach the Medium page. Reload the Medium tab, then try again.',
    };
  }

  const ready = Boolean(status && status.ready);
  return {
    ok: true,
    tabId: tab.id,
    isMedium: true,
    url: (status && status.url) || url,
    ready,
    hasTitle: Boolean(status && status.hasTitle),
    hasSubtitle: Boolean(status && status.hasSubtitle),
    hasBody: Boolean(status && status.hasBody),
    hasBodyContent: Boolean(status && status.hasBodyContent),
    titleText: status && typeof status.titleText === 'string' ? status.titleText : '',
    bodyChars: status && Number.isFinite(status.bodyChars) ? status.bodyChars : 0,
    editableCount: status && Number.isFinite(status.editableCount) ? status.editableCount : 0,
    error: ready ? undefined : 'No Medium story editor was found on this page. Open medium.com/new-story or a draft’s edit page.',
  };
}

async function runTransfer(message) {
  const payload = message.payload;
  if (!payload || !payload.article || typeof payload.html !== 'string') {
    throw new Error('No approved draft was provided.');
  }
  if (transferInFlight) {
    throw new Error('Another transfer is already running. Wait for it to finish.');
  }
  transferInFlight = true;

  const title = payload.article.title || 'Untitled draft';
  const version = payload.article.version ?? null;
  let tabId = message.tabId ?? null;
  const startedAt = new Date().toISOString();

  try {
    const config = await loadConfig();
    if (!config.token) {
      throw new ApiError('This extension is not paired with Stet yet.', 401);
    }

    const context = await getContext(tabId);
    if (!context.isMedium || !context.ready || !context.tabId) {
      throw new Error(context.error || 'Open a Medium story editor before inserting.');
    }
    tabId = context.tabId;

    progress('assets', 'Gathering images and formulas from Stet…');
    const resolved = await resolvePayload(payload, config);

    progress(
      'insert',
      resolved.media.length
        ? `Pasting text and adding ${resolved.media.length} image${resolved.media.length === 1 ? '' : 's'} or formulas through Medium…`
        : 'Pasting the approved draft into Medium…',
    );
    const insertion = await sendToTab(tabId, {
      type: 'stet:insert',
      payload: {
        article: payload.article,
        html: resolved.placeholderHtml,
        fallbackHtml: resolved.html,
        plainText: resolved.plainText,
        media: resolved.media,
        stats: payload.stats || {},
        replaceBody: true,
        hadBodyContent: context.hasBodyContent,
        hadTitleText: Boolean(context.titleText),
        expected: {
          images: resolved.media.length,
          codeBlocks: Number(payload.stats && payload.stats.codeBlocks) || 0,
          blocks: Number(payload.stats && payload.stats.blocks) || 0,
        },
      },
    });

    if (!insertion || typeof insertion !== 'object') {
      throw new Error('The Medium page did not report back. Check the Medium tab before trying again.');
    }
    if (!insertion.ok) {
      const failure = new Error(insertion.error || 'Medium did not accept the pasted content.');
      failure.insertion = insertion;
      throw failure;
    }

    const warnings = Array.isArray(insertion.warnings) ? [...insertion.warnings] : [];
    let receiptSaved = false;
    let receiptWarning = null;
    progress('receipt', 'Recording the transfer in Stet…');
    try {
      await apiJson(config, '/api/extension/transfer-result', {
        method: 'POST',
        body: {
          articleId: payload.article.id,
          mediumDraftUrl: typeof insertion.mediumDraftUrl === 'string' ? insertion.mediumDraftUrl : null,
          transferredVersion: version ?? undefined,
          warnings,
        },
      });
      receiptSaved = true;
    } catch (error) {
      receiptWarning = error.message;
    }

    if (receiptWarning) {
      warnings.push(`Inserted into Medium, but Stet could not save the transfer receipt: ${receiptWarning}`);
    }

    const failedMedia = Array.isArray(insertion.failedMedia) ? insertion.failedMedia : [];
    const summary = {
      ok: true,
      articleId: payload.article.id,
      title,
      version,
      mediumDraftUrl: typeof insertion.mediumDraftUrl === 'string' ? insertion.mediumDraftUrl : null,
      tabId,
      verification: insertion.verification || null,
      mediaDetails: Array.isArray(insertion.mediaDetails) ? insertion.mediaDetails : [],
      failedMedia: failedMedia.map((item) => {
        const { dataUri: _dataUri, ...meta } = item;
        return meta;
      }),
      warnings,
      at: new Date().toISOString(),
      receiptSaved,
    };
    await chrome.storage.local.set({ [LAST_TRANSFER_KEY]: summary });
    // The full data URIs are returned in-memory only so the result view can
    // offer Copy image for failed items without blowing the storage quota.
    return { ok: true, result: { ...summary, failedMedia } };
  } catch (error) {
    const details = error && error.insertion ? error.insertion : null;
    const failure = {
      ok: false,
      articleId: payload.article.id || null,
      title,
      version,
      mediumDraftUrl: null,
      tabId,
      error: error instanceof Error ? error.message : 'The transfer failed.',
      code: error instanceof ApiError && error.status === 401 ? 'UNPAIRED' : undefined,
      warnings: details && Array.isArray(details.warnings) ? details.warnings : [],
      verification: details ? details.verification || null : null,
      failedMedia: details && Array.isArray(details.failedMedia) ? details.failedMedia : [],
      mayHaveChanged: Boolean(details && details.mayHaveChanged),
      at: new Date().toISOString(),
    };
    await chrome.storage.local.set({ [LAST_TRANSFER_KEY]: stripMediaData(failure) });
    return { ok: false, error: failure.error, result: failure };
  } finally {
    await detachDebugger(tabId);
    transferInFlight = false;
  }
}

async function handleCommand(message, sender) {
  const config = await loadConfig();

  switch (message.type) {
    case 'stet:pair': {
      const serverUrl = normalizeServerUrl(message.serverUrl);
      const code = String(message.code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (code.length !== 6) throw new Error('Enter the 6-character pairing code shown in Stet.');
      const data = await apiJson(
        { serverUrl, token: '' },
        '/api/extension/pair',
        { method: 'POST', auth: false, body: { code, label: 'Chrome extension' } },
      );
      if (!data || typeof data.token !== 'string') throw new Error('Stet did not return a pairing token.');
      await chrome.storage.local.set({ [SERVER_KEY]: serverUrl, [TOKEN_KEY]: data.token });
      await chrome.storage.local.remove(LAST_TRANSFER_KEY);
      return { ok: true, serverUrl };
    }

    case 'stet:unpair': {
      await chrome.storage.local.remove([TOKEN_KEY, LAST_TRANSFER_KEY]);
      return { ok: true };
    }

    case 'stet:list': {
      if (!config.token) throw new ApiError('Not paired.', 401);
      const data = await apiJson(config, '/api/extension/articles');
      return { ok: true, articles: Array.isArray(data && data.articles) ? data.articles : [] };
    }

    case 'stet:payload': {
      if (!config.token) throw new ApiError('Not paired.', 401);
      if (!message.articleId) throw new Error('No draft was selected.');
      const data = await apiJson(config, `/api/extension/articles/${encodeURIComponent(message.articleId)}/payload`);
      return { ok: true, payload: data };
    }

    case 'stet:context': {
      return getContext(message.tabId);
    }

    case 'stet:transfer': {
      return runTransfer(message);
    }

    case 'stet:prepare-copy': {
      if (!config.token) throw new ApiError('Not paired.', 401);
      if (!message.payload) throw new Error('No approved draft was provided.');
      const resolved = await resolvePayload(message.payload, config);
      return { ok: true, html: resolved.html, plainText: resolved.plainText };
    }

    case 'stet:copy-image': {
      if (!message.dataUri) throw new Error('No image was provided to copy.');
      const copied = await requestPopupCopyImage(message.dataUri, message.mime);
      if (!copied.ok) throw new Error(copied.error || 'The image could not be placed on the clipboard.');
      return { ok: true };
    }

    case 'stet:clipboard-paste': {
      const tabId = sender && sender.tab && Number.isFinite(sender.tab.id) ? sender.tab.id : message.tabId;
      if (tabId === null || tabId === undefined) throw new Error('No Medium tab is available for the paste shortcut.');
      try {
        await sendTrustedPaste(tabId);
        return { ok: true };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : 'Chrome could not send the paste shortcut.' };
      }
    }

    default:
      throw new Error('Unknown extension command.');
  }
}

const COMMANDS = new Set([
  'stet:pair',
  'stet:unpair',
  'stet:list',
  'stet:payload',
  'stet:context',
  'stet:transfer',
  'stet:prepare-copy',
  'stet:copy-image',
  'stet:clipboard-paste',
]);

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message.type !== 'string' || !COMMANDS.has(message.type)) return false;
  handleCommand(message, sender)
    .then((response) => sendResponse(response))
    .catch((error) => sendResponse(errorPayload(error)));
  return true;
});

chrome.runtime.onInstalled.addListener(() => {
  // Keep the extension's own storage tidy; nothing to migrate in 0.1.0.
});

chrome.debugger?.onDetach?.addListener((source) => {
  if (source && source.tabId !== undefined) debuggerTabs.delete(Number(source.tabId));
});

/* Stet content script — runs only on medium.com.
 * Reads the Medium story editor, pastes approved rich HTML, verifies what
 * landed, and reports back. It never clicks Publish and never calls private
 * Medium APIs.
 */

(() => {
  if (globalThis.__stetContentReady) return;
  globalThis.__stetContentReady = true;

  const TITLE_SELECTORS = [
    '[data-testid="storyTitle"]',
    '[data-testid="editorTitle"]',
    '[data-testid="editorTitleWrite"]',
    'h3.graf--title',
    '.graf--title',
    'h3[data-placeholder="Title"]',
    '[contenteditable="true"][data-testid*="title" i]',
    '[contenteditable="true"][data-placeholder*="title" i]',
    '[contenteditable="true"][aria-label*="title" i]',
  ];

  const SUBTITLE_SELECTORS = [
    '[data-testid="storySubtitle"]',
    '[data-testid="editorSubtitle"]',
    '[data-testid="editorSubtitleWrite"]',
    'h4.graf--subtitle',
    '.graf--subtitle',
    '[contenteditable="true"][data-testid*="subtitle" i]',
    '[contenteditable="true"][data-placeholder*="subtitle" i]',
    '[contenteditable="true"][aria-label*="subtitle" i]',
  ];

  const BODY_SELECTORS = [
    '.postArticle-content[contenteditable="true"]',
    '.editor-inner[contenteditable="true"]',
    '[data-testid="storyContent"]',
    '[data-testid="editorContent"]',
    '.section-inner[contenteditable="true"]',
    '.section-inner--content',
    '[contenteditable="true"][data-testid*="content" i]',
    '[contenteditable="true"][role="textbox"]',
  ];

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const norm = (value) => String(value ?? '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
  const MEDIA_ACCEPT_TIMEOUT_MS = 1800;
  const MEDIA_UPLOAD_TIMEOUT_MS = 30000;
  const MEDIA_POLL_MS = 120;

  function escapeHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function isVisible(el) {
    if (!(el instanceof Element)) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 1 && rect.height > 1;
  }

  function isEditable(el) {
    if (!(el instanceof HTMLElement)) return false;
    if (el instanceof HTMLTextAreaElement) return !el.disabled && !el.readOnly;
    if (el instanceof HTMLInputElement) return !el.disabled && !el.readOnly;
    return el.isContentEditable || el.getAttribute('contenteditable') === 'true';
  }

  function fieldHint(el) {
    return [
      el.getAttribute('data-testid') || '',
      el.getAttribute('data-placeholder') || '',
      el.getAttribute('placeholder') || '',
      el.getAttribute('aria-label') || '',
      el.className && typeof el.className === 'string' ? el.className : '',
    ].join(' ');
  }

  function looksLikeSubtitle(el) {
    return /subtitle|sub-title|dek/i.test(fieldHint(el));
  }

  function looksLikeTitle(el) {
    if (looksLikeSubtitle(el)) return false;
    return /\btitle\b|graf--title/i.test(fieldHint(el));
  }

  function queryField(selectors, exclude = []) {
    for (const selector of selectors) {
      let candidates;
      try {
        candidates = document.querySelectorAll(selector);
      } catch {
        continue;
      }
      for (const el of candidates) {
        if (exclude.some((other) => other === el)) continue;
        if (isVisible(el) && isEditable(el)) return el;
      }
    }
    return null;
  }

  function findTitle() {
    return queryField(TITLE_SELECTORS);
  }

  function findSubtitle(title = findTitle()) {
    return queryField(SUBTITLE_SELECTORS, [title]);
  }

  // Current Medium (2026) uses one contenteditable editor root that holds the
  // title block, optional subtitle and all body blocks. Older markup kept the
  // title/subtitle as separate fields, which the fixture and legacy paths use.
  function findUnifiedEditor() {
    let candidates;
    try {
      candidates = document.querySelectorAll('.postArticle-content[contenteditable="true"]');
    } catch {
      return null;
    }
    for (const el of candidates) {
      if (!(el instanceof HTMLElement)) continue;
      if (!isVisible(el) || !isEditable(el)) continue;
      const titleInside = el.querySelector(
        '.graf--title, [data-testid*="title" i], [data-placeholder*="title" i], [aria-label*="title" i]',
      );
      if (titleInside) return el;
      const outsideTitle = Array.from(document.querySelectorAll('.graf--title, [data-testid*="title" i]')).some(
        (other) => other instanceof HTMLElement && other !== el && !el.contains(other) && isVisible(other) && isEditable(other),
      );
      if (!outsideTitle) return el;
    }
    return null;
  }

  function findBody(title = findTitle(), subtitle = findSubtitle(title)) {
    for (const selector of BODY_SELECTORS) {
      let candidates;
      try {
        candidates = document.querySelectorAll(selector);
      } catch {
        continue;
      }
      for (const el of candidates) {
        if (!(el instanceof HTMLElement)) continue;
        if (el === title || el === subtitle) continue;
        if ((title && el.contains(title)) || (subtitle && el.contains(subtitle))) continue;
        if (isVisible(el) && isEditable(el)) return el;
      }
    }

    // Fallback: the biggest visible contenteditable that is not a title or
    // subtitle field. This covers Medium markup changes that keep the same
    // editing model but rename a class or test id.
    const editables = Array.from(document.querySelectorAll('[contenteditable="true"]')).filter((el) => {
      if (!(el instanceof HTMLElement)) return false;
      if (el === title || el === subtitle) return false;
      if (title && el.contains(title)) return false;
      if (subtitle && el.contains(subtitle)) return false;
      if (!isVisible(el) || !isEditable(el)) return false;
      return !looksLikeTitle(el) && !looksLikeSubtitle(el);
    });
    editables.sort((a, b) => {
      const ra = a.getBoundingClientRect();
      const rb = b.getBoundingClientRect();
      return rb.width * rb.height - ra.width * ra.height;
    });
    return editables[0] || null;
  }

  function elementText(el) {
    if (!el) return '';
    if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) return el.value;
    return el.textContent || '';
  }

  function getStatus() {
    const isMedium = /(^|\.)medium\.com$/i.test(location.hostname);
    const unified = findUnifiedEditor();
    const title = findTitle();
    const subtitle = findSubtitle(title);
    const body = unified || findBody(title, subtitle);
    const titleText = norm(elementText(title));
    let bodyText = norm(elementText(body));
    if (unified && titleText && bodyText.startsWith(titleText)) {
      bodyText = bodyText.slice(titleText.length).trim();
    }
    return {
      ok: true,
      isMedium,
      url: location.href,
      ready: Boolean(isMedium && body),
      hasTitle: Boolean(title),
      hasSubtitle: Boolean(subtitle),
      hasBody: Boolean(body),
      hasBodyContent: bodyText.length > 0,
      titleText: titleText.slice(0, 140),
      subtitleText: norm(elementText(subtitle)).slice(0, 140),
      bodyChars: bodyText.length,
      unified: Boolean(unified),
      editableCount: document.querySelectorAll('[contenteditable="true"]').length,
    };
  }

  function setEditableText(el, text) {
    const value = String(text ?? '');
    if (!el) return false;

    if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) {
      el.focus();
      const descriptor = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value');
      if (descriptor && typeof descriptor.set === 'function') descriptor.set.call(el, value);
      else el.value = value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return norm(el.value) === norm(value);
    }

    try {
      el.scrollIntoView({ block: 'center', inline: 'nearest' });
    } catch {
      // ignore scroll errors
    }
    el.focus({ preventScroll: false });

    const selection = window.getSelection();
    if (selection) {
      const range = document.createRange();
      range.selectNodeContents(el);
      selection.removeAllRanges();
      selection.addRange(range);
    }

    try {
      document.execCommand('insertText', false, value);
    } catch {
      // fall through to the direct fallback below
    }

    if (norm(el.textContent) !== norm(value)) {
      // Last-resort fallback for editors that do not implement execCommand.
      // Fires a standard input event so frameworks listening for it notice.
      el.textContent = value;
      try {
        el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }));
      } catch {
        el.dispatchEvent(new Event('input', { bubbles: true }));
      }
    }

    if (selection) {
      try {
        const range = document.createRange();
        range.selectNodeContents(el);
        range.collapse(false);
        selection.removeAllRanges();
        selection.addRange(range);
      } catch {
        // ignore selection cleanup failures
      }
    }

    return norm(el.textContent) === norm(value);
  }

  function currentBody(fallback) {
    const unified = findUnifiedEditor();
    if (unified) return unified;
    const title = findTitle();
    const subtitle = findSubtitle(title);
    return findBody(title, subtitle) || (fallback && fallback.isConnected ? fallback : null);
  }

  function selectContents(el) {
    try {
      el.focus({ preventScroll: false });
    } catch {
      // ignore focus restrictions
    }
    const selection = window.getSelection();
    if (!selection) return;
    const range = document.createRange();
    range.selectNodeContents(el);
    selection.removeAllRanges();
    selection.addRange(range);
  }

  function requestBackground(message) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(message, (response) => {
          const lastError = chrome.runtime.lastError;
          if (lastError) {
            resolve({ ok: false, error: lastError.message || 'The extension background worker did not respond.' });
            return;
          }
          resolve(response || { ok: false, error: 'The extension background worker returned no response.' });
        });
      } catch (error) {
        resolve({ ok: false, error: error instanceof Error ? error.message : 'Could not reach the extension background worker.' });
      }
    });
  }

  async function writeHtmlClipboard(html, plainText) {
    try {
      if (navigator.clipboard && typeof navigator.clipboard.write === 'function' && window.ClipboardItem) {
        await navigator.clipboard.write([
          new ClipboardItem({
            'text/html': new Blob([html], { type: 'text/html' }),
            'text/plain': new Blob([String(plainText ?? '')], { type: 'text/plain' }),
          }),
        ]);
        return true;
      }
    } catch {
      // Fall back to execCommand('copy'), which also works while the popup has focus.
    }
    const holder = document.createElement('div');
    holder.setAttribute('contenteditable', 'true');
    holder.style.cssText =
      'position:fixed;left:0;top:0;width:1px;height:1px;overflow:hidden;opacity:0.01;pointer-events:none;z-index:-1;';
    holder.innerHTML = html;
    document.body.appendChild(holder);
    let copied = false;
    try {
      const selection = window.getSelection();
      if (selection) {
        const range = document.createRange();
        range.selectNodeContents(holder);
        selection.removeAllRanges();
        selection.addRange(range);
        copied = document.execCommand('copy');
      }
    } catch {
      copied = false;
    }
    holder.remove();
    return Boolean(copied);
  }

  async function requestTrustedPaste() {
    return requestBackground({ type: 'stet:clipboard-paste' });
  }

  function blobToDataUri(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(reader.error || new Error('Could not read the image bytes.'));
      reader.readAsDataURL(blob);
    });
  }

  function dataUriToBlob(dataUri, fallbackMime) {
    const value = String(dataUri || '');
    const comma = value.indexOf(',');
    if (!value.startsWith('data:') || comma < 0) throw new Error('The media data is not a valid data URL.');
    const header = value.slice(5, comma);
    const payload = value.slice(comma + 1);
    const isBase64 = /;base64/i.test(header);
    const mimeType = fallbackMime || header.split(';')[0] || 'application/octet-stream';
    let bytes;
    if (isBase64) {
      const binary = atob(payload.replace(/\s+/g, ''));
      bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    } else {
      bytes = new TextEncoder().encode(decodeURIComponent(payload));
    }
    return new Blob([bytes], { type: mimeType });
  }

  async function toPngBlob(blob) {
    if (!blob || blob.type === 'image/png') return blob;
    try {
      const bitmap = await createImageBitmap(blob);
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const context = canvas.getContext('2d');
      if (!context) {
        if (typeof bitmap.close === 'function') bitmap.close();
        return blob;
      }
      context.drawImage(bitmap, 0, 0);
      if (typeof bitmap.close === 'function') bitmap.close();
      const png = await new Promise((resolve) => canvas.toBlob((result) => resolve(result), 'image/png'));
      return png || blob;
    } catch {
      return blob;
    }
  }

  async function prepareImageClipboard(item) {
    let pngBlob;
    try {
      pngBlob = await toPngBlob(dataUriToBlob(item.dataUri, item.mime));
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : 'Could not decode the image.' };
    }
    try {
      if (navigator.clipboard && typeof navigator.clipboard.write === 'function' && window.ClipboardItem) {
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob })]);
        return { ok: true, via: 'content' };
      }
    } catch {
      // The popup can write the clipboard while it still has focus.
    }
    try {
      const pngDataUri = await blobToDataUri(pngBlob);
      const response = await requestBackground({ type: 'stet:copy-image', dataUri: pngDataUri, mime: 'image/png' });
      if (response && response.ok) return { ok: true, via: 'popup' };
      return { ok: false, error: (response && response.error) || 'The image could not be placed on the clipboard.' };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : 'The image could not be placed on the clipboard.' };
    }
  }

  function buildPasteEvent(html, plainText) {
    const data = new DataTransfer();
    data.setData('text/html', html);
    data.setData('text/plain', plainText);
    let event;
    try {
      event = new ClipboardEvent('paste', {
        bubbles: true,
        cancelable: true,
        clipboardData: data,
      });
    } catch {
      event = new Event('paste', { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'clipboardData', { value: data });
    }
    return event;
  }

  function dispatchPaste(body, html, plainText) {
    const target = body.contains(document.activeElement) ? document.activeElement : body;
    const event = buildPasteEvent(html, plainText);
    let dispatched = false;
    try {
      dispatched = target.dispatchEvent(event);
    } catch {
      dispatched = false;
    }
    return { dispatched, defaultPrevented: Boolean(event.defaultPrevented) };
  }

  async function waitFor(predicate, timeoutMs, intervalMs = 70) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      try {
        if (predicate()) return true;
      } catch {
        // keep polling until timeout
      }
      await sleep(intervalMs);
    }
    try {
      return Boolean(predicate());
    } catch {
      return false;
    }
  }

  function verificationMarker(plainText) {
    const lines = String(plainText ?? '')
      .split(/\n+/)
      .map(norm)
      .filter(Boolean);
    for (const line of lines) {
      if (!line.includes('$') && !line.includes('\\')) {
        const alnum = (line.match(/[A-Za-z0-9]/g) || []).length;
        if (alnum >= 12) return line.slice(0, 48).trim();
      }
    }
    for (const line of lines) {
      const cleaned = line.replace(/[$\\]/g, ' ').replace(/\s+/g, ' ').trim();
      const alnum = (cleaned.match(/[A-Za-z0-9]/g) || []).length;
      if (alnum >= 12) return cleaned.slice(0, 36).trim();
    }
    return null;
  }

  function mediaCounts(el) {
    return {
      images: el ? el.querySelectorAll('img').length : 0,
      pre: el ? el.querySelectorAll('pre').length : 0,
    };
  }

  // -------------------------------------------------------------------------
  // Media upload helpers
  //
  // Live Medium rejects data-URI <img> tags during HTML paste. The body is
  // pasted with plain alphanumeric placeholder tokens instead; each image or
  // rendered display formula is then supplied as a real File through Medium's
  // editor event paths (file paste first, drag/drop second).
  // -------------------------------------------------------------------------

  function shortText(value, max = 56) {
    const text = norm(value);
    if (text.length <= max) return text;
    return `${text.slice(0, max - 1).trimEnd()}…`;
  }

  function mediaName(item) {
    if (item.kind === 'formula') {
      const latex = norm(item.latex || item.alt || '');
      return latex ? `the display formula “${shortText(latex, 48)}”` : 'the display formula';
    }
    const name = norm(item.caption || item.alt || item.filename || 'image');
    return `the image “${shortText(name, 56)}”`;
  }

  function mediaMetadata(item) {
    return {
      token: item.token,
      kind: item.kind,
      label: mediaName(item),
      filename: item.filename || '',
      mime: item.mime || 'image/png',
      alt: item.alt || item.latex || '',
      caption: item.caption || '',
      latex: item.latex || '',
    };
  }

  function mediaFallbackText(item) {
    if (item.kind === 'formula') return '[Display formula not inserted — paste the formula image here]';
    const name = shortText(item.caption || item.alt || item.filename || 'image', 54);
    return `[Image not inserted — paste “${name}” here]`;
  }

  function findPlaceholderToken(body, token) {
    if (!body || !token) return null;
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const value = node.nodeValue || '';
      const index = value.indexOf(token);
      if (index < 0) continue;
      const parent = node.parentElement;
      if (parent && /^(SCRIPT|STYLE)$/i.test(parent.tagName)) continue;
      return { node, index };
    }
    return null;
  }

  function placeholderBlock(body, textNode) {
    const parent = textNode && textNode.parentElement;
    if (!body || !parent || parent === body) return null;
    let top = parent;
    while (top.parentElement && top.parentElement !== body) top = top.parentElement;
    return top.parentElement === body ? top : null;
  }

  function selectMediaPlaceholder(body, token, wholeBlock = true) {
    const found = findPlaceholderToken(body, token);
    if (!found) return null;
    const block = placeholderBlock(body, found.node);
    const selectBlock = Boolean(wholeBlock && block && norm(block.textContent) === norm(token));
    try {
      body.focus({ preventScroll: false });
    } catch {
      try {
        body.focus();
      } catch {
        // ignore focus restrictions
      }
    }
    const selection = window.getSelection();
    if (!selection) return { ...found, block, selectedBlock: false };
    const range = document.createRange();
    try {
      if (selectBlock) range.selectNode(block);
      else {
        range.setStart(found.node, found.index);
        range.setEnd(found.node, found.index + token.length);
      }
      selection.removeAllRanges();
      selection.addRange(range);
    } catch {
      return null;
    }
    return { ...found, block, selectedBlock: selectBlock };
  }

  function dataUriToFile(dataUri, filename, fallbackMime) {
    const value = String(dataUri || '');
    const comma = value.indexOf(',');
    if (!value.startsWith('data:') || comma < 0) throw new Error('The media data is not a valid data URL.');
    const header = value.slice(5, comma);
    const payload = value.slice(comma + 1);
    const isBase64 = /;base64/i.test(header);
    const mimeType = fallbackMime || header.split(';')[0] || 'application/octet-stream';
    let bytes;
    if (isBase64) {
      const binary = atob(payload.replace(/\s+/g, ''));
      bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    } else {
      bytes = new TextEncoder().encode(decodeURIComponent(payload));
    }
    const safeName = String(filename || '').trim() || (mimeType === 'image/png' ? 'image.png' : 'image');
    return new File([bytes], safeName, { type: mimeType });
  }

  function fileDataTransfer(file) {
    const data = new DataTransfer();
    data.items.add(file);
    return data;
  }

  function buildFileClipboardEvent(data) {
    let event;
    try {
      event = new ClipboardEvent('paste', {
        bubbles: true,
        cancelable: true,
        clipboardData: data,
      });
    } catch {
      event = new Event('paste', { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'clipboardData', { value: data });
    }
    return event;
  }

  function buildFileDragEvent(type, data, clientX, clientY) {
    try {
      return new DragEvent(type, {
        bubbles: true,
        cancelable: true,
        composed: true,
        clientX,
        clientY,
        dataTransfer: data,
      });
    } catch {
      const event = new Event(type, { bubbles: true, cancelable: true });
      for (const [key, value] of Object.entries({ clientX, clientY, dataTransfer: data })) {
        try {
          Object.defineProperty(event, key, { value });
        } catch {
          // keep the partial event
        }
      }
      return event;
    }
  }

  function watchBodyMutations(body) {
    let count = 0;
    let observer = null;
    try {
      observer = new MutationObserver((records) => {
        count += records.length;
      });
      observer.observe(body, { subtree: true, childList: true, characterData: true, attributes: true });
    } catch {
      observer = null;
    }
    return {
      count: () => count,
      stop: () => {
        if (!observer) return;
        try {
          observer.disconnect();
        } catch {
          // ignore
        }
      },
    };
  }

  function newBodyImages(body, beforeSet) {
    if (!body) return [];
    return Array.from(body.querySelectorAll('img')).filter((img) => !beforeSet.has(img));
  }

  function uploadedImageSrc(img) {
    const src = String(img.getAttribute('src') || '').trim();
    return /^https?:\/\//i.test(src) && !/^data:/i.test(src) ? src : '';
  }

  function findUploadedImage(body, beforeSet) {
    return newBodyImages(body, beforeSet).find((img) => Boolean(uploadedImageSrc(img))) || null;
  }

  async function waitForUploadedImage(body, beforeSet, timeoutMs) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      const ready = findUploadedImage(body, beforeSet);
      if (ready) return ready;
      await sleep(MEDIA_POLL_MS);
    }
    return findUploadedImage(body, beforeSet);
  }

  async function attemptFilePaste(body, item, file, beforeImages) {
    const selected = selectMediaPlaceholder(body, item.token, true);
    if (!selected) return { accepted: false, skipped: true };
    const data = fileDataTransfer(file);
    const event = buildFileClipboardEvent(data);
    const target = body.contains(document.activeElement) ? document.activeElement : body;
    const watcher = watchBodyMutations(body);
    let dispatched = false;
    try {
      dispatched = target.dispatchEvent(event);
    } catch {
      dispatched = false;
    }
    const accepted = await waitFor(
      () =>
        watcher.count() > 0 ||
        newBodyImages(body, beforeImages).length > 0 ||
        !findPlaceholderToken(body, item.token),
      MEDIA_ACCEPT_TIMEOUT_MS,
    );
    watcher.stop();
    return { accepted, dispatched, defaultPrevented: Boolean(event.defaultPrevented) };
  }

  async function attemptFileDrop(body, item, file, beforeImages) {
    const found = findPlaceholderToken(body, item.token);
    if (!found) return { accepted: false, skipped: true };
    const block = placeholderBlock(body, found.node) || found.node.parentElement;
    try {
      block.scrollIntoView({ block: 'center', inline: 'nearest' });
    } catch {
      // ignore scroll failures
    }
    await sleep(80);
    if (!selectMediaPlaceholder(body, item.token, true)) return { accepted: false, skipped: true };
    const anchor = placeholderBlock(body, (findPlaceholderToken(body, item.token) || found).node) || block || body;
    const rect = anchor.getBoundingClientRect();
    const clientX = Math.max(1, Math.min(window.innerWidth - 1, rect.left + rect.width / 2));
    const clientY = Math.max(1, Math.min(window.innerHeight - 1, rect.top + Math.min(Math.max(rect.height / 2, 8), 32)));
    const under = document.elementFromPoint(clientX, clientY);
    const target = under && body.contains(under) ? under : body;
    const data = fileDataTransfer(file);
    const watcher = watchBodyMutations(body);
    let dropEvent = null;
    for (const type of ['dragenter', 'dragover', 'drop']) {
      const event = buildFileDragEvent(type, data, clientX, clientY);
      try {
        target.dispatchEvent(event);
      } catch {
        // ignore dispatch failures
      }
      if (type === 'drop') dropEvent = event;
    }
    const accepted = await waitFor(
      () =>
        watcher.count() > 0 ||
        newBodyImages(body, beforeImages).length > 0 ||
        !findPlaceholderToken(body, item.token),
      MEDIA_ACCEPT_TIMEOUT_MS,
    );
    watcher.stop();
    return { accepted, defaultPrevented: Boolean(dropEvent && dropEvent.defaultPrevented) };
  }

  // Live Medium ignores synthetic file pastes and drops. Put the image on the
  // OS clipboard as PNG and let Chrome send a real trusted paste at the
  // placeholder selection; Medium then runs its own upload flow.
  async function attemptTrustedImagePaste(body, item, beforeImages) {
    const found = findPlaceholderToken(body, item.token);
    if (!found) return { accepted: false, skipped: true };
    const clipboard = await prepareImageClipboard(item);
    if (!clipboard.ok) return { accepted: false, clipboardFailed: true, error: clipboard.error || 'clipboard-write-failed' };
    if (!selectMediaPlaceholder(body, item.token, true)) return { accepted: false, skipped: true };
    await sleep(110);
    const watcher = watchBodyMutations(body);
    const response = await requestTrustedPaste();
    if (!response || !response.ok) {
      watcher.stop();
      return { accepted: false, error: (response && response.error) || 'Chrome could not send the paste shortcut.' };
    }
    const accepted = await waitFor(
      () =>
        watcher.count() > 0 ||
        newBodyImages(body, beforeImages).length > 0 ||
        !findPlaceholderToken(body, item.token),
      MEDIA_ACCEPT_TIMEOUT_MS,
    );
    watcher.stop();
    return { accepted, via: clipboard.via || 'clipboard' };
  }

  function replacePlaceholderText(body, token, replacement) {
    const found = findPlaceholderToken(body, token);
    if (!found) return false;
    const selection = window.getSelection();
    if (selection) {
      try {
        body.focus({ preventScroll: false });
      } catch {
        // ignore focus restrictions
      }
      try {
        const range = document.createRange();
        range.setStart(found.node, found.index);
        range.setEnd(found.node, found.index + token.length);
        selection.removeAllRanges();
        selection.addRange(range);
        document.execCommand('insertText', false, replacement);
      } catch {
        // fall through to direct replacement
      }
    }
    const still = findPlaceholderToken(body, token);
    if (still) {
      still.node.nodeValue = String(still.node.nodeValue || '').replace(token, replacement);
      try {
        still.node.parentElement?.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: replacement }));
      } catch {
        // ignore event constructor differences
      }
    }
    return !findPlaceholderToken(body, token);
  }

  function clearPlaceholderToken(body, token, uploadedImg) {
    const found = findPlaceholderToken(body, token);
    if (!found) return;
    const block = placeholderBlock(body, found.node);
    const selection = window.getSelection();
    if (selection) {
      try {
        body.focus({ preventScroll: false });
      } catch {
        // ignore focus restrictions
      }
      try {
        const range = document.createRange();
        range.setStart(found.node, found.index);
        range.setEnd(found.node, found.index + token.length);
        selection.removeAllRanges();
        selection.addRange(range);
        document.execCommand('delete', false);
      } catch {
        // fall through to direct replacement
      }
    }
    const still = findPlaceholderToken(body, token);
    if (still) {
      still.node.nodeValue = String(still.node.nodeValue || '').replace(token, '');
      try {
        still.node.parentElement?.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' }));
      } catch {
        // ignore event constructor differences
      }
    }
    if (
      block &&
      block.isConnected &&
      !block.contains(uploadedImg) &&
      !norm(block.textContent) &&
      !block.querySelector('img, figure, pre, hr')
    ) {
      // Remove an empty placeholder paragraph left behind after the upload.
      let removed = false;
      if (selection) {
        try {
          body.focus({ preventScroll: false });
          const range = document.createRange();
          range.selectNode(block);
          selection.removeAllRanges();
          selection.addRange(range);
          document.execCommand('delete', false);
          removed = !block.isConnected;
        } catch {
          removed = false;
        }
      }
      if (!removed && block.isConnected) {
        try {
          block.remove();
          body.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' }));
        } catch {
          // ignore
        }
      }
    }
  }

  function applyMediaMetadata(item, img) {
    const alt = item.kind === 'formula' ? String(item.alt || item.latex || '') : String(item.alt || '');
    let altSet = null;
    if (alt) {
      try {
        img.setAttribute('alt', alt);
        try {
          img.dispatchEvent(new Event('input', { bubbles: true }));
        } catch {
          // ignore
        }
        altSet = img.getAttribute('alt') === alt;
      } catch {
        altSet = false;
      }
    }

    let captionSet = null;
    const caption = item.kind === 'image' ? String(item.caption || '').trim() : '';
    if (caption) {
      captionSet = false;
      const figure = img.closest('figure');
      let captionEl = figure ? figure.querySelector('figcaption') : null;
      if (!captionEl && figure) captionEl = figure.querySelector('[class*="caption" i][contenteditable="true"]');
      if (captionEl) {
        if (isEditable(captionEl)) {
          captionSet = setEditableText(captionEl, caption);
        } else {
          captionEl.textContent = caption;
          try {
            captionEl.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: caption }));
          } catch {
            // ignore
          }
          captionSet = norm(captionEl.textContent) === norm(caption);
        }
      }
    }
    return { altSet, captionSet };
  }

  async function insertSingleMedia(item, body, uploadTimeoutMs, options = {}) {
    const beforeImages = new Set(Array.from(body.querySelectorAll('img')));
    if (!findPlaceholderToken(body, item.token)) {
      return { ok: false, reason: 'placeholder-missing' };
    }

    let file;
    try {
      file = dataUriToFile(item.dataUri, item.filename, item.mime);
    } catch {
      replacePlaceholderText(body, item.token, mediaFallbackText(item));
      return { ok: false, reason: 'invalid-data' };
    }

    let attempt = { accepted: false };
    let method = '';
    let trustedError = '';
    const tryTrusted = async () => {
      if (attempt.accepted || attempt.skipped) return;
      const trusted = await attemptTrustedImagePaste(body, item, beforeImages);
      if (trusted.accepted) {
        attempt = trusted;
        method = 'clipboard';
      } else if (trusted.skipped) {
        attempt = trusted;
      } else if (trusted.error) {
        trustedError = trusted.error;
      }
    };
    const trySynthetic = async () => {
      if (attempt.accepted || attempt.skipped) return;
      attempt = await attemptFilePaste(body, item, file, beforeImages);
      method = 'paste';
      if (!attempt.accepted && !attempt.skipped) {
        attempt = await attemptFileDrop(body, item, file, beforeImages);
        method = 'drop';
      }
    };

    if (options.preferTrusted) {
      await tryTrusted();
      if (!attempt.accepted && !attempt.skipped) await trySynthetic();
    } else {
      await trySynthetic();
      if (!attempt.accepted && !attempt.skipped) await tryTrusted();
    }
    if (attempt.skipped) return { ok: false, reason: 'placeholder-missing' };

    if (!attempt.accepted) {
      replacePlaceholderText(body, item.token, mediaFallbackText(item));
      return { ok: false, reason: trustedError ? 'not-accepted' : 'not-accepted', detail: trustedError || null };
    }

    const uploadedImg = await waitForUploadedImage(body, beforeImages, uploadTimeoutMs);
    if (!uploadedImg) {
      replacePlaceholderText(body, item.token, mediaFallbackText(item));
      return { ok: false, reason: 'upload-timeout' };
    }

    clearPlaceholderToken(body, item.token, uploadedImg);
    const metadata = applyMediaMetadata(item, uploadedImg);
    return { ok: true, method, metadata };
  }

  function notifyProgress(stage, message) {
    try {
      chrome.runtime.sendMessage({ type: 'stet:progress', stage, message }).catch(() => {});
    } catch {
      // the popup may already be closed
    }
  }

  async function insertIntoMedium(payload) {
    const article = payload.article || {};
    const stats = payload.stats || {};
    const expected = payload.expected || {};
    const warnings = [];
    const rawHtml = typeof payload.html === 'string' ? payload.html : '';
    const fallbackHtmlPayload = typeof payload.fallbackHtml === 'string' ? payload.fallbackHtml : rawHtml;
    const mediaItems = Array.isArray(payload.media) ? payload.media.filter((item) => item && typeof item === 'object' && item.token) : [];
    const uploadTimeoutMs =
      Number.isFinite(payload.uploadTimeoutMs) && Number(payload.uploadTimeoutMs) > 0
        ? Number(payload.uploadTimeoutMs)
        : MEDIA_UPLOAD_TIMEOUT_MS;
    const title = String(article.title ?? '').trim();
    const subtitle = String(article.subtitle ?? '').trim();

    if (!/^([a-z0-9-]+\.)*medium\.com$/i.test(location.hostname)) {
      return { ok: false, error: 'Open a Medium story tab first.' };
    }
    if (!rawHtml.trim()) {
      return { ok: false, error: 'The approved draft has no body content.' };
    }

    const unified = findUnifiedEditor();
    const unifiedMode = Boolean(unified);
    let titleEl = findTitle();
    let subtitleEl = findSubtitle(titleEl);
    let titleFieldFound = Boolean(titleEl);
    let subtitleFieldFound = Boolean(subtitleEl);
    const initialBody = unified || findBody(titleEl, subtitleEl);
    if (!initialBody) {
      return { ok: false, error: 'No Medium story editor was found on this page. Open medium.com/new-story or a draft’s edit page.' };
    }

    const bodyWasFilled = norm(initialBody.textContent).length > 0;
    const bodyBeforeText = norm(initialBody.textContent);
    const bodyBeforeMedia = mediaCounts(initialBody);
    const bodyPlainText = String(payload.plainText ?? '');
    const marker = verificationMarker(bodyPlainText) || verificationMarker(bodyPlainText ? bodyPlainText : String(payload.plainText ?? ''));

    let html;
    let plainText;
    if (unifiedMode) {
      const titleHtml = title
        ? `<h3 class="graf graf--h3 graf--leading graf--title">${escapeHtml(title)}</h3>`
        : '';
      const subtitleHtml = subtitle ? `<h4 class="graf graf--h4 graf--subtitle">${escapeHtml(subtitle)}</h4>` : '';
      html = [titleHtml, subtitleHtml, rawHtml].filter(Boolean).join('\n');
      plainText = [title, subtitle, bodyPlainText].filter(Boolean).join('\n\n');
    } else {
      const fallbackPrefix = `${!titleFieldFound && title ? `<h3 class="graf graf--h3 graf--title">${escapeHtml(title)}</h3>` : ''}${
        !subtitleFieldFound && subtitle ? `<h4 class="graf graf--h4 graf--subtitle">${escapeHtml(subtitle)}</h4>` : ''
      }`;
      html = fallbackPrefix ? `${fallbackPrefix}\n${rawHtml}` : rawHtml;
      plainText = [!titleFieldFound && title ? title : '', !subtitleFieldFound && subtitle ? subtitle : '', bodyPlainText]
        .filter(Boolean)
        .join('\n\n');
    }

    const markerWasPresent = marker ? bodyBeforeText.includes(marker) : false;
    const initialFirstChild = initialBody.firstElementChild;
    let pasteActivity = 0;
    let activityWatcher = null;
    const beginActivityWatch = () => {
      if (activityWatcher) activityWatcher.stop();
      const target = currentBody(initialBody) || initialBody;
      const watcher = watchBodyMutations(target);
      activityWatcher = watcher;
      return watcher;
    };
    const endActivityWatch = () => {
      if (!activityWatcher) return;
      pasteActivity += activityWatcher.count();
      activityWatcher.stop();
      activityWatcher = null;
    };

    const checkPasted = () => {
      const current = currentBody(initialBody);
      if (!current) return false;
      const text = norm(current.textContent);
      const media = mediaCounts(current);
      const textOk = marker ? text.includes(marker) : false;
      const mediaChanged = media.images !== bodyBeforeMedia.images || media.pre !== bodyBeforeMedia.pre;
      const textChanged = text !== bodyBeforeText;
      // DOM node identity (or observed editor mutations) changes when an editor
      // really replaces the body, letting a repeat transfer still verify.
      const observedActivity = pasteActivity + (activityWatcher ? activityWatcher.count() : 0);
      const nodesChanged = current !== initialBody || current.firstElementChild !== initialFirstChild || observedActivity > 0;
      if (marker) {
        if (!textOk) return false;
        if (markerWasPresent) return textChanged || mediaChanged || nodesChanged;
        return true;
      }
      return textChanged || mediaChanged || nodesChanged;
    };

    // -----------------------------------------------------------------------
    // 1. Replace the editor content: synthetic rich paste first, then the
    // browser's real clipboard paste for Medium, or insertHTML on simple pages.
    // -----------------------------------------------------------------------
    let body = initialBody;
    let pasteMethod = '';
    const trySyntheticPaste = async () => {
      const current = currentBody(body);
      if (!current) return false;
      body = current;
      selectContents(body);
      await sleep(90);
      beginActivityWatch();
      let pasteInfo = { dispatched: false, defaultPrevented: false };
      try {
        pasteInfo = dispatchPaste(body, html, plainText);
      } catch {
        pasteInfo = { dispatched: false, defaultPrevented: false };
      }
      const accepted = await waitFor(checkPasted, 950);
      endActivityWatch();
      if (!accepted && !marker && pasteInfo.defaultPrevented) {
        const latest = currentBody(body);
        if (latest && norm(latest.textContent).length > 0) return true;
      }
      return accepted;
    };

    let accepted = await trySyntheticPaste();
    let fallbackUsed = false;

    if (!accepted && !unifiedMode) {
      // Simple separate-field editors (and older Medium layouts) may not
      // implement paste handling. Native insertHTML still runs through the
      // browser editing pipeline. Never use this on the unified live Medium
      // editor: DOM-only edits there are discarded by its internal model.
      fallbackUsed = true;
      html = `${titleFieldFound ? '' : title ? `<h3 class="graf graf--h3 graf--title">${escapeHtml(title)}</h3>` : ''}${
        subtitleFieldFound ? '' : subtitle ? `<h4 class="graf graf--h4 graf--subtitle">${escapeHtml(subtitle)}</h4>` : ''
      }${titleFieldFound ? '' : title ? '\n' : ''}${subtitleFieldFound ? '' : subtitle ? '\n' : ''}${fallbackHtmlPayload}`;
      const current = currentBody(body);
      if (current) {
        body = current;
        selectContents(body);
        await sleep(60);
        beginActivityWatch();
        let inserted = false;
        try {
          inserted = document.execCommand('insertHTML', false, html);
        } catch {
          inserted = false;
        }
        accepted = await waitFor(() => {
          if (!inserted) return false;
          const latest = currentBody(body);
          if (!latest) return false;
          const text = norm(latest.textContent);
          if (marker) return text.includes(marker) && (text !== bodyBeforeText || latest !== initialBody || markerWasPresent);
          return text !== bodyBeforeText || mediaCounts(latest).images !== bodyBeforeMedia.images;
        }, 1500);
        endActivityWatch();
      }
    }

    let trustedError = '';
    if (!accepted) {
      // Live Medium ignores untrusted synthetic paste. Put the HTML on the OS
      // clipboard and let Chrome send a trusted paste shortcut via the debugger
      // bridge, which Medium handles exactly like a user's Cmd/Ctrl+V.
      notifyProgress('paste', 'Sending a real clipboard paste to Medium…');
      const copied = await writeHtmlClipboard(html, plainText);
      if (!copied) {
        trustedError = 'Could not place the article HTML on the clipboard.';
      } else {
        const current = currentBody(body);
        if (current) {
          body = current;
          selectContents(body);
          await sleep(120);
          beginActivityWatch();
          const response = await requestTrustedPaste();
          if (response && response.ok) {
            accepted = await waitFor(checkPasted, 2800);
          } else {
            trustedError = (response && response.error) || 'Chrome could not send the paste shortcut.';
          }
          endActivityWatch();
          if (accepted) pasteMethod = 'clipboard';
        }
      }
    }

    const afterPasteBody = currentBody(body);
    const bodyChanged = afterPasteBody ? norm(afterPasteBody.textContent) !== bodyBeforeText : false;
    if (!accepted) {
      const hint = trustedError ? ` ${trustedError}` : ' Try closing DevTools on the Medium tab and retrying.';
      return {
        ok: false,
        error: bodyChanged
          ? `Medium changed the story body, but Stet could not confirm the whole draft landed. Check the Medium tab before trying again.${trustedError ? ` ${trustedError}` : ''}`
          : `Medium did not accept the pasted article body, so nothing was inserted.${hint}`,
        mayHaveChanged: bodyChanged,
        warnings,
        verification: {
          text: false,
          markerFound: false,
          images: mediaCounts(afterPasteBody),
          codeBlocks: mediaCounts(afterPasteBody).pre,
          editorMode: unifiedMode ? 'unified' : 'separate',
          fallbackUsed,
        },
      };
    }
    if (!pasteMethod) pasteMethod = fallbackUsed ? 'insertHTML' : 'synthetic-paste';

    body = afterPasteBody || body;

    // -----------------------------------------------------------------------
    // 2. Confirm title and subtitle. In the unified editor they arrive in the
    // same trusted paste; in the legacy layout fill their own fields.
    // -----------------------------------------------------------------------
    notifyProgress('title', 'Confirming the title and subtitle…');
    let titleSet = false;
    let subtitleSet = false;

    if (unifiedMode) {
      const finalEditor = currentBody(body) || body;
      titleFieldFound = Boolean(finalEditor.querySelector('.graf--title')) || titleFieldFound;
      subtitleFieldFound = Boolean(finalEditor.querySelector('.graf--subtitle')) || subtitleFieldFound;
      if (title) {
        const titleBlock = finalEditor.querySelector('.graf--title');
        if (titleBlock && norm(titleBlock.textContent) === norm(title)) {
          titleSet = true;
        } else {
          const first = finalEditor.firstElementChild;
          if (first && /^H[1-4]$/i.test(first.tagName) && norm(first.textContent) === norm(title)) titleSet = true;
        }
        if (!titleSet) {
          warnings.push('The title could not be confirmed as the story title. Check the top of the draft in Medium.');
        }
      }
      if (subtitle) {
        const subtitleBlock =
          finalEditor.querySelector('.graf--subtitle') ||
          Array.from(finalEditor.querySelectorAll('h4')).find((el) => norm(el.textContent) === norm(subtitle));
        subtitleSet = Boolean(subtitleBlock && norm(subtitleBlock.textContent) === norm(subtitle));
        if (!subtitleSet) {
          warnings.push('The subtitle was pasted, but Medium did not mark it as the subtitle. Check the line under the title.');
        } else {
          subtitleFieldFound = true;
        }
      }
    } else {
      if (title) {
        titleEl = findTitle();
        if (titleEl) {
          titleSet = setEditableText(titleEl, title);
          if (!titleSet) warnings.push('The title could not be confirmed in Medium. Check it before publishing.');
        } else {
          warnings.push('Medium’s title field was not found, so the title was pasted as the first heading. Move it into the title if needed.');
        }
      }
      if (subtitle) {
        subtitleEl = findSubtitle(findTitle());
        if (subtitleEl) {
          subtitleSet = setEditableText(subtitleEl, subtitle);
          if (!subtitleSet) warnings.push('The subtitle could not be confirmed in Medium. Check it before publishing.');
        } else {
          warnings.push('Medium’s subtitle field was not found, so the subtitle was pasted as the first line of the body.');
        }
      }
    }

    // -----------------------------------------------------------------------
    // 3. Add images and display formulas through Medium's own upload path.
    // -----------------------------------------------------------------------
    const mediaDetails = [];
    const failedMedia = [];
    if (!fallbackUsed && mediaItems.length > 0) {
      for (let index = 0; index < mediaItems.length; index += 1) {
        const item = mediaItems[index];
        const kindLabel = item.kind === 'formula' ? 'display formula' : 'image';
        notifyProgress('media', `Adding ${kindLabel} ${index + 1} of ${mediaItems.length} to Medium…`);
        body = currentBody(body) || body;
        const outcome = await insertSingleMedia(item, body, uploadTimeoutMs, { preferTrusted: unifiedMode });
        const detail = {
          token: item.token,
          kind: item.kind,
          label: mediaName(item),
          uploaded: Boolean(outcome.ok),
          method: outcome.method || null,
        };
        if (outcome.ok) {
          mediaDetails.push({
            ...detail,
            altSet: outcome.metadata.altSet,
            captionSet: outcome.metadata.captionSet,
          });
          if (outcome.metadata.captionSet === false) {
            warnings.push(
              `The caption for ${mediaName(item)} could not be added automatically. Add “${shortText(norm(item.caption), 80)}” under that image in Medium.`,
            );
          }
        } else {
          mediaDetails.push({ ...detail, reason: outcome.reason || 'failed' });
          failedMedia.push({
            ...mediaMetadata(item),
            reason: outcome.reason || 'failed',
            dataUri: item.dataUri,
          });
          warnings.push(
            `Could not add ${mediaName(item)} automatically. Use Copy image in this result and paste it where it belongs in Medium.`,
          );
        }
      }
      body = currentBody(body) || body;
      await sleep(160);
    } else {
      await sleep(180);
    }

    // -----------------------------------------------------------------------
    // 4. Verify text, images, formulas and code blocks.
    // -----------------------------------------------------------------------
    const finalBody = currentBody(body);
    const finalText = norm(elementText(finalBody));
    const textVerified = marker ? finalText.includes(marker) : finalBody !== null;
    const actualImages = finalBody ? finalBody.querySelectorAll('img').length : 0;
    const actualCode = finalBody ? finalBody.querySelectorAll('pre').length : 0;
    const expectedImages = Number(expected.images) || 0;
    const expectedCode = Number(expected.codeBlocks) || 0;

    if (!textVerified) {
      warnings.push('Stet could not confirm the pasted text in the Medium body. Scroll through the draft before publishing.');
    }
    if (expectedImages > 0 && actualImages < expectedImages) {
      warnings.push(`Expected ${expectedImages} image${expectedImages === 1 ? '' : 's'} (including display formulas), but found ${actualImages} in the Medium body. Check that every image and formula arrived.`);
    } else if (expectedImages > 0 && actualImages > expectedImages) {
      warnings.push(`Found ${actualImages} images in the Medium body where ${expectedImages} were expected. Check for duplicates.`);
    }
    if (expectedCode > 0 && actualCode < expectedCode) {
      warnings.push(`Expected ${expectedCode} code block${expectedCode === 1 ? '' : 's'}, but found ${actualCode} in the Medium body. Check the code formatting.`);
    }
    if (fallbackUsed) {
      warnings.push('Insertion used the browser’s built-in insert command rather than Medium’s paste handling. Give the draft a quick read.');
    }

    return {
      ok: true,
      mediumDraftUrl: location.href,
      bodyInserted: true,
      replacedBody: bodyWasFilled,
      fallbackUsed,
      titleSet,
      subtitleSet,
      titleFieldFound,
      subtitleFieldFound,
      mediaDetails,
      failedMedia,
      warnings,
      verification: {
        markerFound: marker ? textVerified : null,
        text: textVerified,
        bodyChars: finalText.length,
        images: { expected: expectedImages, found: actualImages },
        codeBlocks: { expected: expectedCode, found: actualCode },
        blocksInDraft: Number(stats.blocks) || 0,
        fallbackUsed,
        pasteMethod,
        editorMode: unifiedMode ? 'unified' : 'separate',
      },
    };
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message.type !== 'string') return false;
    if (message.type === 'stet:status') {
      sendResponse(getStatus());
      return false;
    }
    if (message.type === 'stet:insert') {
      insertIntoMedium(message.payload || {})
        .then((result) => sendResponse(result))
        .catch((error) => {
          sendResponse({
            ok: false,
            error: error instanceof Error ? error.message : 'Stet could not insert the draft into Medium.',
            mayHaveChanged: true,
          });
        });
      return true;
    }
    return false;
  });
})();

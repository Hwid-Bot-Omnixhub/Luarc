// src/ui.js — DOM helpers, toasts, panel toggles, theme, modal

const UI = (() => {
  // ---- DOM helpers ----
  function $(sel, root = document) {
    return root.querySelector(sel);
  }

  function $$(sel, root = document) {
    return Array.from(root.querySelectorAll(sel));
  }

  function el(tag, attrs = {}, children = []) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'class') node.className = v;
      else if (k === 'dataset') Object.assign(node.dataset, v);
      else if (k.startsWith('on') && typeof v === 'function') {
        node.addEventListener(k.slice(2).toLowerCase(), v);
      } else if (k === 'text') node.textContent = v;
      else if (k === 'html') node.innerHTML = v;
      else node.setAttribute(k, v);
    }
    for (const c of [].concat(children)) {
      if (c == null) continue;
      node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    }
    return node;
  }

  function show(node) {
    if (node) node.style.display = '';
  }

  function hide(node) {
    if (node) node.style.display = 'none';
  }

  function toggle(node, force) {
    if (!node) return;
    if (typeof force === 'boolean') {
      node.style.display = force ? '' : 'none';
    } else {
      node.style.display = node.style.display === 'none' ? '' : 'none';
    }
  }

  function addClass(node, cls) {
    if (node) node.classList.add(cls);
  }

  function removeClass(node, cls) {
    if (node) node.classList.remove(cls);
  }

  function toggleClass(node, cls, force) {
    if (node) node.classList.toggle(cls, force);
  }

  function text(node, value) {
    if (node) node.textContent = value == null ? '' : String(value);
  }

  function attrs(node, map) {
    if (!node) return;
    for (const [k, v] of Object.entries(map)) {
      if (v === false || v == null) node.removeAttribute(k);
      else node.setAttribute(k, v === true ? '' : String(v));
    }
  }

  // ---- toast ----
  let toastTimer = null;
  let toastEl = null;

  function ensureToast() {
    if (toastEl) return toastEl;
    toastEl = el('div', {
      class: 'toast',
      style: 'position:fixed;bottom:18px;left:50%;transform:translateX(-50%);' +
             'padding:8px 16px;background:var(--panel-2);border:1px solid var(--border-hi);' +
             'color:var(--text);font-size:11.5px;letter-spacing:0.4px;z-index:9999;' +
             'opacity:0;transition:opacity 0.18s;pointer-events:none;',
    });
    document.body.appendChild(toastEl);
    return toastEl;
  }

  function toast(message, duration = 1800) {
    const t = ensureToast();
    t.textContent = message;
    t.style.opacity = '1';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      t.style.opacity = '0';
    }, duration);
  }

  // ---- modal ----
  function modal({ title, body, confirmText = 'OK', onConfirm, onCancel }) {
    const backdrop = el('div', {
      style: 'position:fixed;inset:0;background:rgba(0,0,0,0.72);z-index:9998;' +
             'display:flex;align-items:center;justify-content:center;',
    });

    const box = el('div', {
      style: 'background:var(--panel);border:1px solid var(--border-hi);' +
             'padding:20px;min-width:320px;max-width:90vw;font-size:12px;',
    });

    box.appendChild(el('div', {
      style: 'font-size:11px;letter-spacing:1px;color:var(--text-dim);' +
             'text-transform:uppercase;margin-bottom:10px;',
      text: title || '',
    }));

    if (typeof body === 'string') {
      box.appendChild(el('div', {
        style: 'color:var(--text);line-height:1.6;white-space:pre-wrap;margin-bottom:16px;',
        text: body,
      }));
    } else if (body) {
      box.appendChild(body);
    }

    const row = el('div', {
      style: 'display:flex;gap:8px;justify-content:flex-end;margin-top:16px;',
    });

    const cancelBtn = el('button', {
      class: 'ghost',
      style: 'padding:6px 14px;',
      text: 'cancel',
      onclick: () => {
        document.body.removeChild(backdrop);
        if (onCancel) onCancel();
      },
    });

    const okBtn = el('button', {
      class: 'primary',
      style: 'width:auto;padding:6px 14px;letter-spacing:1px;',
      text: confirmText,
      onclick: () => {
        document.body.removeChild(backdrop);
        if (onConfirm) onConfirm();
      },
    });

    row.appendChild(cancelBtn);
    row.appendChild(okBtn);
    box.appendChild(row);
    backdrop.appendChild(box);

    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) {
        document.body.removeChild(backdrop);
        if (onCancel) onCancel();
      }
    });

    document.body.appendChild(backdrop);
    return backdrop;
  }

  // ---- theme ----
  const THEME_KEY = 'bishop-theme';

  function getTheme() {
    try {
      return localStorage.getItem(THEME_KEY) || 'dark';
    } catch {
      return 'dark';
    }
  }

  function setTheme(name) {
    document.documentElement.dataset.theme = name;
    try {
      localStorage.setItem(THEME_KEY, name);
    } catch {}
  }

  function toggleTheme() {
    const current = getTheme();
    const next = current === 'dark' ? 'light' : 'dark';
    setTheme(next);
    return next;
  }

  function applyStoredTheme() {
    setTheme(getTheme());
  }

  // ---- panel toggles ----
  function bindPanelToggle(button, panel) {
    if (!button || !panel) return;
    button.addEventListener('click', () => {
      const collapsed = panel.classList.toggle('collapsed');
      button.setAttribute('aria-expanded', String(!collapsed));
    });
  }

  // ---- focus trap (simple) ----
  function trapFocus(container) {
    const selectors = 'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';
    const nodes = $$(selectors, container).filter((n) => !n.disabled);
    if (!nodes.length) return () => {};
    const first = nodes[0];
    const last = nodes[nodes.length - 1];

    function handler(e) {
      if (e.key !== 'Tab') return;
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }

    container.addEventListener('keydown', handler);
    first.focus();
    return () => container.removeEventListener('keydown', handler);
  }

  // ---- clipboard ----
  async function copyText(value) {
    try {
      await navigator.clipboard.writeText(value);
      return true;
    } catch {
      const ta = document.createElement('textarea');
      ta.value = value;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    }
  }

  // ---- download ----
  function downloadText(filename, content, mime = 'text/plain') {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = el('a', { href: url, download: filename });
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  // ---- confirm ----
  function confirmDialog(title, message, onConfirm) {
    return modal({
      title,
      body: message,
      confirmText: 'confirm',
      onConfirm,
    });
  }

  // ---- formatters ----
  function formatBytes(n) {
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' K';
    return (n / 1024 / 1024).toFixed(2) + ' M';
  }

  function formatDuration(ms) {
    if (ms < 1000) return ms + ' ms';
    return (ms / 1000).toFixed(2) + ' s';
  }

  // ---- keyboard shortcuts ----
  function bindShortcut(combo, handler) {
    const parts = combo.toLowerCase().split('+');
    const key = parts.pop();
    const ctrl = parts.includes('ctrl') || parts.includes('cmd');
    const shift = parts.includes('shift');
    const alt = parts.includes('alt');

    document.addEventListener('keydown', (e) => {
      const pressedKey = e.key.toLowerCase();
      if (pressedKey !== key) return;
      if (ctrl && !(e.ctrlKey || e.metaKey)) return;
      if (shift && !e.shiftKey) return;
      if (alt && !e.altKey) return;
      if (!ctrl && !shift && !alt && (e.ctrlKey || e.metaKey || e.altKey)) return;
      e.preventDefault();
      handler(e);
    });
  }

  // ---- public api ----
  return {
    $, $$, el,
    show, hide, toggle,
    addClass, removeClass, toggleClass,
    text, attrs,
    toast, modal, confirmDialog,
    getTheme, setTheme, toggleTheme, applyStoredTheme,
    bindPanelToggle, trapFocus,
    copyText, downloadText,
    formatBytes, formatDuration,
    bindShortcut,
  };
})();

export default UI;
export { UI };

// src/ui.js — Bishop Luau Obfuscator DOM toolkit
// General-purpose helpers: selectors, elements, toasts, modals, theme,
// panels, focus trap, clipboard, download, formatters, shortcuts.

const UI = (() => {

  // ============================================================
  // DOM HELPERS
  // ============================================================

  function $(selector, root = document) {
    return root.querySelector(selector);
  }

  function $$(selector, root = document) {
    return Array.from(root.querySelectorAll(selector));
  }

  function el(tag, attrs = {}, children = []) {
    const node = document.createElement(tag);

    for (const [key, value] of Object.entries(attrs)) {
      if (value == null || value === false) continue;

      if (key === 'class' || key === 'className') {
        node.className = value;
      } else if (key === 'dataset') {
        Object.assign(node.dataset, value);
      } else if (key === 'style' && typeof value === 'object') {
        Object.assign(node.style, value);
      } else if (key === 'text' || key === 'textContent') {
        node.textContent = value;
      } else if (key === 'html' || key === 'innerHTML') {
        node.innerHTML = value;
      } else if (key.startsWith('on') && typeof value === 'function') {
        node.addEventListener(key.slice(2).toLowerCase(), value);
      } else {
        node.setAttribute(key, value === true ? '' : String(value));
      }
    }

    for (const child of [].concat(children)) {
      if (child == null) continue;
      node.appendChild(
        typeof child === 'string' ? document.createTextNode(child) : child
      );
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
    for (const [key, value] of Object.entries(map)) {
      if (value === false || value == null) node.removeAttribute(key);
      else node.setAttribute(key, value === true ? '' : String(value));
    }
  }

  function clear(node) {
    if (node) node.textContent = '';
  }

  function append(node, ...children) {
    if (!node) return;
    for (const c of children) {
      if (c == null) continue;
      node.appendChild(
        typeof c === 'string' ? document.createTextNode(c) : c
      );
    }
  }

  // ============================================================
  // TOAST
  // ============================================================

  let toastEl = null;
  let toastTimer = null;

  function ensureToast() {
    if (toastEl) return toastEl;

    toastEl = el('div', {
      class: 'toast',
      style: {
        position: 'fixed',
        bottom: '18px',
        left: '50%',
        transform: 'translateX(-50%)',
        padding: '8px 16px',
        background: 'var(--panel-2)',
        border: '1px solid var(--border-hi)',
        color: 'var(--text)',
        fontFamily: 'var(--mono)',
        fontSize: '11.5px',
        letterSpacing: '0.4px',
        zIndex: '9999',
        opacity: '0',
        transition: 'opacity 0.18s',
        pointerEvents: 'none',
      },
    });

    document.body.appendChild(toastEl);
    return toastEl;
  }

  function toast(message, duration = 1800) {
    const node = ensureToast();
    node.textContent = message;
    node.style.opacity = '1';

    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      node.style.opacity = '0';
    }, duration);
  }

  // ============================================================
  // MODAL
  // ============================================================

  function modal({ title, body, confirmText = 'OK', cancelText = 'cancel', onConfirm, onCancel, hideCancel = false }) {
    const backdrop = el('div', {
      style: {
        position: 'fixed',
        inset: '0',
        background: 'rgba(0,0,0,0.72)',
        zIndex: '9998',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
      },
    });

    const box = el('div', {
      style: {
        background: 'var(--panel)',
        border: '1px solid var(--border-hi)',
        padding: '20px',
        minWidth: '320px',
        maxWidth: '90vw',
        fontSize: '12px',
        fontFamily: 'var(--mono)',
      },
    });

    if (title) {
      box.appendChild(el('div', {
        style: {
          fontSize: '11px',
          letterSpacing: '1px',
          color: 'var(--text-dim)',
          textTransform: 'uppercase',
          marginBottom: '10px',
        },
        text: title,
      }));
    }

    if (typeof body === 'string') {
      box.appendChild(el('div', {
        style: {
          color: 'var(--text)',
          lineHeight: '1.6',
          whiteSpace: 'pre-wrap',
          marginBottom: '16px',
        },
        text: body,
      }));
    } else if (body) {
      box.appendChild(body);
    }

    const row = el('div', {
      style: {
        display: 'flex',
        gap: '8px',
        justifyContent: 'flex-end',
        marginTop: '16px',
      },
    });

    if (!hideCancel) {
      row.appendChild(el('button', {
        class: 'ghost',
        style: { padding: '6px 14px' },
        text: cancelText,
        onclick: () => {
          document.body.removeChild(backdrop);
          if (onCancel) onCancel();
        },
      }));
    }

    row.appendChild(el('button', {
      class: 'primary',
      style: { width: 'auto', padding: '6px 14px', letterSpacing: '1px' },
      text: confirmText,
      onclick: () => {
        document.body.removeChild(backdrop);
        if (onConfirm) onConfirm();
      },
    }));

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

  function confirmDialog(title, message, onConfirm) {
    return modal({ title, body: message, confirmText: 'confirm', onConfirm });
  }

  // ============================================================
  // THEME
  // ============================================================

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
    const next = getTheme() === 'dark' ? 'light' : 'dark';
    setTheme(next);
    return next;
  }

  function applyStoredTheme() {
    setTheme(getTheme());
  }

  // ============================================================
  // PANEL TOGGLES
  // ============================================================

  function bindPanelToggle(button, panel) {
    if (!button || !panel) return;
    button.addEventListener('click', () => {
      const collapsed = panel.classList.toggle('collapsed');
      button.setAttribute('aria-expanded', String(!collapsed));
    });
  }

  // ============================================================
  // FOCUS TRAP
  // ============================================================

  function trapFocus(container) {
    const selector =
      'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';
    const nodes = $$(selector, container).filter((n) => !n.disabled);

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

  // ============================================================
  // CLIPBOARD
  // ============================================================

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
      let ok = false;
      try {
        ok = document.execCommand('copy');
      } catch {}
      document.body.removeChild(ta);
      return ok;
    }
  }

  // ============================================================
  // DOWNLOAD
  // ============================================================

  function downloadText(filename, content, mime = 'text/plain') {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = el('a', { href: url, download: filename });
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  // ============================================================
  // FORMATTERS
  // ============================================================

  function formatBytes(n) {
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' K';
    return (n / 1024 / 1024).toFixed(2) + ' M';
  }

  function formatDuration(ms) {
    if (ms < 1000) return ms + ' ms';
    return (ms / 1000).toFixed(2) + ' s';
  }

  // ============================================================
  // SHORTCUTS
  // ============================================================

  function bindShortcut(combo, handler) {
    const parts = combo.toLowerCase().split('+');
    const key = parts.pop();
    const ctrl = parts.includes('ctrl') || parts.includes('cmd');
    const shift = parts.includes('shift');
    const alt = parts.includes('alt');

    document.addEventListener('keydown', (e) => {
      const pressed = e.key.toLowerCase();
      if (pressed !== key) return;
      if (ctrl && !(e.ctrlKey || e.metaKey)) return;
      if (shift && !e.shiftKey) return;
      if (alt && !e.altKey) return;
      if (!ctrl && !shift && !alt && (e.ctrlKey || e.metaKey || e.altKey)) return;
      e.preventDefault();
      handler(e);
    });
  }

  // ============================================================
  // PUBLIC API
  // ============================================================

  return {
    $, $$, el,
    show, hide, toggle,
    addClass, removeClass, toggleClass,
    text, attrs, clear, append,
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

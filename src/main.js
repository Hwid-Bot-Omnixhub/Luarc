// src/main.js — Bishop Luau Obfuscator entry point
// Native ES module. No bundler. Works on GitHub Pages and file://.

import { initEditor } from './editor.js';
import { lex } from './lexer.js';
import { parse } from './parser.js';
import { runPipeline } from './obfuscator.js';
import { PRESETS, resolveFlags } from './presets.js';
import { mulberry32, seedFromString } from './util.js';

// ---- DOM refs ----
const inputEl      = document.getElementById('input');
const outputEl     = document.getElementById('output');
const btnObfuscate = document.getElementById('btn-obfuscate');
const btnCopy      = document.getElementById('btn-copy');
const btnDownload  = document.getElementById('btn-download');
const btnClear     = document.getElementById('btn-clear');
const presetsEl    = document.getElementById('presets');
const seedEl       = document.getElementById('seed');
const determEl     = document.getElementById('deterministic');

const statIn    = document.getElementById('stat-in');
const statOut   = document.getElementById('stat-out');
const statRatio = document.getElementById('stat-ratio');
const statFlags = document.getElementById('stat-flags');

// ---- state ----
let activePreset = 'maximum';
let flagCheckboxes = [];

// ---- init ----
initEditor(inputEl, document.getElementById('gutter-in'));
initEditor(outputEl, document.getElementById('gutter-out'));

flagCheckboxes = Array.from(
  document.querySelectorAll('input[type="checkbox"][data-flag]')
);

// ---- preset buttons ----
presetsEl.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-preset]');
  if (!btn) return;
  activePreset = btn.dataset.preset;

  presetsEl.querySelectorAll('button').forEach((b) =>
    b.classList.toggle('active', b === btn)
  );

  // apply preset flags to checkboxes
  const flags = PRESETS[activePreset];
  for (const cb of flagCheckboxes) {
    if (cb.dataset.flag in flags) {
      cb.checked = !!flags[cb.dataset.flag];
    }
  }
});

// ---- clear ----
btnClear.addEventListener('click', () => {
  inputEl.value = '';
  outputEl.value = '';
  updateStats('', '');
  syncGutter(inputEl, document.getElementById('gutter-in'));
  syncGutter(outputEl, document.getElementById('gutter-out'));
});

// ---- obfuscate ----
btnObfuscate.addEventListener('click', () => {
  const source = inputEl.value;

  if (!source.trim()) {
    outputEl.value = '-- no source provided';
    updateStats('', '');
    syncGutter(outputEl, document.getElementById('gutter-out'));
    return;
  }

  btnObfuscate.disabled = true;
  btnObfuscate.textContent = 'OBFUSCATING...';

  // Let the button state paint before the synchronous pipeline
  requestAnimationFrame(() => {
    try {
      const flags = collectFlags();
      const seed = getSeed();

      const result = runPipeline(source, {
        flags,
        seed,
        preset: activePreset,
        deterministic: determEl.checked,
      });

      outputEl.value = result.code;
      updateStats(source, result.code, result.activeFlags);
    } catch (err) {
      outputEl.value =
        '-- OBFUSCATION FAILED --\n' +
        '-- ' + (err && err.message ? err.message : String(err)) + '\n' +
        '-- stack:\n' +
        (err && err.stack ? err.stack : '');
      updateStats(source, '');
    } finally {
      btnObfuscate.disabled = false;
      btnObfuscate.textContent = 'OBFUSCATE';
      syncGutter(outputEl, document.getElementById('gutter-out'));
    }
  });
});

// ---- copy ----
btnCopy.addEventListener('click', async () => {
  if (!outputEl.value) return;
  try {
    await navigator.clipboard.writeText(outputEl.value);
    flashButton(btnCopy, 'copied');
  } catch {
    outputEl.select();
    document.execCommand('copy');
    flashButton(btnCopy, 'copied');
  }
});

// ---- download ----
btnDownload.addEventListener('click', () => {
  if (!outputEl.value) return;
  const blob = new Blob([outputEl.value], { type: 'text/plain' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'obfuscated.luau';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  flashButton(btnDownload, 'saved');
});

// ---- helpers ----

function collectFlags() {
  const flags = {};
  for (const cb of flagCheckboxes) {
    flags[cb.dataset.flag] = cb.checked;
  }
  return flags;
}

function getSeed() {
  const raw = seedEl.value.trim();
  if (determEl.checked) {
    return raw ? seedFromString(raw) : 0x1337;
  }
  if (raw) return seedFromString(raw);
  // non-deterministic: random seed per run
  return (Math.random() * 0xffffffff) >>> 0;
}

function updateStats(src, out, activeFlags) {
  const inLen  = src ? new Blob([src]).size : 0;
  const outLen = out ? new Blob([out]).size : 0;

  statIn.textContent  = formatBytes(inLen);
  statOut.textContent = formatBytes(outLen);

  if (inLen > 0 && outLen > 0) {
    const ratio = (outLen / inLen).toFixed(2);
    statRatio.textContent = ratio + 'x';
    statRatio.style.color = ratio > 1 ? 'var(--amber)' : 'var(--green)';
  } else {
    statRatio.textContent = '—';
    statRatio.style.color = '';
  }

  const flagCount = activeFlags
    ? Object.values(activeFlags).filter(Boolean).length
    : 0;
  statFlags.textContent = String(flagCount);
}

function formatBytes(n) {
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' K';
  return (n / 1024 / 1024).toFixed(2) + ' M';
}

function flashButton(btn, text) {
  const prev = btn.textContent;
  btn.textContent = text;
  btn.disabled = true;
  setTimeout(() => {
    btn.textContent = prev;
    btn.disabled = false;
  }, 900);
}

// gutter sync — imported helper re-exported here so editor.js stays small
function syncGutter(textarea, gutter) {
  const lines = textarea.value.split('\n').length;
  const nums = [];
  for (let i = 1; i <= lines; i++) nums.push(String(i));
  gutter.textContent = nums.join('\n');
  gutter.scrollTop = textarea.scrollTop;
}

// expose for editor.js
window.__syncGutter = syncGutter;

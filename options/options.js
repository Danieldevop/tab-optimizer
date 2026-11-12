// options/options.js
// Página de opciones: carga y guarda las preferencias de la extensión.

import { DEFAULT_SETTINGS } from '../shared/optimizer.js';

const els = {};

function send(type, payload = {}) {
  return chrome.runtime.sendMessage({ type, ...payload });
}

function setStatus(text, ok = true) {
  els.status.textContent = text;
  els.status.classList.toggle('ok', ok);
}

async function load() {
  const res = await send('GET_SETTINGS');
  const s = res?.ok ? res.settings : DEFAULT_SETTINGS;

  els.autoOptimize.checked = !!s.autoOptimize;
  els.memoryThresholdMB.value = s.memoryThresholdMB ?? DEFAULT_SETTINGS.memoryThresholdMB;
  els.optimizationMode.value = s.optimizationMode || 'balanced';
  els.notificationsEnabled.checked = !!s.notificationsEnabled;
  els.suspendMedia.checked = !!s.suspendMedia;
  els.excludedDomains.value = (s.excludedDomains || []).join('\n');
}

async function save() {
  const settings = {
    autoOptimize: els.autoOptimize.checked,
    memoryThresholdMB: Number(els.memoryThresholdMB.value) || DEFAULT_SETTINGS.memoryThresholdMB,
    optimizationMode: els.optimizationMode.value,
    notificationsEnabled: els.notificationsEnabled.checked,
    suspendMedia: els.suspendMedia.checked,
    excludedDomains: els.excludedDomains.value
      .split('\n')
      .map((d) => d.trim())
      .filter(Boolean),
  };

  const res = await send('SAVE_SETTINGS', { settings });
  if (res?.ok) setStatus('Guardado correctamente.', true);
  else setStatus(`Error: ${res?.error || 'desconocido'}`, false);
}

document.addEventListener('DOMContentLoaded', () => {
  Object.assign(els, {
    autoOptimize: document.getElementById('autoOptimize'),
    memoryThresholdMB: document.getElementById('memoryThresholdMB'),
    optimizationMode: document.getElementById('optimizationMode'),
    notificationsEnabled: document.getElementById('notificationsEnabled'),
    suspendMedia: document.getElementById('suspendMedia'),
    excludedDomains: document.getElementById('excludedDomains'),
    save: document.getElementById('save'),
    status: document.getElementById('status'),
    openDashboard: document.getElementById('open-dashboard'),
  });

  els.save.addEventListener('click', save);
  els.openDashboard.addEventListener('click', () => send('OPEN_DASHBOARD'));

  load();
});

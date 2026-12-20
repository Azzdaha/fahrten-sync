import {
  getSettings,
  saveSettings,
  listRides,
  matchScannedRides,
  applyScannedRides,
  upsertRide,
  deleteRide,
  exportBackupJson,
  importBackupJson,
} from './lib/store.js';
import { extractRidesDirect, getDemoExtraction } from './lib/gemini.js';
import { downloadIcs } from './lib/ics.js';

const state = {
  reviewItems: [],
  filter: 'upcoming',
  search: '',
};

const $ = (id) => document.getElementById(id);

function showToast(msg, duration = 3000) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => el.classList.add('hidden'), duration);
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatDateDe(isoDate) {
  if (!isoDate || !/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return isoDate || 'Ohne Datum';
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return new Intl.DateTimeFormat('de-DE', {
    weekday: 'short',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(dt);
}

function todayIsoLocal() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

async function compressImageToDataUrl(file, maxSide = 1600, quality = 0.86) {
  const dataUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });

  const img = await new Promise((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = reject;
    el.src = dataUrl;
  });

  let { width, height } = img;
  if (width <= maxSide && height <= maxSide && file.size < 2.2 * 1024 * 1024) {
    return dataUrl;
  }

  if (width > height && width > maxSide) {
    height = Math.round((height * maxSide) / width);
    width = maxSide;
  } else if (height >= width && height > maxSide) {
    width = Math.round((width * maxSide) / height);
    height = maxSide;
  }

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(img, 0, 0, width, height);
  return canvas.toDataURL('image/jpeg', quality);
}

function getIcsOptions() {
  const s = getSettings();
  return {
    calendarName: s.calendarName,
    timezone: s.timezone,
    reminderMin: s.defaultReminderMin,
    defaultDurationMin: s.defaultDurationMin,
  };
}

// --- Tabs ---
function switchTab(tabName) {
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tabName);
  });
  document.querySelectorAll('.tab-panel').forEach((panel) => {
    panel.classList.toggle('active', panel.id === `tab-${tabName}`);
  });
  if (tabName === 'rides') renderRides();
  if (tabName === 'settings') loadSettingsUI();
}

// --- Settings ---
function refreshKeyStatus() {
  const s = getSettings();
  const hasKey = Boolean(s.geminiApiKey);
  const pill = $('ai-pill');
  if (hasKey) {
    pill.textContent = 'Lokal · KI bereit';
    pill.className = 'pill pill-ok';
    $('no-key-banner').classList.add('hidden');
  } else {
    pill.textContent = 'Key fehlt';
    pill.className = 'pill pill-warn';
    $('no-key-banner').classList.remove('hidden');
  }
}

function loadSettingsUI() {
  const s = getSettings();
  $('set-api-key').value = s.geminiApiKey;
  $('set-model').value = s.geminiModel;
  $('set-fallbacks').value = s.geminiFallbackModels;
  $('set-cal-name').value = s.calendarName;
  $('set-duration').value = s.defaultDurationMin;
  $('set-reminder').value = s.defaultReminderMin;
  refreshKeyStatus();
}

// --- Scan & Diff Review ---
async function runExtraction({ file = null, demo = false }) {
  const settings = getSettings();
  $('scan-loading').classList.remove('hidden');
  $('review-section').classList.add('hidden');

  try {
    let imageDataUrl = null;
    if (file) {
      imageDataUrl = await compressImageToDataUrl(file);
      $('preview-image').src = imageDataUrl;
      $('preview-image').classList.remove('hidden');
    } else {
      $('preview-image').classList.add('hidden');
    }

    const res = demo
      ? getDemoExtraction(settings.defaultDurationMin)
      : await extractRidesDirect({
          imageDataUrl,
          hint: $('scan-hint').value.trim(),
          settings,
        });

    state.reviewItems = matchScannedRides(res.rides);

    const counts = {
      new: state.reviewItems.filter((r) => r.changeType === 'new').length,
      updated: state.reviewItems.filter((r) => r.changeType === 'updated').length,
      cancelled: state.reviewItems.filter((r) => r.changeType === 'cancelled').length,
      unchanged: state.reviewItems.filter((r) => r.changeType === 'unchanged').length,
    };
    const diffSummary = [
      counts.new ? `${counts.new} neu` : '',
      counts.updated ? `${counts.updated} geändert` : '',
      counts.cancelled ? `${counts.cancelled} storniert` : '',
      counts.unchanged ? `${counts.unchanged} unverändert` : '',
    ]
      .filter(Boolean)
      .join(' · ');

    $('page-summary').textContent = [res.pageSummary, diffSummary].filter(Boolean).join(' — ');
    renderReviewList();
    $('review-section').classList.remove('hidden');
    $('review-section').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (err) {
    showToast(err.message, 4500);
    if (err.code === 'NO_KEY') {
      switchTab('settings');
    }
  } finally {
    $('scan-loading').classList.add('hidden');
  }
}

function updateSaveCount() {
  const count = state.reviewItems.filter((r) => r.selected).length;
  const btn = $('save-selected-btn');
  btn.textContent = `In Kalender (${count})`;
  btn.disabled = count === 0;
}

function renderChangeBadge(item) {
  if (item.changeType === 'cancelled') {
    return '<span class="badge badge-cancelled">Jetzt storniert</span>';
  }
  if (item.changeType === 'updated') {
    return '<span class="badge badge-uncertain">Geändert</span>';
  }
  if (item.changeType === 'unchanged') {
    return '<span class="badge badge-dup">Unverändert</span>';
  }
  return '<span class="badge badge-active">Neu</span>';
}

function renderReviewList() {
  const list = $('review-list');
  if (state.reviewItems.length === 0) {
    list.innerHTML = `<div class="card empty-state">Keine Einträge erkannt. Mit „+ Eintrag“ kannst du manuell ergänzen.</div>`;
    updateSaveCount();
    return;
  }

  list.innerHTML = state.reviewItems
    .map((item, idx) => {
      const statusBadge =
        item.status === 'uncertain'
          ? '<span class="badge badge-uncertain">Prüfen</span>'
          : item.status === 'cancelled' && item.changeType !== 'cancelled'
          ? '<span class="badge badge-cancelled">Storniert</span>'
          : '';

      return `
        <div class="review-card ${item.selected ? 'is-selected' : ''} is-${item.status} change-${item.changeType}" data-idx="${idx}">
          <div class="review-card-top">
            <label class="checkbox-label">
              <input type="checkbox" data-field="selected" ${item.selected ? 'checked' : ''} />
              <span>Übernehmen</span>
            </label>
            <div style="display:flex; gap:6px; flex-wrap:wrap; justify-content:flex-end;">
              ${renderChangeBadge(item)}
              ${statusBadge}
            </div>
          </div>

          ${item.changeDetail ? `<div class="change-note">${escapeHtml(item.changeDetail)}</div>` : ''}

          <div class="form-grid">
            <div class="grid-2">
              <label class="field">
                <span class="label">Datum</span>
                <input class="input" type="date" data-field="date" value="${escapeHtml(item.date)}" />
              </label>
              <label class="field">
                <span class="label">Uhrzeit</span>
                <input class="input" type="time" data-field="time" value="${escapeHtml(item.time)}" />
              </label>
            </div>
            <label class="field">
              <span class="label">Eintrag</span>
              <input class="input" type="text" data-field="title" value="${escapeHtml(item.title || '')}" placeholder="z. B. Müller - ZRH" />
            </label>
            <div class="grid-2">
              <label class="field">
                <span class="label">Preis</span>
                <input class="input" type="text" data-field="price" value="${escapeHtml(item.price || '')}" placeholder="z. B. 110.-" />
              </label>
              <label class="field">
                <span class="label">Notiz</span>
                <input class="input" type="text" data-field="notes" value="${escapeHtml(item.notes || '')}" placeholder="z. B. R, PMo" />
              </label>
            </div>
          </div>
        </div>
      `;
    })
    .join('');

  list.querySelectorAll('[data-field]').forEach((input) => {
    input.addEventListener('change', (e) => {
      const card = e.target.closest('.review-card');
      const idx = Number(card.dataset.idx);
      const field = e.target.dataset.field;
      if (field === 'selected') {
        state.reviewItems[idx].selected = e.target.checked;
        card.classList.toggle('is-selected', e.target.checked);
        updateSaveCount();
      } else {
        state.reviewItems[idx][field] = e.target.value;
      }
    });
  });

  updateSaveCount();
}

function saveAndExportReviewItems() {
  const chosen = state.reviewItems.filter((r) => r.selected);
  if (chosen.length === 0) return;

  if (chosen.some((r) => !r.date)) {
    showToast('Bitte bei allen ausgewählten Einträgen ein Datum setzen.');
    return;
  }

  const saved = applyScannedRides(chosen);
  const cancelledCount = saved.filter((r) => r.status === 'cancelled').length;

  const firstDate = saved[0]?.date || todayIsoLocal();
  downloadIcs(saved, getIcsOptions(), `taxifahrten-${firstDate}.ics`);

  if (cancelledCount > 0) {
    showToast(
      `${saved.length} gespeichert & .ics geladen. Falls iOS den stornierten Termin nicht ersetzt, bitte kurz manuell löschen.`,
      5200
    );
  } else {
    showToast(`${saved.length} Fahrt(en) gespeichert & .ics geladen ✓`, 3500);
  }

  state.reviewItems = [];
  $('review-section').classList.add('hidden');
  renderRides();
  switchTab('rides');
}

// --- Saved Rides ---
function renderRides() {
  const container = $('rides-list');
  const today = todayIsoLocal();
  const q = state.search.trim().toLowerCase();
  const allRides = listRides();

  const filtered = allRides.filter((r) => {
    if (state.filter === 'upcoming' && (r.date < today || r.status === 'cancelled')) return false;
    if (state.filter === 'cancelled' && r.status !== 'cancelled') return false;
    if (q) {
      const hay = `${r.date} ${r.time} ${r.title || ''} ${r.price || ''} ${r.notes || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  if (filtered.length === 0) {
    container.innerHTML = `<div class="card empty-state">Keine Fahrten gefunden.</div>`;
    return;
  }

  const groups = new Map();
  for (const ride of filtered) {
    const key = ride.date || 'Ohne Datum';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(ride);
  }

  const html = [];
  for (const [date, rides] of groups.entries()) {
    html.push(`<div class="date-group-title">${escapeHtml(formatDateDe(date))}</div>`);
    for (const r of rides) {
      const route = r.title || 'Taxifahrt';
      const statusBadge =
        r.status === 'cancelled'
          ? '<span class="badge badge-cancelled">Storniert</span>'
          : r.status === 'uncertain'
          ? '<span class="badge badge-uncertain">Prüfen</span>'
          : '';
      html.push(`
        <div class="ride-card ${r.status === 'cancelled' ? 'is-cancelled' : ''}">
          <div class="ride-time">${escapeHtml(r.time || '—')}</div>
          <div class="ride-body">
            <div class="ride-route">${escapeHtml(route)} ${statusBadge}</div>
            <div class="ride-meta">
              ${r.price ? `<span>💰 ${escapeHtml(r.price)}</span>` : ''}
              ${r.notes ? `<span>📝 ${escapeHtml(r.notes)}</span>` : ''}
            </div>
          </div>
          <div class="ride-actions">
            <button class="icon-btn" data-edit="${escapeHtml(r.id)}" title="Bearbeiten">✏️</button>
            <button class="icon-btn" data-ics="${escapeHtml(r.id)}" title="Als .ics laden">📅</button>
          </div>
        </div>
      `);
    }
  }

  container.innerHTML = html.join('');
  container.querySelectorAll('[data-edit]').forEach((btn) => {
    btn.addEventListener('click', () => openRideModal(btn.dataset.edit));
  });
  container.querySelectorAll('[data-ics]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const ride = listRides().find((r) => r.id === btn.dataset.ics);
      if (ride) {
        downloadIcs([ride], getIcsOptions(), `fahrt-${ride.date || 'termin'}.ics`);
        showToast('.ics für diese Fahrt geladen ✓');
      }
    });
  });
}

// --- Modal ---
function openRideModal(rideId = null) {
  const modal = $('ride-modal');
  const existing = rideId ? listRides().find((r) => r.id === rideId) : null;
  $('modal-title').textContent = existing ? 'Fahrt bearbeiten' : 'Neue Fahrt';
  $('edit-id').value = existing ? existing.id : '';
  $('edit-date').value = existing ? existing.date : todayIsoLocal();
  $('edit-time').value = existing ? existing.time : '';
  $('edit-title').value = existing ? (existing.title || '') : '';
  $('edit-price').value = existing ? (existing.price || '') : '';
  $('edit-duration').value = existing ? existing.durationMin : getSettings().defaultDurationMin;
  $('edit-status').value = existing ? existing.status : 'active';
  $('edit-notes').value = existing ? (existing.notes || '') : '';
  $('modal-delete').classList.toggle('hidden', !existing);
  $('modal-ics-btn').classList.toggle('hidden', !existing);
  modal.classList.remove('hidden');
}

function closeRideModal() {
  $('ride-modal').classList.add('hidden');
}

// --- Wire up events ---
document.querySelectorAll('.tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => switchTab(btn.dataset.tab));
});

$('camera-input').addEventListener('change', (e) => {
  const file = e.target.files?.[0];
  if (file) runExtraction({ file });
  e.target.value = '';
});

$('gallery-input').addEventListener('change', (e) => {
  const file = e.target.files?.[0];
  if (file) runExtraction({ file });
  e.target.value = '';
});

$('demo-scan-btn').addEventListener('click', () => runExtraction({ demo: true }));

$('preview-image').addEventListener('click', () => {
  $('preview-image').classList.toggle('expanded');
});

$('clear-review-btn').addEventListener('click', () => {
  state.reviewItems = [];
  $('review-section').classList.add('hidden');
});

$('add-manual-review-btn').addEventListener('click', () => {
  state.reviewItems.push({
    date: state.reviewItems[0]?.date || todayIsoLocal(),
    time: '',
    title: '',
    price: '',
    notes: '',
    durationMin: getSettings().defaultDurationMin,
    status: 'active',
    changeType: 'new',
    changeDetail: '',
    existingId: null,
    selected: true,
  });
  renderReviewList();
});

$('save-selected-btn').addEventListener('click', saveAndExportReviewItems);

$('add-ride-btn').addEventListener('click', () => openRideModal(null));
$('rides-search').addEventListener('input', (e) => {
  state.search = e.target.value;
  renderRides();
});

document.querySelectorAll('.chip').forEach((chip) => {
  chip.addEventListener('click', () => {
    document.querySelectorAll('.chip').forEach((c) => c.classList.remove('active'));
    chip.classList.add('active');
    state.filter = chip.dataset.filter;
    renderRides();
  });
});

$('modal-close').addEventListener('click', closeRideModal);
$('modal-backdrop').addEventListener('click', closeRideModal);

$('modal-ics-btn').addEventListener('click', () => {
  const id = $('edit-id').value;
  const ride = listRides().find((r) => r.id === id);
  if (ride) {
    downloadIcs([ride], getIcsOptions(), `fahrt-${ride.date || 'termin'}.ics`);
  }
});

$('ride-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const id = $('edit-id').value || null;
  const saved = upsertRide(
    {
      date: $('edit-date').value,
      time: $('edit-time').value,
      title: $('edit-title').value,
      price: $('edit-price').value,
      durationMin: Number($('edit-duration').value) || 45,
      status: $('edit-status').value,
      notes: $('edit-notes').value,
    },
    id
  );
  if (saved) {
    showToast(id ? 'Fahrt aktualisiert ✓' : 'Fahrt hinzugefügt ✓');
  }
  closeRideModal();
  renderRides();
});

$('modal-delete').addEventListener('click', () => {
  const id = $('edit-id').value;
  if (!id || !confirm('Diese Fahrt wirklich lokal löschen?')) return;
  deleteRide(id);
  showToast('Fahrt gelöscht');
  closeRideModal();
  renderRides();
});

$('settings-form').addEventListener('submit', (e) => {
  e.preventDefault();
  saveSettings({
    geminiApiKey: $('set-api-key').value,
    geminiModel: $('set-model').value,
    geminiFallbackModels: $('set-fallbacks').value,
    calendarName: $('set-cal-name').value,
    defaultDurationMin: Number($('set-duration').value),
    defaultReminderMin: Number($('set-reminder').value),
  });
  refreshKeyStatus();
  showToast('Einstellungen lokal gespeichert ✓');
});

$('export-upcoming-btn').addEventListener('click', () => {
  const today = todayIsoLocal();
  const rides = listRides().filter((r) => r.date >= today && r.status !== 'cancelled');
  if (rides.length === 0) {
    showToast('Keine kommenden Fahrten vorhanden.');
    return;
  }
  downloadIcs(rides, getIcsOptions(), 'taxifahrten-kommende.ics');
  showToast(`${rides.length} kommende Fahrt(en) als .ics geladen ✓`);
});

$('export-all-btn').addEventListener('click', () => {
  const rides = listRides();
  if (rides.length === 0) {
    showToast('Keine Fahrten gespeichert.');
    return;
  }
  downloadIcs(rides, getIcsOptions(), 'taxifahrten-alle.ics');
  showToast(`${rides.length} Fahrt(en) als .ics geladen ✓`);
});

$('backup-export-btn').addEventListener('click', () => {
  const blob = new Blob([exportBackupJson()], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `fahrten-backup-${todayIsoLocal()}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  showToast('Backup-JSON gespeichert ✓');
});

$('backup-import-input').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  try {
    const text = await file.text();
    const count = importBackupJson(text);
    loadSettingsUI();
    renderRides();
    showToast(`${count} Fahrt(en) aus Backup geladen ✓`);
  } catch (err) {
    showToast(err.message, 4000);
  }
  e.target.value = '';
});

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}

loadSettingsUI();
renderRides();

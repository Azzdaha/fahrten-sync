/**
 * Rein lokaler Speicher im Browser (localStorage).
 * Enthält Fahrten, Einstellungen, API-Key und Änderungs-/Duplikaterkennung bei erneuten Scans.
 */

const RIDES_KEY = 'fahrten_sync_rides_v1';
const SETTINGS_KEY = 'fahrten_sync_settings_v1';

const DEFAULT_SETTINGS = {
  geminiApiKey: '',
  geminiModel: 'gemini-helium',
  geminiFallbackModels: 'gemini-4-hydrogen,gemini-3.8-flash,gemini-3.5-flash-lite',
  calendarName: 'Taxifahrten',
  defaultDurationMin: 45,
  defaultReminderMin: 30,
  timezone: 'Europe/Berlin',
};

function readJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key, value) {
  localStorage.setItem(key, JSON.stringify(value));
}

function makeId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}

export function getSettings() {
  const saved = readJson(SETTINGS_KEY, {});
  return {
    ...DEFAULT_SETTINGS,
    ...saved,
    defaultDurationMin: Number(saved.defaultDurationMin ?? DEFAULT_SETTINGS.defaultDurationMin) || 45,
    defaultReminderMin: Number.isNaN(Number(saved.defaultReminderMin))
      ? DEFAULT_SETTINGS.defaultReminderMin
      : Number(saved.defaultReminderMin),
  };
}

export function saveSettings(patch) {
  const current = getSettings();
  const next = {
    ...current,
    ...(patch.geminiApiKey !== undefined ? { geminiApiKey: String(patch.geminiApiKey).trim() } : {}),
    ...(patch.geminiModel !== undefined ? { geminiModel: String(patch.geminiModel).trim() || DEFAULT_SETTINGS.geminiModel } : {}),
    ...(patch.geminiFallbackModels !== undefined ? { geminiFallbackModels: String(patch.geminiFallbackModels).trim() } : {}),
    ...(patch.calendarName !== undefined ? { calendarName: String(patch.calendarName).trim() || 'Taxifahrten' } : {}),
    ...(patch.defaultDurationMin !== undefined
      ? { defaultDurationMin: Math.max(5, Math.min(720, Number(patch.defaultDurationMin) || 45)) }
      : {}),
    ...(patch.defaultReminderMin !== undefined
      ? { defaultReminderMin: Math.max(0, Math.min(1440, Number(patch.defaultReminderMin) || 0)) }
      : {}),
  };
  writeJson(SETTINGS_KEY, next);
  return next;
}

export function listRides() {
  const rides = readJson(RIDES_KEY, []);
  return rides.sort((a, b) => {
    const ka = `${a.date || '9999-99-99'}T${a.time || '23:59'}`;
    const kb = `${b.date || '9999-99-99'}T${b.time || '23:59'}`;
    return ka.localeCompare(kb);
  });
}

function saveAllRides(rides) {
  writeJson(RIDES_KEY, rides);
}

export function normalizeRide(input, fallbackDuration = 45) {
  const clean = (v) => (typeof v === 'string' ? v.trim() : '');
  const dateMatch = clean(input.date).match(/^(\d{4}-\d{2}-\d{2})$/);
  const timeMatch = clean(input.time).match(/^(\d{1,2}):(\d{2})$/);
  const normalizedTime = timeMatch
    ? `${timeMatch[1].padStart(2, '0')}:${timeMatch[2]}`
    : clean(input.time);

  const durationRaw = Number(input.durationMin);
  const durationMin = Number.isFinite(durationRaw) && durationRaw >= 5 && durationRaw <= 720
    ? Math.round(durationRaw)
    : fallbackDuration;

  const allowedStatus = new Set(['active', 'cancelled', 'uncertain']);
  const status = allowedStatus.has(input.status) ? input.status : 'active';

  return {
    date: dateMatch ? dateMatch[1] : clean(input.date),
    time: normalizedTime,
    title: clean(input.title),
    price: clean(input.price),
    notes: clean(input.notes),
    durationMin,
    status,
  };
}

function normText(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

/**
 * Vergleicht neu gescannte Einträge gegen bereits gespeicherte Fahrten desselben Datums.
 * Erkennt:
 * - "new": noch nicht vorhanden
 * - "unchanged": identisch bereits vorhanden
 * - "updated": gleicher Eintrag, aber Uhrzeit / Preis / Notiz geändert
 * - "cancelled": war vorher aktiv, jetzt im Notizbuch durchgestrichen
 */
export function matchScannedRides(extractedRides) {
  const existing = listRides();
  const usedIds = new Set();

  return extractedRides.map((raw) => {
    const ride = normalizeRide(raw, getSettings().defaultDurationMin);
    const sameDay = existing.filter((e) => e.date === ride.date && !usedIds.has(e.id));
    const normTitle = normText(ride.title);

    // 1. Exakter Match (Datum + Titel + Zeit)
    let match = sameDay.find(
      (e) => normText(e.title) === normTitle && normTitle.length > 0 && e.time === ride.time
    );

    // 2. Titel-Match am selben Tag (für geänderte Uhrzeit oder Storno)
    if (!match && normTitle.length > 0) {
      match = sameDay.find((e) => normText(e.title) === normTitle);
    }

    // 3. Ähnlicher Titel + gleiche Uhrzeit (z. B. leichte OCR-Variante)
    if (!match && ride.time && normTitle.length >= 4) {
      match = sameDay.find((e) => {
        const et = normText(e.title);
        return e.time === ride.time && et.length >= 4 && (et.includes(normTitle.slice(0, 5)) || normTitle.includes(et.slice(0, 5)));
      });
    }

    if (!match) {
      return {
        ...ride,
        changeType: 'new',
        changeDetail: '',
        existingId: null,
        selected: ride.status !== 'cancelled',
      };
    }

    usedIds.add(match.id);

    if (ride.status === 'cancelled' && match.status !== 'cancelled') {
      return {
        ...ride,
        changeType: 'cancelled',
        changeDetail: 'War aktiv → jetzt durchgestrichen',
        existingId: match.id,
        selected: true,
      };
    }

    const diffs = [];
    if (match.time !== ride.time) {
      diffs.push(`Zeit ${match.time || '—'} → ${ride.time || '—'}`);
    }
    if (match.price !== ride.price) {
      diffs.push(`Preis ${match.price || '—'} → ${ride.price || '—'}`);
    }
    if (match.status !== ride.status) {
      diffs.push(`Status geändert`);
    }

    if (diffs.length > 0) {
      return {
        ...ride,
        changeType: 'updated',
        changeDetail: diffs.join(', '),
        existingId: match.id,
        selected: true,
      };
    }

    return {
      ...ride,
      changeType: 'unchanged',
      changeDetail: 'Unverändert bereits gespeichert',
      existingId: match.id,
      selected: false,
    };
  });
}

/**
 * Speichert ausgewählte Scan-Einträge lokal:
 * - Neue Fahrten bekommen eine neue UID (sequence: 0)
 * - Bestehende/stornierte Fahrten behalten ihre UID und erhöhen sequence um +1
 * Gibt die tatsächlich gespeicherten/geänderten Fahrten zurück (für den direkten .ics-Export).
 */
export function applyScannedRides(items) {
  const settings = getSettings();
  const rides = listRides();
  const now = new Date().toISOString();
  const affected = [];

  for (const item of items) {
    const norm = normalizeRide(item, settings.defaultDurationMin);
    if (!norm.date || !/^\d{4}-\d{2}-\d{2}$/.test(norm.date)) continue;

    if (item.existingId) {
      const idx = rides.findIndex((r) => r.id === item.existingId);
      if (idx !== -1) {
        const updated = {
          ...rides[idx],
          ...norm,
          sequence: (rides[idx].sequence || 0) + 1,
          updatedAt: now,
        };
        rides[idx] = updated;
        affected.push(updated);
        continue;
      }
    }

    const created = {
      id: makeId(),
      ...norm,
      sequence: 0,
      createdAt: now,
      updatedAt: now,
    };
    rides.push(created);
    affected.push(created);
  }

  saveAllRides(rides);
  return affected;
}

export function upsertRide(input, existingId = null) {
  const settings = getSettings();
  const rides = listRides();
  const now = new Date().toISOString();
  const norm = normalizeRide(input, settings.defaultDurationMin);

  if (existingId) {
    const idx = rides.findIndex((r) => r.id === existingId);
    if (idx === -1) return null;
    const updated = {
      ...rides[idx],
      ...norm,
      sequence: (rides[idx].sequence || 0) + 1,
      updatedAt: now,
    };
    rides[idx] = updated;
    saveAllRides(rides);
    return updated;
  }

  const created = {
    id: makeId(),
    ...norm,
    sequence: 0,
    createdAt: now,
    updatedAt: now,
  };
  rides.push(created);
  saveAllRides(rides);
  return created;
}

export function deleteRide(id) {
  const rides = listRides();
  const next = rides.filter((r) => r.id !== id);
  saveAllRides(next);
  return next.length !== rides.length;
}

export function exportBackupJson() {
  const settings = getSettings();
  return JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      rides: listRides(),
      settings: {
        calendarName: settings.calendarName,
        defaultDurationMin: settings.defaultDurationMin,
        defaultReminderMin: settings.defaultReminderMin,
        geminiModel: settings.geminiModel,
        geminiFallbackModels: settings.geminiFallbackModels,
      },
    },
    null,
    2
  );
}

export function importBackupJson(jsonText) {
  const data = JSON.parse(jsonText);
  if (!Array.isArray(data.rides)) {
    throw new Error('Ungültige Backup-Datei (Feld "rides" fehlt).');
  }
  const settings = getSettings();
  const existing = listRides();
  const byId = new Map(existing.map((r) => [r.id, r]));
  let imported = 0;

  for (const r of data.rides) {
    if (!r || !r.date) continue;
    const id = r.id || makeId();
    byId.set(id, {
      ...normalizeRide(r, settings.defaultDurationMin),
      id,
      sequence: Number(r.sequence) || 0,
      createdAt: r.createdAt || new Date().toISOString(),
      updatedAt: r.updatedAt || new Date().toISOString(),
    });
    imported++;
  }

  saveAllRides([...byId.values()]);
  if (data.settings && typeof data.settings === 'object') {
    saveSettings(data.settings);
  }
  return imported;
}

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ROOT_DIR, getConfig } from './env.js';

const DATA_DIR = path.join(ROOT_DIR, 'data');
const RIDES_FILE = path.join(DATA_DIR, 'rides.json');
const SETTINGS_FILE = path.join(DATA_DIR, 'config.json');

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function writeJsonAtomic(filePath, data) {
  ensureDataDir();
  const tmpPath = `${filePath}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function readJsonSafe(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

export function getSettings() {
  const envCfg = getConfig();
  const saved = readJsonSafe(SETTINGS_FILE, {});
  let changed = false;

  const calendarToken = envCfg.envCalendarToken || saved.calendarToken || crypto.randomBytes(18).toString('base64url');
  if (!saved.calendarToken && !envCfg.envCalendarToken) {
    changed = true;
  }

  const settings = {
    calendarToken,
    calendarName: saved.calendarName || envCfg.calendarName,
    defaultDurationMin: Number(saved.defaultDurationMin ?? envCfg.defaultDurationMin) || 45,
    defaultReminderMin: Number(saved.defaultReminderMin ?? envCfg.defaultReminderMin),
    timezone: saved.timezone || envCfg.timezone,
  };

  if (Number.isNaN(settings.defaultReminderMin)) {
    settings.defaultReminderMin = 30;
  }

  if (changed) {
    writeJsonAtomic(SETTINGS_FILE, settings);
  }
  return settings;
}

export function updateSettings(patch) {
  const current = getSettings();
  const next = {
    ...current,
    ...(patch.calendarName !== undefined ? { calendarName: String(patch.calendarName).trim() || 'Taxifahrten' } : {}),
    ...(patch.defaultDurationMin !== undefined ? { defaultDurationMin: Math.max(5, Math.min(720, Number(patch.defaultDurationMin) || 45)) } : {}),
    ...(patch.defaultReminderMin !== undefined ? { defaultReminderMin: Math.max(0, Math.min(1440, Number(patch.defaultReminderMin) || 0)) } : {}),
  };
  if (patch.rotateToken === true) {
    next.calendarToken = crypto.randomBytes(18).toString('base64url');
  }
  writeJsonAtomic(SETTINGS_FILE, next);
  return next;
}

export function listRides() {
  const rides = readJsonSafe(RIDES_FILE, []);
  return rides.sort((a, b) => {
    const ka = `${a.date || '9999-99-99'}T${a.time || '23:59'}`;
    const kb = `${b.date || '9999-99-99'}T${b.time || '23:59'}`;
    return ka.localeCompare(kb);
  });
}

export function saveRides(rides) {
  writeJsonAtomic(RIDES_FILE, rides);
  return rides;
}

export function normalizeRideInput(input, fallbackDuration = 45) {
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

  const title = clean(input.title) || [clean(input.pickup), clean(input.dropoff)].filter(Boolean).join(' - ') || clean(input.customer);

  return {
    date: dateMatch ? dateMatch[1] : clean(input.date),
    time: normalizedTime,
    title,
    price: clean(input.price),
    notes: clean(input.notes),
    durationMin,
    status,
  };
}

/**
 * Simple normalized fingerprint for duplicate detection across re-scans of the same notebook page.
 */
export function rideFingerprint(ride) {
  const norm = (s) =>
    String(s || '')
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^\p{L}\p{N}]+/gu, '');
  const date = norm(ride.date);
  const time = norm(ride.time);
  const title = norm(ride.title || ride.pickup || ride.customer).slice(0, 14);
  return `${date}|${time}|${title}`;
}

export function addRides(inputs) {
  const settings = getSettings();
  const existing = listRides();
  const existingByFp = new Map();
  for (const r of existing) {
    if (r.status !== 'cancelled') {
      existingByFp.set(rideFingerprint(r), r);
    }
  }

  const now = new Date().toISOString();
  const added = [];
  const skipped = [];

  for (const raw of inputs) {
    const norm = normalizeRideInput(raw, settings.defaultDurationMin);
    if (!norm.date || !/^\d{4}-\d{2}-\d{2}$/.test(norm.date)) continue;

    const fp = rideFingerprint(norm);
    if (!raw.force && existingByFp.has(fp)) {
      skipped.push({ ...norm, duplicateOf: existingByFp.get(fp).id });
      continue;
    }

    const ride = {
      id: crypto.randomUUID(),
      ...norm,
      sequence: 0,
      createdAt: now,
      updatedAt: now,
    };
    existing.push(ride);
    if (ride.status !== 'cancelled') {
      existingByFp.set(fp, ride);
    }
    added.push(ride);
  }

  saveRides(existing);
  return { added, skipped, total: existing.length };
}

export function updateRide(id, patch) {
  const settings = getSettings();
  const rides = listRides();
  const idx = rides.findIndex((r) => r.id === id);
  if (idx === -1) return null;

  const current = rides[idx];
  const merged = normalizeRideInput({ ...current, ...patch }, settings.defaultDurationMin);
  const updated = {
    ...current,
    ...merged,
    sequence: (current.sequence || 0) + 1,
    updatedAt: new Date().toISOString(),
  };
  rides[idx] = updated;
  saveRides(rides);
  return updated;
}

export function deleteRide(id) {
  const rides = listRides();
  const next = rides.filter((r) => r.id !== id);
  if (next.length === rides.length) return false;
  saveRides(next);
  return true;
}

export function findDuplicateMatches(extractedRides) {
  const existing = listRides();
  const byFp = new Map();
  const byDateTime = new Map();
  for (const r of existing) {
    byFp.set(rideFingerprint(r), r);
    const dtKey = `${r.date}|${r.time}`;
    if (!byDateTime.has(dtKey)) byDateTime.set(dtKey, []);
    byDateTime.get(dtKey).push(r);
  }

  return extractedRides.map((ride) => {
    const fp = rideFingerprint(ride);
    const exact = byFp.get(fp);
    if (exact) {
      return { ...ride, duplicate: true, duplicateOf: exact.id, duplicateReason: 'exact' };
    }
    const sameTime = ride.time ? (byDateTime.get(`${ride.date}|${ride.time}`) || []) : [];
    if (sameTime.length > 0 && ride.date) {
      return { ...ride, duplicate: true, duplicateOf: sameTime[0].id, duplicateReason: 'same_time' };
    }
    return { ...ride, duplicate: false };
  });
}

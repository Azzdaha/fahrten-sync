import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT_DIR, loadEnv, getConfig } from './env.js';
import {
  getSettings,
  updateSettings,
  listRides,
  addRides,
  updateRide,
  deleteRide,
  findDuplicateMatches,
} from './store.js';
import { generateIcs } from './ics.js';
import { extractRidesFromImage, getAiStatus, getDemoExtraction } from './extractor.js';

loadEnv();

const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const MAX_BODY_BYTES = 18 * 1024 * 1024; // 18 MB for high-res base64 photos

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
};

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendError(res, status, message, code) {
  sendJson(res, status, { error: message, ...(code ? { code } : {}) });
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        req.destroy();
        reject(Object.assign(new Error('Datei ist zu groß (max. 18 MB).'), { status: 413 }));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve(text ? JSON.parse(text) : {});
      } catch {
        reject(Object.assign(new Error('Ungültiger JSON-Body.'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function isPinAuthorized(req, cfg) {
  if (!cfg.appPin) return true;
  const headerPin = String(req.headers['x-app-pin'] || '').trim();
  return headerPin === cfg.appPin;
}

function getBaseUrl(req) {
  const proto = req.headers['x-forwarded-proto'] || 'http';
  const host = req.headers['x-forwarded-host'] || req.headers.host || 'localhost:3000';
  return `${proto}://${host}`;
}

function buildCalendarUrls(req, token) {
  const baseUrl = getBaseUrl(req);
  const httpsUrl = `${baseUrl}/api/calendar/${encodeURIComponent(token)}.ics`;
  const webcalUrl = httpsUrl.replace(/^https?:\/\//i, 'webcal://');
  return { httpsUrl, webcalUrl };
}

function serveStatic(req, res, pathname) {
  const relPath = pathname === '/' ? '/index.html' : pathname;
  const safePath = path.normalize(relPath).replace(/^(\.\.(\/|\\|$))+/, '');
  const filePath = path.join(PUBLIC_DIR, safePath);

  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  let target = filePath;
  if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) {
    // Fallback to index.html for SPA routes without extension
    if (!path.extname(pathname)) {
      target = path.join(PUBLIC_DIR, 'index.html');
    } else {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
  }

  const ext = path.extname(target).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  res.writeHead(200, {
    'Content-Type': contentType,
    'Cache-Control': ext === '.html' || target.endsWith('sw.js') ? 'no-cache' : 'public, max-age=3600',
  });
  fs.createReadStream(target).pipe(res);
}

async function handleApi(req, res, url) {
  const cfg = getConfig();
  const pathname = url.pathname;
  const method = req.method || 'GET';

  // Public health check
  if (method === 'GET' && pathname === '/api/health') {
    return sendJson(res, 200, { ok: true, ai: getAiStatus() });
  }

  // Public token-protected ICS feed for iPhone Calendar subscription
  const calMatch = pathname.match(/^\/api\/calendar\/([^/]+)\.ics$/);
  if (method === 'GET' && calMatch) {
    const requestedToken = decodeURIComponent(calMatch[1]);
    const settings = getSettings();
    if (requestedToken !== settings.calendarToken) {
      return sendError(res, 403, 'Ungültiger Kalender-Token.');
    }

    const rides = listRides();
    const ics = generateIcs(rides, {
      calendarName: settings.calendarName,
      timezone: settings.timezone,
      reminderMin: settings.defaultReminderMin,
      defaultDurationMin: settings.defaultDurationMin,
    });

    res.writeHead(200, {
      'Content-Type': 'text/calendar; charset=utf-8',
      'Content-Disposition': 'inline; filename="taxifahrten.ics"',
      'Cache-Control': 'no-cache, max-age=0',
    });
    res.end(ics);
    return;
  }

  // Optional single-user PIN check for all other /api/* endpoints
  if (!isPinAuthorized(req, cfg)) {
    return sendError(res, 401, 'PIN erforderlich oder falsch.', 'PIN_REQUIRED');
  }

  // Status & settings
  if (method === 'GET' && pathname === '/api/status') {
    const settings = getSettings();
    const urls = buildCalendarUrls(req, settings.calendarToken);
    return sendJson(res, 200, {
      pinRequired: Boolean(cfg.appPin),
      ai: getAiStatus(),
      rideCount: listRides().length,
      settings: {
        calendarName: settings.calendarName,
        defaultDurationMin: settings.defaultDurationMin,
        defaultReminderMin: settings.defaultReminderMin,
        timezone: settings.timezone,
      },
      calendar: urls,
    });
  }

  if (method === 'PATCH' && pathname === '/api/settings') {
    const body = await readJsonBody(req);
    const updated = updateSettings(body);
    const urls = buildCalendarUrls(req, updated.calendarToken);
    return sendJson(res, 200, {
      settings: {
        calendarName: updated.calendarName,
        defaultDurationMin: updated.defaultDurationMin,
        defaultReminderMin: updated.defaultReminderMin,
        timezone: updated.timezone,
      },
      calendar: urls,
    });
  }

  // Rides CRUD
  if (method === 'GET' && pathname === '/api/rides') {
    return sendJson(res, 200, { rides: listRides() });
  }

  if (method === 'POST' && pathname === '/api/rides') {
    const body = await readJsonBody(req);
    const items = Array.isArray(body.rides) ? body.rides : body.ride ? [body.ride] : [];
    if (items.length === 0) {
      return sendError(res, 400, 'Keine Fahrten übergeben.');
    }
    const result = addRides(items);
    return sendJson(res, 201, result);
  }

  const rideIcsMatch = pathname.match(/^\/api\/rides\/([^/]+)\.ics$/);
  if (method === 'GET' && rideIcsMatch) {
    const id = decodeURIComponent(rideIcsMatch[1]);
    const ride = listRides().find((r) => r.id === id);
    if (!ride) return sendError(res, 404, 'Fahrt nicht gefunden.');
    const settings = getSettings();
    const ics = generateIcs([ride], {
      calendarName: settings.calendarName,
      timezone: settings.timezone,
      reminderMin: settings.defaultReminderMin,
      defaultDurationMin: settings.defaultDurationMin,
    });
    res.writeHead(200, {
      'Content-Type': 'text/calendar; charset=utf-8',
      'Content-Disposition': `attachment; filename="fahrt-${ride.date || 'termin'}.ics"`,
    });
    res.end(ics);
    return;
  }

  const rideIdMatch = pathname.match(/^\/api\/rides\/([^/]+)$/);
  if (rideIdMatch) {
    const id = decodeURIComponent(rideIdMatch[1]);
    if (method === 'PATCH') {
      const body = await readJsonBody(req);
      const updated = updateRide(id, body);
      if (!updated) return sendError(res, 404, 'Fahrt nicht gefunden.');
      return sendJson(res, 200, { ride: updated });
    }
    if (method === 'DELETE') {
      const ok = deleteRide(id);
      if (!ok) return sendError(res, 404, 'Fahrt nicht gefunden.');
      return sendJson(res, 200, { deleted: true });
    }
  }

  // Export all upcoming/all rides as one-time .ics file
  if (method === 'GET' && pathname === '/api/export.ics') {
    const settings = getSettings();
    const scope = url.searchParams.get('scope') || 'upcoming';
    const todayIso = new Date().toISOString().slice(0, 10);
    const rides = listRides().filter((r) => {
      if (scope === 'all') return true;
      return r.date >= todayIso && r.status !== 'cancelled';
    });
    const ics = generateIcs(rides, {
      calendarName: settings.calendarName,
      timezone: settings.timezone,
      reminderMin: settings.defaultReminderMin,
      defaultDurationMin: settings.defaultDurationMin,
    });
    res.writeHead(200, {
      'Content-Type': 'text/calendar; charset=utf-8',
      'Content-Disposition': 'attachment; filename="taxifahrten-export.ics"',
    });
    res.end(ics);
    return;
  }

  // Extract rides from notebook photo via Vision LLM
  if (method === 'POST' && pathname === '/api/extract') {
    const body = await readJsonBody(req);
    const settings = getSettings();

    if (body.demo === true) {
      const demo = getDemoExtraction(settings.defaultDurationMin);
      return sendJson(res, 200, {
        ...demo,
        rides: findDuplicateMatches(demo.rides),
      });
    }

    if (!body.imageDataUrl) {
      return sendError(res, 400, 'Kein Bild übergeben.');
    }

    const result = await extractRidesFromImage({
      imageDataUrl: body.imageDataUrl,
      hint: body.hint || '',
      defaultDurationMin: settings.defaultDurationMin,
      timezone: settings.timezone,
    });

    return sendJson(res, 200, {
      ...result,
      rides: findDuplicateMatches(result.rides),
    });
  }

  return sendError(res, 404, 'API-Endpunkt nicht gefunden.');
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    if (url.pathname.startsWith('/api/')) {
      await handleApi(req, res, url);
    } else {
      serveStatic(req, res, url.pathname);
    }
  } catch (err) {
    console.error('[server error]', err);
    const status = err.status || (err.code === 'AI_NOT_CONFIGURED' ? 503 : 500);
    if (!res.headersSent) {
      sendError(res, status, err.message || 'Interner Serverfehler.', err.code);
    }
  }
});

const cfg = getConfig();
server.listen(cfg.port, cfg.host, () => {
  const ai = getAiStatus();
  console.log(`\n🚕 Fahrten-Sync läuft auf http://localhost:${cfg.port}`);
  console.log(
    ai.configured
      ? `✅ KI-Erkennung aktiv: ${ai.provider} (${ai.model})`
      : `⚠️  Kein API-Key gesetzt – Demo-Scan ist verfügbar. Setze GEMINI_API_KEY in .env für echte Erkennung.`
  );
  if (cfg.appPin) {
    console.log('🔒 PIN-Schutz ist aktiviert.');
  }
  console.log('');
});

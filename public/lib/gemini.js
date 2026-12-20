/**
 * Direkter Browser-Aufruf der Google Gemini API (kein eigener Zwischenserver!).
 * Enthält automatische Fallback-Kette und kurzen Cooldown pro Modell.
 */
import { buildExtractionPrompt } from './prompt.js';
import { normalizeRide } from './store.js';

const modelCooldownUntil = new Map();

function buildModelChain(primary, fallbacksRaw) {
  const fallbacks = String(fallbacksRaw || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return [...new Set([primary, ...fallbacks].filter(Boolean))];
}

function getTodayIso(timezone = 'Europe/Berlin') {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

function extractJsonObject(text) {
  const trimmed = String(text || '').trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  try {
    return JSON.parse(candidate);
  } catch {
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start !== -1 && end > start) {
      return JSON.parse(candidate.slice(start, end + 1));
    }
    throw new Error('KI-Antwort konnte nicht als JSON gelesen werden.');
  }
}

function parseDataUrl(imageDataUrl) {
  const match = String(imageDataUrl || '').match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
  if (!match) {
    throw new Error('Ungültiges Bildformat.');
  }
  return {
    mimeType: match[1],
    base64Data: match[2],
  };
}

function mapStatus(rawStatus) {
  const s = String(rawStatus || '').toLowerCase();
  if (s === 'cancelled') return 'cancelled';
  if (s === 'check' || s === 'uncertain') return 'uncertain';
  return 'active';
}

export async function extractRidesDirect({ imageDataUrl, hint = '', settings }) {
  const apiKey = String(settings.geminiApiKey || '').trim();
  if (!apiKey) {
    const err = new Error('Bitte zuerst deinen Gemini API-Key im Tab „Einstellungen“ eintragen.');
    err.code = 'NO_KEY';
    throw err;
  }

  const { mimeType, base64Data } = parseDataUrl(imageDataUrl);
  const prompt = buildExtractionPrompt({
    todayIso: getTodayIso(settings.timezone),
    hint,
  });

  const models = buildModelChain(settings.geminiModel, settings.geminiFallbackModels);
  const now = Date.now();
  const ready = models.filter((m) => (modelCooldownUntil.get(m) || 0) <= now);
  const chain = ready.length > 0 ? ready : models;

  const body = JSON.stringify({
    contents: [
      {
        role: 'user',
        parts: [
          { text: prompt },
          {
            inline_data: {
              mime_type: mimeType,
              data: base64Data,
            },
          },
        ],
      },
    ],
    generationConfig: {
      temperature: 0.1,
      responseMimeType: 'application/json',
    },
  });

  const errors = [];
  for (const currentModel of chain) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(currentModel)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    let res;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
      });
    } catch (networkErr) {
      errors.push(`${currentModel}: Netzwerkfehler`);
      continue;
    }

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      const shortErr = errText.replace(/\s+/g, ' ').slice(0, 140);
      errors.push(`${currentModel} (${res.status}): ${shortErr}`);

      if (res.status === 429 || res.status === 503 || res.status === 500 || res.status === 404) {
        modelCooldownUntil.set(currentModel, Date.now() + (res.status === 429 ? 60_000 : 30_000));
        continue;
      }
      throw new Error(`Gemini Fehler (${res.status}): ${shortErr}`);
    }

    const json = await res.json();
    const text = json?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
    if (!text) {
      errors.push(`${currentModel}: leere Antwort`);
      continue;
    }

    const data = extractJsonObject(text);
    const pageDate = typeof data?.date === 'string' ? data.date.trim() : '';
    const rawRides = Array.isArray(data?.rides) ? data.rides : [];

    const rides = rawRides.map((r) =>
      normalizeRide(
        {
          date: r.date || pageDate,
          time: r.time || '',
          title: r.title || '',
          price: r.price || '',
          notes: r.note || r.notes || '',
          status: mapStatus(r.status),
          durationMin: settings.defaultDurationMin,
        },
        settings.defaultDurationMin
      )
    );

    const summary = [
      pageDate,
      `${rides.length} Eintrag${rides.length === 1 ? '' : 'e'}`,
      `Modell: ${currentModel}`,
    ]
      .filter(Boolean)
      .join(' · ');

    return {
      model: currentModel,
      date: pageDate,
      pageSummary: summary,
      rides,
    };
  }

  throw new Error(`Alle Gemini-Modelle fehlgeschlagen: ${errors.join(' | ')}`);
}

export function getDemoExtraction(defaultDurationMin = 45) {
  const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  return {
    model: 'demo',
    date: tomorrow,
    pageSummary: `${tomorrow} · 3 Einträge · Demo-Modus`,
    rides: [
      {
        date: tomorrow,
        time: '07:30',
        title: 'Müller - ZRH',
        price: '62.-',
        notes: '',
        durationMin: defaultDurationMin,
        status: 'active',
      },
      {
        date: tomorrow,
        time: '',
        title: 'Anna',
        price: '110.-',
        notes: 'R',
        durationMin: defaultDurationMin,
        status: 'active',
      },
      {
        date: tomorrow,
        time: '18:20',
        title: 'Meier - Bahnhof',
        price: '',
        notes: 'Durchgestrichen',
        durationMin: defaultDurationMin,
        status: 'cancelled',
      },
    ],
  };
}

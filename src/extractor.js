import { getConfig } from './env.js';
import { buildExtractionPrompt } from '../public/lib/prompt.js';
import { normalizeRideInput } from './store.js';

export function getAiStatus() {
  const cfg = getConfig();
  let provider = null;
  let model = null;

  if (cfg.aiProvider === 'gemini' && cfg.geminiApiKey) {
    provider = 'gemini';
    model = cfg.geminiModel;
  } else if (cfg.aiProvider === 'openai' && cfg.openaiApiKey) {
    provider = 'openai';
    model = cfg.openaiModel;
  } else if (cfg.aiProvider === 'auto') {
    if (cfg.geminiApiKey) {
      provider = 'gemini';
      model = cfg.geminiModel;
    } else if (cfg.openaiApiKey) {
      provider = 'openai';
      model = cfg.openaiModel;
    }
  }

  return {
    configured: Boolean(provider),
    provider,
    model,
  };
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
    throw new Error('Ungültiges Bildformat (Data-URL erwartet).');
  }
  return {
    mimeType: match[1],
    base64Data: match[2],
  };
}

// Kurzer Cooldown pro Modell, damit überlastete/limitierte Modelle kurz übersprungen werden.
const modelCooldownUntil = new Map();

function buildGeminiModelChain(primary, fallbacks = []) {
  return [...new Set([primary, ...fallbacks].filter(Boolean))];
}

function isRetryableModelStatus(status) {
  return status === 429 || status === 503 || status === 500 || status === 404;
}

async function callGemini({ base64Data, mimeType, prompt, apiKey, model, fallbackModels = [] }) {
  const models = buildGeminiModelChain(model, fallbackModels);
  const now = Date.now();
  const readyModels = models.filter((m) => (modelCooldownUntil.get(m) || 0) <= now);
  // Falls alle im Cooldown sind, trotzdem einmal die komplette Kette probieren.
  const chain = readyModels.length > 0 ? readyModels : models;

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
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      const shortErr = errText.replace(/\s+/g, ' ').slice(0, 180);
      errors.push(`${currentModel} (${res.status}): ${shortErr}`);

      if (isRetryableModelStatus(res.status)) {
        const cooldownMs = res.status === 429 ? 60_000 : 30_000;
        modelCooldownUntil.set(currentModel, Date.now() + cooldownMs);
        console.warn(`⚠️  ${currentModel} Fehler ${res.status} → probiere nächstes Fallback-Modell`);
        continue;
      }

      throw new Error(`Gemini API Fehler (${res.status}, ${currentModel}): ${shortErr}`);
    }

    const json = await res.json();
    const text = json?.candidates?.[0]?.content?.parts
      ?.map((p) => p.text || '')
      .join('') || '';
    if (!text) {
      errors.push(`${currentModel}: leere Antwort`);
      continue;
    }

    return {
      data: extractJsonObject(text),
      usedModel: currentModel,
    };
  }

  throw new Error(`Alle Gemini-Modelle fehlgeschlagen: ${errors.join(' | ')}`);
}

async function callOpenAI({ base64Data, mimeType, prompt, apiKey, model }) {
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      temperature: 0.1,
      response_format: { type: 'json_object' },
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: prompt },
            {
              type: 'image_url',
              image_url: {
                url: `data:${mimeType};base64,${base64Data}`,
              },
            },
          ],
        },
      ],
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`OpenAI API Fehler (${res.status}): ${errText.slice(0, 300)}`);
  }

  const json = await res.json();
  const text = json?.choices?.[0]?.message?.content || '';
  if (!text) {
    throw new Error('OpenAI hat eine leere Antwort zurückgegeben.');
  }
  return extractJsonObject(text);
}

export async function extractRidesFromImage({ imageDataUrl, hint = '', defaultDurationMin = 45, timezone = 'Europe/Berlin' }) {
  const cfg = getConfig();
  const ai = getAiStatus();

  if (!ai.configured) {
    const error = new Error(
      'Kein KI-API-Key konfiguriert. Bitte GEMINI_API_KEY (oder OPENAI_API_KEY) in der Datei .env eintragen und Server neu starten.'
    );
    error.code = 'AI_NOT_CONFIGURED';
    throw error;
  }

  const { mimeType, base64Data } = parseDataUrl(imageDataUrl);
  const prompt = buildExtractionPrompt({
    todayIso: getTodayIso(timezone),
    hint,
  });

  let result;
  let usedModel = ai.model;
  if (ai.provider === 'gemini') {
    const out = await callGemini({
      base64Data,
      mimeType,
      prompt,
      apiKey: cfg.geminiApiKey,
      model: cfg.geminiModel,
      fallbackModels: cfg.geminiFallbackModels,
    });
    result = out.data;
    usedModel = out.usedModel;
  } else {
    result = await callOpenAI({
      base64Data,
      mimeType,
      prompt,
      apiKey: cfg.openaiApiKey,
      model: cfg.openaiModel,
    });
  }

  const pageDate = typeof result?.date === 'string' ? result.date.trim() : '';
  const rawRides = Array.isArray(result?.rides) ? result.rides : [];
  const rides = rawRides.map((r) => {
    const statusMap = {
      ok: 'active',
      active: 'active',
      check: 'uncertain',
      uncertain: 'uncertain',
      cancelled: 'cancelled',
    };
    const title = typeof r.title === 'string' ? r.title.trim() : '';
    const price = typeof r.price === 'string' ? r.price.trim() : '';
    const note = typeof r.note === 'string' ? r.note.trim() : (typeof r.notes === 'string' ? r.notes.trim() : '');
    return normalizeRideInput(
      {
        date: r.date || pageDate,
        time: r.time || '',
        title,
        price,
        notes: note,
        status: statusMap[String(r.status || '').toLowerCase()] || 'active',
        durationMin: defaultDurationMin,
      },
      defaultDurationMin
    );
  });

  const summaryParts = [];
  if (pageDate) summaryParts.push(pageDate);
  summaryParts.push(`${rides.length} Eintrag${rides.length === 1 ? '' : 'e'}`);

  return {
    provider: ai.provider,
    model: usedModel,
    date: pageDate,
    pageSummary: summaryParts.join(' · '),
    rides,
  };
}

export function getDemoExtraction(defaultDurationMin = 45) {
  const tomorrow = new Date(Date.now() + 86400000);
  const dayAfter = new Date(Date.now() + 2 * 86400000);
  const fmt = (d) => d.toISOString().slice(0, 10);

  return {
    provider: 'demo',
    model: 'demo-preview',
    date: fmt(tomorrow),
    pageSummary: 'Beispiel-Notizbuchseite (3 Einträge – ohne API-Key)',
    rides: [
      {
        date: fmt(tomorrow),
        time: '07:30',
        title: 'Müller - ZRH',
        price: '62.-',
        notes: '',
        durationMin: defaultDurationMin,
        status: 'active',
      },
      {
        date: fmt(tomorrow),
        time: '',
        title: 'Anna',
        price: '110.-',
        notes: 'R',
        durationMin: defaultDurationMin,
        status: 'active',
      },
      {
        date: fmt(dayAfter),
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

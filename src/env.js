import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(__dirname, '..');

/**
 * Minimal .env loader (no external dependencies).
 * Existing process.env values take precedence.
 */
export function loadEnv() {
  const envPath = path.join(ROOT_DIR, '.env');
  if (!fs.existsSync(envPath)) return;
  const content = fs.readFileSync(envPath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx === -1) continue;
    const key = line.slice(0, eqIdx).trim();
    let value = line.slice(eqIdx + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

export function getConfig() {
  return {
    port: Number(process.env.PORT || 3000),
    host: process.env.HOST || '0.0.0.0',
    appPin: (process.env.APP_PIN || '').trim(),
    aiProvider: (process.env.AI_PROVIDER || 'auto').trim().toLowerCase(),
    geminiApiKey: (process.env.GEMINI_API_KEY || '').trim(),
    geminiModel: (process.env.GEMINI_MODEL || 'gemini-helium').trim(),
    geminiFallbackModels: (
      process.env.GEMINI_FALLBACK_MODELS !== undefined
        ? process.env.GEMINI_FALLBACK_MODELS
        : 'gemini-4-hydrogen,gemini-3.8-flash,gemini-3.5-flash-lite'
    )
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    openaiApiKey: (process.env.OPENAI_API_KEY || '').trim(),
    openaiModel: (process.env.OPENAI_MODEL || 'gpt-4o-mini').trim(),
    timezone: (process.env.TIMEZONE || 'Europe/Berlin').trim(),
    calendarName: (process.env.CALENDAR_NAME || 'Taxifahrten').trim(),
    defaultDurationMin: Number(process.env.DEFAULT_DURATION_MIN || 45),
    defaultReminderMin: Number(process.env.DEFAULT_REMINDER_MIN || 30),
    envCalendarToken: (process.env.CALENDAR_TOKEN || '').trim(),
  };
}

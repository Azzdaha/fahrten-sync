import fs from 'node:fs';
import path from 'node:path';
import { ROOT_DIR, loadEnv, getConfig } from '../src/env.js';
import { extractRidesFromImage, getAiStatus } from '../src/extractor.js';

loadEnv();

const SAMPLES_DIR = path.join(ROOT_DIR, 'test-bilder');
const RESULTS_DIR = path.join(SAMPLES_DIR, 'results');
const EXTS = new Map([
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.png', 'image/png'],
  ['.webp', 'image/webp'],
]);

async function main() {
  const ai = getAiStatus();
  if (!ai.configured) {
    console.error('❌ Kein API-Key in .env gefunden. Bitte GEMINI_API_KEY (oder OPENAI_API_KEY) setzen.');
    process.exit(1);
  }

  if (!fs.existsSync(SAMPLES_DIR)) {
    fs.mkdirSync(SAMPLES_DIR, { recursive: true });
  }

  const files = fs
    .readdirSync(SAMPLES_DIR)
    .filter((f) => EXTS.has(path.extname(f).toLowerCase()))
    .sort();

  if (files.length === 0) {
    console.log(`ℹ️  Keine Bilder in ${SAMPLES_DIR} gefunden (.jpg, .jpeg, .png, .webp).`);
    return;
  }

  fs.mkdirSync(RESULTS_DIR, { recursive: true });
  const cfg = getConfig();
  console.log(`🔎 Starte Auswertung von ${files.length} Bildern mit ${ai.provider} (${ai.model})...\n`);

  const summary = [];
  for (const file of files) {
    const filePath = path.join(SAMPLES_DIR, file);
    const mimeType = EXTS.get(path.extname(file).toLowerCase());
    const base64 = fs.readFileSync(filePath).toString('base64');
    const imageDataUrl = `data:${mimeType};base64,${base64}`;

    const started = Date.now();
    try {
      const result = await extractRidesFromImage({
        imageDataUrl,
        defaultDurationMin: cfg.defaultDurationMin,
        timezone: cfg.timezone,
      });
      const elapsedMs = Date.now() - started;
      const outFile = path.join(RESULTS_DIR, `${file}.json`);
      fs.writeFileSync(outFile, JSON.stringify({ file, elapsedMs, ...result }, null, 2), 'utf8');

      const uncertainCount = result.rides.filter((r) => r.status === 'uncertain').length;
      const cancelledCount = result.rides.filter((r) => r.status === 'cancelled').length;
      console.log(
        `✅ ${file} [${result.model}] — ${result.rides.length} Fahrten (${uncertainCount} unsicher, ${cancelledCount} storniert) in ${(elapsedMs / 1000).toFixed(1)}s`
      );
      summary.push({
        file,
        ok: true,
        model: result.model,
        elapsedMs,
        rideCount: result.rides.length,
        uncertainCount,
        cancelledCount,
        pageSummary: result.pageSummary,
      });
    } catch (err) {
      console.error(`❌ ${file} — Fehler: ${err.message}`);
      summary.push({ file, ok: false, error: err.message });
    }
  }

  fs.writeFileSync(path.join(RESULTS_DIR, '_summary.json'), JSON.stringify(summary, null, 2), 'utf8');
  console.log(`\n📄 Ergebnisse gespeichert in: ${RESULTS_DIR}`);
}

main();

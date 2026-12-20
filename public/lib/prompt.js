/**
 * Kompakter Prompt für das Tageskalender-Notizbuch (1 Seite = 1 Tag).
 * Einzige Quelle der Wahrheit – genutzt von der Browser-PWA UND scripts/eval-samples.mjs.
 */
export function buildExtractionPrompt({ todayIso, hint = '' }) {
  const hintBlock = hint.trim() ? `\nHinweis: "${hint.trim()}"\n` : '';

  return `Lies alle handschriftlichen Einträge aus dieser Tageskalender-Seite (Taxiunternehmen Schweiz/Raum Winterthur–Zürich).
Heute: ${todayIso}.${hintBlock}

REGELN:
1. Datum:
   - Lies Tag, Monat und Jahr (aus dem Minikalender rechts, z. B. "7/2026") exakt von der Seite ab → Format YYYY-MM-DD.
   - Kein Problem, wenn das Datum in der Vergangenheit liegt – niemals deswegen warnen.
2. Uhrzeit:
   - Die vorgedruckten Stundenzahlen links (7, 8, 9, 10…) sind KEINE Uhrzeiten!
   - Echte Uhrzeiten stehen handschriftlich im Eintrag, z. B. "0730h" → "07:30", "1200h" → "12:00", "0945h" → "09:45".
   - Ist eine Uhrzeit durchgestrichen und eine neue darüber/daneben geschrieben, nimm NUR die neue.
   - Steht keine Uhrzeit im Eintrag → "".
3. Eintragstext ("title"):
   - Kurz & direkt übernehmen (z. B. "Müller - ZRH", "Anna", "Ort A - Ort B ret.", "6 Pers. Rest. Krone").
   - Bekannte Abkürzungen sinnvoll behalten oder leicht klären: ZRH (Flughafen Zürich), Winti (Winterthur), Nefti (Neftenbach), ret. (retour/Rückfahrt).
4. Preis ("price"):
   - Steht meist rechts, z. B. "62.-", "130.-", "90.-". Ohne Preis → "".
   - ACHTUNG Handschrift: "110.-" sieht in dieser Handschrift oft aus wie "Mo.-".
   - Nutze eine eventuelle Tagessumme unten rechts im Kopf zur Plausibilisierung (die Summe selbst ist KEINE Fahrt!).
5. Ignorieren:
   - Stempel wie "GEBUCHT AM ..." und Tagessummen unten rechts nicht als Einträge ausgeben.
   - Kleine Hand-/Stift-Symbole am Rand ignorieren.
6. Status:
   - "ok" = normal lesbar (auch wenn Uhrzeit oder Preis fehlt – das ist hier normal!).
   - "cancelled" = Zeile komplett durchgestrichen.
   - "check" = nur wenn Name, Uhrzeit oder Preis wirklich schwer lesbar/mehrdeutig ist.
7. Kurznotiz ("note"):
   - Meist leer "".
   - Nur sehr kurz bei Kürzeln wie "R" (Rechnung?), "PMo" oder wenn wirklich etwas unklar ist (max. 5–8 Wörter, keine langen Erklärungen!).

ANTWORTE AUSSCHLIESSLICH MIT DIESEM KOMPAKTEN JSON:
{
  "date": "YYYY-MM-DD",
  "rides": [
    {
      "time": "HH:MM oder \"\"",
      "title": "Kurzer Eintrag",
      "price": "z.B. 110.- oder \"\"",
      "status": "ok | check | cancelled",
      "note": ""
    }
  ]
}`;
}

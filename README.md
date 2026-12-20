# Fahrten-Sync (Rein lokale PWA: Taxi-Notizbuch → Kalender)

Eine schlanke **clientseitige PWA** ohne eigenen Server.  
Alle Fahrten und der Gemini API-Key bleiben **ausschließlich lokal** im Browser (`localStorage`) auf dem Gerät des Benutzers.

## So funktioniert es
1. **Notizbuch fotografieren** (iPhone oder Android) – die App sendet das verkleinerte Foto direkt an die Google Gemini API (mit Fallback über `gemini-helium → gemini-4-hydrogen → gemini-3.8-flash → gemini-3.5-flash-lite`).
2. **Prüfen & Änderungs-Erkennung bei erneutem Scan:**
   * **NEU** – wird vorausgewählt und angelegt.
   * **GEÄNDERT** – z. B. neue Uhrzeit oder neuer Preis erkannt (`Zeit 09:30 → 10:30`).
   * **JETZT STORNIERT** – Fahrt war vorher aktiv und ist jetzt im Notizbuch durchgestrichen.
   * **UNVERÄNDERT** – bereits identisch gespeichert, standardmäßig abgewählt.
3. **In Kalender übernehmen (.ics):** Die `.ics`-Datei wird direkt im Browser erzeugt (inkl. stabiler `UID`, `SEQUENCE`, `STATUS:CANCELLED` und `Europe/Berlin` `VTIMEZONE`) und öffnet sofort den Kalender-Import auf iPhone/Android.
4. **Backup:** Im Tab **Einstellungen** lassen sich alle lokalen Fahrten als JSON sichern und wieder laden.

## Deployment (rein statisch, ohne Backend!)
Einfach den Ordner **[`public/`](public/)** auf einen kostenlosen statischen Hoster legen (z. B. **GitHub Pages**, **Cloudflare Pages** oder **Netlify**).
* Im Code stehen **keine API-Keys** und **keine Kundendaten**.
* Jeder Benutzer trägt seinen eigenen `GEMINI_API_KEY` einmalig im Tab **Einstellungen** ein (nur lokal gespeichert).
* **Auf dem iPhone installieren:** URL in Safari öffnen → *Teilen* → *Zum Home-Bildschirm*.
* **Auf Android installieren:** URL in Chrome öffnen → Menü (`⋮`) → *App installieren*.

## Lokal testen & Prompt mit den Testbildern auswerten
* **Browser-App lokal öffnen:** `npm start` → `http://localhost:3000` (dient einfach `public/` aus).
* **Stapel-Test für `test-bilder/`:** `GEMINI_API_KEY` in `.env` setzen → `npm run eval`.
* **Zentraler Prompt:** [`public/lib/prompt.js`](public/lib/prompt.js) (wird sowohl von der Browser-PWA als auch von `npm run eval` genutzt).

# Test- & Trainingsbilder

Lege deine ~20 Fotos vom Taxi-Notizbuch hier in diesen Ordner (`test-bilder/`).

Danach kannst du die Handschrifterkennung im Stapel testen:

```bash
npm run eval
```

Das Skript liest alle `.jpg`, `.jpeg`, `.png` und `.webp`-Dateien in diesem Ordner aus, schickt sie an die konfigurierte Vision-KI und speichert die erkannten Fahrten als JSON in `test-bilder/results/`.

Die Ergebnisse können wir nutzen, um den Prompt in `src/prompt.js` exakt auf dein Notizbuch-Layout, typische Abkürzungen und Handschrift anzupassen.

> Hinweis: Bilder in diesem Ordner sind über `.gitignore` ausgeschlossen, damit keine Kundendaten versehentlich in Git landen.

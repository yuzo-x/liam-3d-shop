# Liam · 3D-Druck Shop

Schul-Shop mit Barzahlung. Kein Login für Kunden, nur Name, Klasse und Anzahl.

## Starten (Node.js 18+ nötig, keine Abhängigkeiten)

```powershell
$env:ADMIN_PASSWORD = "dein-geheimes-passwort"
node server.js
```

- Shop: http://localhost:3000
- Admin: http://localhost:3000/admin (Passwort oben)

Ohne `ADMIN_PASSWORD` erzeugt der Server beim Start ein Zufallspasswort und zeigt es in der Konsole.

## Dateien

- `server.js` – Server, API, Passwort-Schutz, Upload
- `public/` – Shop (`index.html`), Admin (`admin.html`), Design (`style.css`)
- `data/db.json` – alle Angebote und Bestellungen (regelmäßig sichern!)
- `uploads/` – hochgeladene Fotos

## Kategorien ändern

In `server.js` die Liste `CATEGORIES` anpassen und den Server neu starten.

## Hinweise

- Bestellungen erscheinen im Admin-Tab. Solange der Tab offen ist, prüft er alle 8 Sekunden und zeigt neue Bestellungen an (Ton nach Klick auf „Ton aktivieren“).
- Damit Mitschüler von außen bestellen können, muss der Server im Netzwerk erreichbar sein (z. B. Hosting-Dienst oder Port-Weiterleitung). Das Passwort immer per Umgebungsvariable setzen, nie im Code.
- Die Admin-Anmeldung hält 12 Stunden. Nach 10 Fehlversuchen ist sie für 15 Minuten gesperrt.

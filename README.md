# Rezepte

Eine kleine, statische Rezept-Website. Jedes Rezept liegt als JSON-Datei im
Repo, ein Build-Script generiert daraus statisches HTML, das per GitHub
Actions auf GitHub Pages deployed wird. Jede Rezeptseite hat einen
"Zu Bring! hinzufügen"-Button, mit dem sich die Zutaten mit einem Tap in die
[Bring!](https://www.getbring.com/)-Einkaufsliste importieren lassen.

## Wie der Bring-Import funktioniert

Bring importiert Rezepte, indem der Bring-Server eine **öffentliche URL**
crawlt und dort [schema.org/Recipe](https://schema.org/Recipe)-Markup als
JSON-LD ausliest. Deshalb generiert `scripts/build.mjs` für jedes Rezept ein
`<script type="application/ld+json">` **zur Build-Zeit** direkt ins HTML –
nicht per Client-JavaScript. Der Bring-Server führt kein JavaScript aus, das
Markup muss also schon im ausgelieferten HTML stehen.

Der Button selbst verlinkt auf:

```
https://api.getbring.com/rest/bringrecipes/deeplink?url=<URL-encodete Seiten-URL>&source=web
```

Die URL wird per kleinem Inline-Script aus `window.location.href`
zusammengebaut, damit der Link unabhängig vom Hosting-Ort (Custom Domain,
`github.io`-Projektpfad, lokale Vorschau, …) immer auf die aktuell offene
Seite zeigt.

**Caveats:**

- Die Seite muss **öffentlich per HTTPS erreichbar** sein, damit der
  Bring-Server sie crawlen kann. Lokale Vorschauen (`localhost`) oder private
  Repos funktionieren dafür nicht.
- Am besten am **Handy mit installierter Bring-App** öffnen und auf den
  Button tippen – dann öffnet sich der Deeplink direkt in der App. Im
  Desktop-Browser landet man auf einer Bring-Weblink-Seite ohne App.
- Der Import liest nur, was im JSON-LD steht. Änderungen an einem Rezept
  werden erst nach dem nächsten Deploy für neue Imports sichtbar.

## Rezept hinzufügen

1. Neue Datei `recipes/<slug>.json` anlegen, z. B. `recipes/gyrospfanne.json`.
2. Felder ausfüllen (siehe bestehendes Beispiel):

   ```json
   {
     "slug": "mein-rezept",
     "title": "Titel",
     "description": "Kurzbeschreibung",
     "servings": 4,
     "prepMinutes": 15,
     "cookMinutes": 25,
     "category": "Hauptgericht",
     "cuisine": "Italienisch",
     "image": "",
     "ingredients": ["..."],
     "instructions": ["..."],
     "notes": "optional"
   }
   ```

3. Committen und auf `main` pushen. Der GitHub-Actions-Workflow baut die
   Seite automatisch neu und deployed sie auf GitHub Pages.

`slug` bestimmt den URL-Pfad (`/<slug>/`) und sollte deshalb URL-sicher sein
(Kleinbuchstaben, Bindestriche, keine Umlaute/Leerzeichen).

## Lokale Vorschau

Voraussetzung: Node.js (nur Node-Builtins, keine npm-Dependencies nötig).

```bash
npm run build   # baut nach dist/
npm run dev     # baut und startet einen lokalen Server auf http://localhost:4173
```

`dist/` wird nicht committed (siehe `.gitignore`) – es entsteht bei jedem
Build und beim Deploy frisch.

## Deployment

`.github/workflows/deploy.yml` baut bei jedem Push auf `main` die Seite und
deployed `dist/` via `actions/upload-pages-artifact` +
`actions/deploy-pages`. Damit das funktioniert, muss in den
Repo-Einstellungen unter **Settings → Pages → Source** auf **GitHub Actions**
gestellt sein.

## Struktur

```
recipes/*.json          Rezeptdaten (Quelle der Wahrheit)
scripts/build.mjs        Generiert dist/ aus recipes/*.json
scripts/serve.mjs        Statischer Server für die lokale Vorschau
.github/workflows/deploy.yml   CI/CD nach GitHub Pages
```

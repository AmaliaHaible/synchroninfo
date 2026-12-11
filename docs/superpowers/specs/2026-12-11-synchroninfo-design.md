# Synchroninfo – Design

Stand: 2026-12-11

## Zweck

Ein privates Desktop-Tool für eine Person, um deutsche Synchronsprecher wiederzuerkennen:
„Diese Stimme kenne ich – woher?“ Die Infos liegen verteilt auf Synchronkartei, aniSearch und
Spielestimmen; das Tool sammelt sie für die Werke, die der Nutzer hinzufügt, in einer lokalen
Datenbank und verknüpft sie mit dem, was der Nutzer selbst gesehen/gespielt hat und welche Rollen
er sicher kennt.

Erfolg: Sprecher aufrufen → sofort oben die Rollen sehen, die ich „im Ohr habe“ (z. B. Iron Man),
darunter alles Gesehene, darunter den Rest.

## Ziele

- Werke (Film, Serie, Spiel) per Suche hinzufügen; Besetzung automatisch aus den drei Quellen holen.
- Zusammengehörige Werke in **Kollektionen** gruppieren (z. B. Marvel), damit gleiche Rollen nur
  einmal auftauchen (ein „Iron Man“ für alle Filme).
- Werke als gesehen/gespielt markieren (pro Werk).
- Rollen als „kenne ich“ markieren; Hauptrollen kennzeichnen.
- Alles manuell ergänzen und korrigieren können, weil die Quellen lückenhaft sind.
- Einträge bei Bedarf aktualisieren (neue, noch unvollständige Serien).

## Nicht-Ziele (vorerst)

- Folgen-Infos (auch wenn Synchronkartei sie teils hat) – komplett ignorieren.
- Emby-Integration (später denkbar; TVDB-IDs erleichtern das).
- Sync zwischen Geräten / Laptop – bei Bedarf wird die DB-Datei manuell kopiert.
- Mehrbenutzer, Server, Mobile.
- Eigene Rollen-Seiten mit Bildern (später; Bild-URL von aniSearch wird aber schon gespeichert,
  wenn vorhanden).

## Anti-Ziele (wäre ein Fehlschlag, auch wenn es technisch läuft)

- Ein Aktualisieren überschreibt oder verliert manuelle Änderungen (Umbenennungen,
  Zusammenfassungen, Markierungen, manuelle Einträge).
- Zwei verschiedene Personen werden stillschweigend zu einem Sprecher zusammengeführt, ohne dass
  der Nutzer es sehen und rückgängig machen kann.
- Aggressives Scrapen, das die Quellseiten belastet.

## Rahmenbedingungen

- Läuft unter Windows (primär). Nur ein Nutzer, ein Rechner.
- Keine der drei Quellen hat eine API → HTML auslesen. Stand 2026-12-11 liefern alle drei Seiten
  ohne Captcha/Cloudflare per normalem HTTP-Request aus.
- TVDB v4 API: für private Projekte kostenlos, API-Key nötig.
- Quellen ändern ihr HTML gelegentlich → Parser pro Quelle austauschbar und gegen gespeicherte
  HTML-Beispiele getestet.

## Ansätze (betrachtet)

1. **Tauri 2 + TypeScript** – gewählt. Eine Sprache für Oberfläche und Logik; HTML wird im
   Webview mit `DOMParser` geparst; HTTP über das Tauri-HTTP-Plugin (kein CORS-Problem); SQLite
   über das Tauri-SQL-Plugin. Klein und schnell, praktisch kein Rust nötig.
2. Python + pywebview – beste Scraping-Bibliotheken, aber zwei Sprachen und mühsameres Packaging.
3. Electron – wie 1, nur schwerer; kein Vorteil.

Der Nutzer hat sich für Tauri entschieden.

## Datenquellen

| Zweck | Quelle | Anmerkung |
|---|---|---|
| Suche & Metadaten Filme/Serien | TVDB v4 API | deutsche + englische Titel, Jahr, Bild; Kollektionen/Listen als Gruppierungsvorschlag |
| Suche & Metadaten Spiele | Spielestimmen (WordPress-Suche) | Entscheidung des Nutzers (Paket B1): kein IGDB; Spiele werden direkt auf Spielestimmen gesucht, Jahr/Datum von der Spielseite. Spiele kommen manuell in Kollektionen. |
| Besetzung Filme/Serien | Synchronkartei | keine Hauptrollen-Kennzeichnung, nur Reihenfolge |
| Besetzung Anime (Serie/Film) | aniSearch | Haupt-/Nebenrolle vorhanden, Rollenbilder. Die aniSearch-Suche ist bot-geschützt und wird nicht genutzt; der Eintrag wird über Wikidata (TVDB-ID → aniSearch-ID) gefunden oder als URL eingefügt (siehe `2026-12-11-synchroninfo-paket-b1-design.md`). |
| Besetzung Spiele | Spielestimmen | Hauptrollen vorhanden |

### Werk einer Quelle zuordnen

Nach Auswahl eines Titels aus TVDB/IGDB sucht das Tool auf jeder passenden Quelle nach dem Titel
(deutsch und Originaltitel). *Entscheidung von Claude*: Gibt es genau einen Treffer mit passendem
Titel und Jahr, wird er automatisch übernommen; sonst zeigt das Tool die Kandidaten zur Auswahl.
Der Nutzer kann jederzeit eine Quell-URL direkt einfügen oder eine Zuordnung entfernen. Die
Zuordnung (Quelle + URL/ID) wird am Werk gespeichert und beim Aktualisieren wiederverwendet.

*Entscheidung von Claude*: Ein Werk kann **mehrere URLs pro Quelle** haben (aniSearch legt pro
Staffel eine eigene Seite an, TVDB/Synchronkartei führen eine Serie als ein Werk).

*Entscheidung von Claude*: Bei Filmen/Serien werden **immer Synchronkartei und aniSearch** gesucht
(TVDB markiert Anime nicht zuverlässig); keine Treffer auf einer Quelle sind normal. Hat ein Werk
Besetzungen aus mehreren Quellen, werden sie zusammengeführt: gleicher Sprecher + gleicher
normalisierter Rollenname → eine Besetzung mit mehreren Herkünften; Hauptrolle, wenn irgendeine
Quelle sie so markiert. Hat derselbe Sprecher im selben Werk je Quelle einen anderen Rollennamen
(z. B. „Layton, Hershel“ vs. „Professor Layton“), entsteht ein Vorschlag zum Zusammenführen.

### Höflichkeit

Gescrapte Seiten: höchstens etwa eine Anfrage pro Sekunde pro Quelle, sequentiell; sinnvoller
User-Agent. Ausnahme TVDB (offizielle API): höchstens 5 gleichzeitige Anfragen, bei HTTP 429 bis zu
3 Wiederholungen; Listen-Mitglieder werden in der DB zwischengespeichert (siehe
`2026-12-11-synchroninfo-feedback-1-design.md`).
Rohes HTML muss nicht dauerhaft gespeichert werden.

## Datenmodell (konzeptionell)

- **Werk**: Typ (Film/Serie/Spiel), Titel (de), Originaltitel, Jahr, Bild, TVDB-/IGDB-ID (optional),
  gesehen/gespielt (ja/nein), Quell-Zuordnungen, manuell angelegt (ja/nein).
- **Kollektion**: Name, 0..n externe Referenzen (TVDB-Listen, IGDB-Franchises – z. B. Layton als
  Spiel-Franchise und TVDB-Liste zugleich). *Entscheidung von Claude*: Ein Werk gehört zu
  höchstens einer Kollektion (sonst ist „Rollen innerhalb einer Kollektion zusammenfassen“
  mehrdeutig). Werke ohne Kollektion bilden faktisch ihre eigene.
- **Sprecher**: Name, Verweise auf seine Seiten bei den Quellen (je Quelle 0..n).
- **Rolle** (Figur): gehört zu einer Kollektion (bzw. zu einem einzelnen Werk ohne Kollektion);
  Name, optional Bild-URL.
- **„Kenne ich“**: *Entscheidung von Claude*: pro **Rolle + Sprecher**, nicht pro Rolle allein –
  wird eine Figur von mehreren Sprechern gesprochen (Umbesetzung, jung/alt), soll nur die Stimme,
  die ich im Ohr habe, als bekannt gelten.
- **Besetzung**: Werk × Rolle × Sprecher, Hauptrolle (ja/nein), Reihenfolge, Herkunft (welche
  Quelle oder manuell).
- **Umbenennungsregel**: innerhalb einer Kollektion „Quellname → Rolle“, z. B. „Hershel Layton“ →
  „Professor Layton“. Sie wird bei jedem Import/Aktualisieren angewendet.
- **Manuelle Overrides**: z. B. Hauptrolle von Hand gesetzt/entfernt.

## Regeln für das Zusammenführen

- **Werke → Kollektion**: automatisch, wenn eine TVDB-/IGDB-Kollektion des Werks schon als
  Referenz an einer lokalen Kollektion hängt. *Entscheidung von Claude*: Liefert TVDB/IGDB mehrere
  Listen/Franchises (z. B. „Iron Man Collection“ und „Marvel Cinematic Universe“) und keine passt
  zu einer lokalen Kollektion, fragt der Import-Dialog, welche verwendet werden soll (oder keine);
  die gewählte wird angelegt und referenziert. Sonst nur **Vorschläge**, basierend auf ähnlichen Titeln (gemeinsames
  Wort wie „Layton“) und gemeinsamen Sprechern, besonders in Hauptrollen. Beispiel: „Katrielle
  Layton“ (Anime) und der „Professor Layton“-Film, Mario Hassert in einer Hauptrolle bei beiden.
- **Rollen**: automatisch nur innerhalb einer Kollektion und nur bei gleichem Namen (nach
  Anwendung der Umbenennungsregeln, Groß-/Kleinschreibung und Leerzeichen normalisiert). Alles
  andere führt der Nutzer manuell zusammen, durch Umbenennen oder Zusammenführen, was intern eine
  Umbenennungsregel erzeugt.
- **Sprecher über Quellen hinweg**: *Entscheidung von Claude*: automatisch zusammenführen bei exakt
  gleichem normalisierten Namen; ähnliche Namen erscheinen als Vorschlag. Der Nutzer kann
  zusammengeführte Sprecher wieder trennen und Sprecher manuell zusammenführen.

## Synchronfassungen

Synchronkartei listet bei manchen Werken mehrere deutsche Fassungen (z. B. Kino-Synchro und
DVD-Neusynchro) mit unterschiedlicher Besetzung. Entscheidung des Nutzers:

- Alle Fassungen werden importiert; jede Besetzung trägt die Fassung als Beschriftung.
  (Recherche 2026-12-11: Synchronkartei führt jede Fassung als eigene Seite mit Feld
  „Version: Synchro (1977)“ – eine Fassung ist also eine weitere Quell-Zuordnung des Werks mit
  Beschriftung.)
- Auf der Werk-Seite kann optional „meine Fassung“ gewählt werden.
- Ist eine Fassung gewählt, zählen auf der Sprecher-Seite nur deren Sprecher unter „Gesehen“; die
  Sprecher der anderen Fassungen erscheinen unter „Alle anderen“. Ohne Wahl zählen alle Fassungen
  als gesehen.
- Die Wahl bleibt beim Aktualisieren erhalten (Fassung wird über ihren Titel/Bezeichner auf der
  Quellseite wiedererkannt).

## Hauptrollen

- Von aniSearch und Spielestimmen übernehmen.
- Synchronkartei: zunächst nicht automatisch ableiten; Nutzer markiert manuell. (Ein späterer
  Vorschlag „die ersten N Rollen“ ist denkbar, aber nicht Teil der ersten Version.)
- Manuelle Markierung hat immer Vorrang vor der Quelle.

## Aktualisieren

Pro Werk über einen Knopf „Aktualisieren“. Besetzungsdaten aus den Quellen werden neu geholt und
ersetzen die bisherigen *Quell*-Einträge dieses Werks. Erhalten bleiben: manuelle Besetzungen,
Umbenennungsregeln, Zusammenführungen, „kenne ich“, gesehen, Hauptrollen-Overrides.
*Entscheidung von Claude*: Auch Korrekturen an gescrapten Einträgen überleben – ein gescrapter
Eintrag kann ausgeblendet oder korrigiert werden (z. B. falscher Sprecher); das wird als Override
gespeichert, das am Rohtupel (Quelle, Rollenname, Sprechername) hängt und nach jedem Import neu
angewendet wird. Ausgeblendete Einträge sind auf der Werk-Seite einsehbar und wiederherstellbar.
*Entscheidung von Claude*: Rollen und Sprecher, die danach keine Besetzung mehr haben und keine
Nutzerdaten tragen, werden aufgeräumt.

## Oberfläche (Seiten)

1. **Suche** (Startseite): ein Suchfeld über Sprecher, Rollen, Werke und Kollektionen in der lokalen
   DB; findet auch Wortteile, ignoriert Groß-/Kleinschreibung und Akzente. Ohne Suchbegriff zeigt
   sie die Liste aller Werke (neueste zuerst, Filter nach Typ).
2. **Werk hinzufügen**: eine gemeinsame TVDB-Suche für Filme und Serien (Spiele: direkt über
   Spielestimmen, Paket B), Ergebnis auswählen → Quell-Zuordnung (automatisch oder Auswahl) →
   Kollektion (keine/bestehende/TVDB-Liste/neu) und „Gesehen“ (standardmäßig an) → Import.
   Alternativ „manuell anlegen“.
3. **Werk-Seite**: Metadaten, gesehen-Schalter, Quell-Zuordnungen (ändern, URL einfügen),
   Aktualisieren, Besetzungsliste (Hauptrollen oben/hervorgehoben), Besetzung manuell
   hinzufügen/bearbeiten, Kollektion zuweisen.
4. **Kollektions-Seite**: Werke der Kollektion (hinzufügen/entfernen, als gesehen markieren),
   Hinweis, was automatisch gefunden wurde und was fehlt (z. B. TVDB-Kollektion enthält Werke, die
   noch nicht importiert sind, oder Werke ohne Quell-Zuordnung), Rollen der Kollektion
   (umbenennen, zusammenführen, „kenne ich“).
5. **Sprecher-Seite** in drei Abschnitten:
   1. **Bekannte Rollen**: als „kenne ich“ markierte Rollen (z. B. Iron Man, Professor Layton).
   2. **Gesehen/gespielt**: Werke, die als gesehen markiert sind, gruppiert nach Typ
      (Filme / Serien / Spiele), jeweils mit der Rolle.
   3. **Alle anderen**: restliche Werke, ebenso nach Typ gruppiert.
   Innerhalb einer Kollektion erscheint eine Rolle einmal, mit den zugehörigen Werken.
   Gezeigt wird nur, was in der lokalen DB ist.
6. **Vorschläge**: offene Vorschläge (Rollen mit abweichenden Namen, Sprecher-Dubletten, Kollektionen) annehmen/ablehnen; Regeln in `2026-12-11-synchroninfo-paket-b2-design.md`. Auf der Werk-Seite lässt sich zudem der Sprecher einer Besetzungszeile korrigieren.
7. **Einstellungen**: TVDB-API-Key, IGDB-Client-ID/Secret, Speicherort der DB.

```
Sprecher: Tobias Meister
── Bekannte Rollen ─────────────────────
  Iron Man (Marvel) – 9 Filme  [Hauptrolle]
── Gesehen ─────────────────────────────
  Filme:  Iron Man (2008), Avengers (2012) …
── Alle anderen ────────────────────────
  Filme:  Nebenfilm X (2015) – „Detective Y“
  Serien: …
```

## Visuelles Design

Erstmal schlicht, angelehnt an die Optik von Synchronkartei: textlastig, kompakte Listen und
Tabellen, wenig Dekoration. Eigene Mockups folgen bei Bedarf später.

Arbeitsweise: UI-/Design-Aufgaben werden von Gemini 4 Neon umgesetzt oder zumindest von Gemini 4
Neon überprüft (Wunsch des Nutzers).

## Technik

- Tauri 2, Frontend in TypeScript. *Entscheidung von Claude*: Svelte (SvelteKit mit statischem
  Adapter) als UI-Framework.
- SQLite über `tauri-plugin-sql`, mit versionierten Migrationen. Suche über normalisierte
  Suchspalten mit `LIKE '%…%'` (findet auch Wortteile; für eine Person schnell genug).
- HTTP über `tauri-plugin-http`; HTML-Parsing per `DOMParser` im Webview.
- Pro Quelle ein Modul mit klarer Schnittstelle (Suche nach Titel → Kandidaten; Werkseite →
  Besetzungsliste mit Rolle, Sprecher, Sprecher-URL, Hauptrolle, Bild).
- API-Keys lokal in den Einstellungen (keine Secrets im Repo).
- Tests: Parser gegen gespeicherte HTML-Fixtures; Zusammenführ-Logik mit Unit-Tests.

## Dem Builder überlassen

Konkretes Schema und Migrationen, Komponentenaufbau, Styling, Fehlerdarstellung beim Scrapen,
Normalisierungsdetails für Namen, wie Kandidaten angezeigt werden, Ladeindikatoren.

# Synchroninfo – Paket B1: aniSearch, Spielestimmen, Spiele, Mehrquellen

Ergänzt `2026-12-11-synchroninfo-design.md` und `2026-12-11-synchroninfo-feedback-1-design.md`.
Wo sich die Dokumente widersprechen, gilt dieses.

## Warum

Anime-Besetzungen stehen oft nur (oder vollständiger, mit Haupt-/Nebenrolle und Bildern) auf
aniSearch; Spiele-Besetzungen nur auf Spielestimmen. Erst mit beiden Quellen beantwortet das Tool
„woher kenne ich die Stimme?“ auch für Anime und Spiele. Paket B2 (Vorschläge-Seite, Sprecher
eines gescrapten Eintrags korrigieren) folgt danach.

## Ziele

1. **aniSearch** als Quelle für Filme und Serien: Besetzung (nur deutsche Synchro), Haupt-/
   Nebenrolle, Rollenbild.
2. **Spielestimmen** als Quelle für Spiele: Suche, Besetzung, Haupt-/Nebenrolle.
3. **Spiele hinzufügen** über die Spielestimmen-Suche (kein IGDB – Entscheidung des Nutzers).
4. **Mehrere Quellen pro Werk zusammenführen**: gleicher Sprecher + gleiche Rolle → eine Zeile.
5. Quell-URLs von aniSearch und Spielestimmen lassen sich auf der Werk-Seite einfügen.

## Nicht-Ziele

- Vorschläge-Seite, Rollen-Namensabweichungen zwischen Quellen als Vorschlag, Sprecher-Dubletten
  als Vorschlag, Sprecher eines gescrapten Eintrags korrigieren (alles B2).
- Rollen-Seiten mit Bildern (Bild-URL wird nur gespeichert, wie bisher geplant).
- Episoden, Emby, IGDB, Kollektionsvorschläge für Spiele (Spiele kommen manuell in Kollektionen).

## Anti-Ziele

- **Keine Umgehung von Bot-Schutz.** Die aniSearch-Suche ist absichtlich nur nach einem echten
  Klick im Browser nutzbar; das Tool ruft sie nicht auf und ahmt sie nicht nach.
- Aktualisieren verliert nie manuelle Änderungen; Sprecher werden nie stillschweigend falsch
  zusammengeführt (gleiche Regeln wie bisher).
- Höflichkeit: gescrapte Seiten höchstens 1 Anfrage/s pro Host, sequentiell.

## Ansätze für das Finden des aniSearch-Eintrags (betrachtet)

1. **Wikidata + URL einfügen** – *gewählt vom Nutzer*. Wikidata verknüpft TVDB-IDs mit
   aniSearch-IDs (Eigenschaften `P4835` TheTVDB series ID, `P12196` TheTVDB movie ID, `P12477`
   aniSearch anime ID; ca. 6 150 Anime mit aniSearch-ID). Live geprüft: Evangelion (TVDB-Serie
   70350 → 345), Detektei Layton (343054 → 12883), Oshi no Ko (421069 → 17452), Layton-Film
   (TVDB-Film 11895 → 5316). Fallback: Knopf „Bei aniSearch suchen“ öffnet die Suche im
   Standardbrowser, der Nutzer fügt die URL ein.
2. Suchfenster in der App: bequemer ohne Wikidata-Treffer, aber aufwendiger und fragiler.
3. Nur URL einfügen: keine Automatik.

## Recherche (2026-12-11)

### aniSearch
- robots.txt erlaubt `/anime/`. Kein Cloudflare, keine Cookies nötig.
- `/anime/<id>` leitet per 301 auf `/anime/<id>,<slug>` um. Besetzung: `/anime/<id>/seiyuu`
  (eine Anfrage pro Eintrag, Titel/Jahr auf derselben Seite). Die Seite setzt
  `<base href="https://www.anisearch.de">`; relative Links selbst auflösen.
- Titel `h1#htitle` (Jahr in `span.release_year`), Originaltitel `p[role=doc-subtitle] .subheader`,
  Typ `#information .type` („TV-Serie, 50 (~24 min)“ / „Film, 1“), `link[rel=canonical]`.
- Abschnitte `section[id^=seiyuu]`: `seiyuu1` Hauptcharakter (= Hauptrolle), `seiyuu2`
  Nebencharakter, `seiyuu3` Komparse, `seiyuu4` Organisation, `seiyuu5` Sonstiges, `seiyuu50`
  Unbekannt; jeder kann fehlen.
- Zeilen `table.fseiyuu tbody tr`; nur Zeilen mit `.seiyuuItem.seiyuu_de` zählen (Filme listen
  bis zu sechs Sprachen). Deutscher Rollenname = Text vor `<br>` in `.seiyuu_de` (Episoden-Hinweis
  `<span class="f10g wordwrap">(Ep 7,18)</span>` entfernen). Sprecher `a[href^="person/"]`;
  Nachname steht in GROSSBUCHSTABEN („Corinna DORENKAMP“) → in normale Schreibweise bringen
  („Corinna Dorenkamp“; Bindestriche/Namensteile einzeln). Bild: `th a.thumb img` (oft leer).
- Jede Staffel/jeder Film ist ein eigener Eintrag; `/anime/<id>/relations` listet verwandte
  Einträge.
- Beispiele im Scratch-Verzeichnis der Sitzung (`as-seiyuu.html`, `as-seiyuu-film.html`,
  `as-relations.html`, `as-anime.html`); der Builder legt eigene Fixtures in
  `tests/fixtures/anisearch/` an (Ausschnitte genügen).

### Spielestimmen
- WordPress; robots.txt erlaubt alles Relevante. Kein Bot-Schutz.
- Suche: `GET https://spielestimmen.de/wp-json/wp/v2/spiele?search=<q>&per_page=20&_fields=id,title,link,slug`
  → JSON mit `title.rendered` (HTML-Entities dekodieren) und `link`. Kein Jahr (außer im Titel
  von Remakes, z. B. „… (2026)“).
- Spielseite (eine Anfrage): `.elementor-shortcode` mit `h2` „Hauptrollen“ bzw. „Nebenrollen“,
  jeweils gefolgt von einer `table` (Spalten Rolle | Person; Person als
  `a[href*="/personen/"]`). Optional `h3` „Weitere Rollen“ + `div.list a` (Sprecher ohne
  Rollenname). Keine Rollenbilder.
- Titel: erstes `h1.elementor-heading-title`; Originaltitel: `.game-title +
  .elementor-widget-text-editor`; Erstveröffentlichung: Text-Editor-Widget mit
  `<b>Erstveröffentlichung:</b><br>26. Oktober 2012`.

## Entscheidungen

### Quellen-Adapter
- Neue Adapter `anisearch` (Arten `film`, `serie`) und `spielestimmen` (Art `spiel`) mit dem
  bestehenden `SourceAdapter`-Vertrag; `fetchWork` liefert zusätzlich (optional)
  `releaseDate` und `originalTitle`, damit Spiele Jahr/Datum bekommen.
- aniSearch-Adapter hat keine Titelsuche (`search` liefert nie Treffer). Stattdessen eine
  optionale Adapter-Methode zum Nachschlagen über die TVDB-Identität (Wikidata). *Dem Builder
  überlassen*: genaue Form (eigene Methode am Adapter oder eigenes Modul, das `prepareAdd`
  zusätzlich aufruft).
- **aniSearch-Kandidaten beim Hinzufügen**: Wikidata-Treffer → dieser Eintrag ist automatisch
  gewählt. *Entscheidung von Claude*: verwandte Einträge (`/relations`) werden als weitere
  Kandidaten angeboten, aber nur solche vom gleichen Typ (Serie ↔ TV-Serie/Web/OVA, Film ↔
  Film) und nicht automatisch gewählt; der Nutzer hakt weitere Staffeln an. Kein
  Wikidata-Treffer ist normal (kein Anime) und kein Fehler; dann zeigt der Dialog nur „Bei
  aniSearch suchen“ (öffnet `https://www.anisearch.de/anime/index?text=<Titel>` im
  Standardbrowser) und ein URL-Feld.
- Wikidata-Abfrage über den SPARQL-Endpunkt `https://query.wikidata.org/sparql` mit dem
  höflichen Fetcher (1 Anfrage/s), eigener User-Agent wie bisher. Ausfall von Wikidata ist wie
  ein ausgefallener Quell-Kandidat: Fehler sichtbar, Hinzufügen geht weiter.
- **URL einfügen** (Werk-Seite und Hinzufügen-Dialog) akzeptiert jetzt auch
  `https://www.anisearch.de/anime/<id>[,<slug>][/…]` (normalisiert auf
  `https://www.anisearch.de/anime/<id>`) und `https://spielestimmen.de/spiele/<slug>/`
  (normalisiert mit Schrägstrich am Ende). Die Art muss passen: aniSearch nur bei Film/Serie,
  Spielestimmen nur bei Spielen.
- Sprecher-URLs (`speaker_ref`): aniSearch `https://www.anisearch.de/person/<id>,<slug>` →
  normalisiert auf `https://www.anisearch.de/person/<id>`; Spielestimmen
  `https://spielestimmen.de/personen/<slug>/`.

- *Entscheidung von Claude*: **Alle aniSearch-Abschnitte** mit deutscher Besetzung werden
  importiert (auch Komparse, Organisation, Sonstiges, Unbekannt) – gerade Nebenrollen beantworten
  oft „woher kenne ich die Stimme?“. Hauptrolle nur aus `seiyuu1`, alle anderen Nebenrolle.
- *Entscheidung von Claude*: Spielestimmen „Weitere Rollen“ (Sprecher ohne Rollenname) werden
  mit dem Rollennamen „Weitere Rollen“ importiert, Nebenrolle. Innerhalb eines Scopes landen sie
  dadurch in einer gemeinsamen Rolle mit mehreren Sprechern – gewollt.
- *Entscheidung von Claude*: **aniSearch-Typ → Art**: „Film“ → `film`, alles andere (TV-Serie,
  Web, OVA, Special, TV-Special, Bonus …) → `serie`. Gilt für Kandidatenfilter und URL-Prüfung.
- *Entscheidung von Claude*: Eine eingefügte aniSearch-URL wird vor dem Anlegen der Zuordnung
  einmal abgerufen; passt die Art nicht zum Werk, wird sie wie bei Synchronkartei abgelehnt.
- *Entscheidung von Claude*: **Bestehende Werke** (Film/Serie mit TVDB-ID, ohne
  aniSearch-Zuordnung) bekommen auf der Werk-Seite die Aktion „Auf aniSearch finden“: gleiche
  Wikidata-Nachschlage wie beim Hinzufügen, Kandidaten zum Anhaken, dann Zuordnung + Import. Ohne
  Treffer: „Bei aniSearch suchen“ (Browser) + URL-Feld. Damit lassen sich die schon vorhandenen
  Anime (Evangelion, Oshi no Ko, Detektei Layton, Layton-Film) nachrüsten.
- *Entscheidung von Claude*: **Seitentitel je Zuordnung**: Migration 4 ergänzt
  `source_mapping.title` (nullable), beim Import mit dem Seitentitel gefüllt. Die Quellenliste
  zeigt ihn, damit mehrere aniSearch-Staffeln unterscheidbar sind. Das ist keine Fassung.
- *Entscheidung von Claude*: aniSearch schreibt nichts ans Werk (Titel/Jahr/Datum kommen von
  TVDB); nur Spielestimmen füllt leere Felder bei Spielen.

### Spiele hinzufügen
- Auf `/hinzufuegen` ein Umschalter „Film / Serie“ (TVDB, wie bisher) ↔ „Spiel“
  (Spielestimmen-Suche). *Entscheidung von Claude*: ein Umschalter statt einer gemeinsamen Suche,
  weil die Quellen verschieden sind und die Spielestimmen-Suche ohne TVDB-Key funktioniert.
- Treffer auswählen → Dialog mit Kollektion (keine/bestehende/neu) und „Gespielt“ (Standard an)
  → Werk Typ `spiel` anlegen, Spielestimmen-Zuordnung anlegen, importieren. Titel aus der Suche;
  Jahr, Erscheinungsdatum und Originaltitel aus der Spielseite (beim Import, nur wenn am Werk
  noch leer – nie überschreiben).
- Duplikat-Schutz: gibt es schon ein Werk mit dieser Spielestimmen-URL, öffnet das Tool dieses
  Werk statt ein zweites anzulegen.
- Manuell angelegte Spiele bekommen die Spielestimmen-URL wie bisher über „URL einfügen“.
- Beim Wort „gesehen“ zeigt die Oberfläche für Spiele „gespielt“ (gleiches Feld `seen`).

### Mehrere Quellen pro Werk
- Gespeichert wird weiter pro Quelle (je Zuordnung eigene Credits; Overrides hängen an
  Quelle + Rohtupel). Das Zusammenführen passiert in der **Anzeige**: Credits desselben Werks mit
  gleicher Rolle (Charakter-ID) und gleichem Sprecher (Sprecher-ID) bilden eine Zeile mit allen
  Herkünften (z. B. „Synchronkartei, aniSearch“).
- Hauptrolle einer Zeile: ja, wenn irgendein zugrunde liegender Credit Hauptrolle ist (manuelle
  Overrides wie bisher vorrangig). „Hauptrolle umschalten“, „ausblenden“ und „einblenden“ wirken
  auf alle Credits der Zeile – technisch ein Override je unterschiedlichem (Quelle, Rohrolle,
  Rohsprecher) der Zeile. Herkünfte werden ohne Dubletten angezeigt (mehrere aniSearch-Staffeln →
  einmal „aniSearch“).
- Rollenbild: das erste vorhandene (aniSearch) wird am Charakter gespeichert, wie bisher geplant.
- Sprecher über Quellen hinweg werden wie bisher über den exakt gleichen normalisierten Namen
  zusammengeführt (normName faltet Groß-/Kleinschreibung, Akzente, ß→ss). Deshalb ist die
  Namens-Normalschreibweise der aniSearch-Namen wichtig für die Anzeige, nicht für das Matching.
- **Fassungen**: Der Fassungs-Mechanismus gilt nur für Synchronkartei. *Entscheidung von
  Claude*: „mehrere Fassungen“ heißt „mindestens zwei Synchronkartei-Zuordnungen“;
  aniSearch-Staffeln oder eine zusätzliche Spielestimmen-/aniSearch-Zuordnung zählen nicht als
  Fassung. Credits aus aniSearch/Spielestimmen haben keine Fassung und zählen für „gesehen“
  immer (auch wenn „meine Fassung“ gewählt ist).
- Rollen mit verschiedenen Namen je Quelle (aniSearch „Ernest Drowrig“ vs. Synchronkartei
  „Ernest“) bleiben in B1 zwei Zeilen; zusammenführen per Umbenennen wie bisher. Der Vorschlag
  dazu kommt in B2.

### Aktualisieren
- Unverändert pro Zuordnung. Eine aniSearch-Seite ohne deutsche Besetzung, obwohl vorher
  Credits da waren, gilt wie bei Synchronkartei als Fehler (leerer Import löscht nichts).
  Eine aniSearch-Seite, die von Anfang an keine deutsche Besetzung hat, ist kein Fehler,
  sondern ein Hinweis „keine deutsche Synchro auf aniSearch“.

## Rahmenbedingungen

- Stack/Architektur wie bisher (keine SQL in Komponenten, Schreibzugriffe über `serialize`,
  positionale `?`, keine Transaktionen, Migrationen mit `IF NOT EXISTS`).
- Parser mit `DOMParser`, getestet gegen gespeicherte HTML-Ausschnitte (Fixtures).
- UI-Arbeit macht Gemini Neon; Claude prüft.

## Dem Builder überlassen

- Form der Wikidata-Nachschlage-Schnittstelle und wie `prepareAdd` sie aufruft.
- Darstellung der Herkünfte in der zusammengeführten Zeile (Text oder kleine Badges).
- Welche Relationstypen von aniSearch als „verwandte Staffeln“ gelten (aus `as-relations.html`
  ableiten).

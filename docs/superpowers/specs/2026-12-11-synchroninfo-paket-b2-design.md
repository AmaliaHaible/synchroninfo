# Synchroninfo – Paket B2: Vorschläge und Sprecher-Korrektur

Ergänzt die bisherigen Specs (`…-design.md`, `…-feedback-1-design.md`, `…-paket-b1-design.md`).

## Warum

Mit mehreren Quellen entstehen Doppelungen, die das Tool nicht still zusammenführen darf
(Anti-Ziel): Rollen mit verschiedenen Namen je Quelle, fast gleich geschriebene Sprecher, Werke,
die in eine Kollektion gehören. B2 schlägt sie vor; der Nutzer entscheidet mit einem Klick.
Außerdem lässt sich der Sprecher eines gescrapten Eintrags korrigieren (bisher nur im Backend).

## Ziele

1. Seite **„Vorschläge“** (`/vorschlaege`, Link in der Kopfleiste mit Anzahl offener Vorschläge)
   mit drei Arten, je „Übernehmen“ und „Ablehnen“, und dem Grund des Vorschlags.
2. **Sprecher korrigieren** auf der Werk-Seite: pro Besetzungszeile vorhandenen Sprecher wählen
   oder neuen Namen eingeben; „Zurücksetzen“ stellt den Quellwert wieder her.

## Nicht-Ziele

Automatisches Zusammenführen; Rollen-Seiten mit Bildern; Emby; Episoden.

## Anti-Ziele

- Nichts wird ohne Klick zusammengeführt. Abgelehnte Vorschläge kommen nicht wieder.
- Aktualisieren verliert keine Korrektur (Sprecher-Korrektur ist ein Override am Rohtupel, wie
  Ausblenden/Hauptrolle).

## Ansatz (Entscheidung von Claude, vom Nutzer bestätigt)

Vorschläge werden beim Öffnen der Seite **neu berechnet** (nichts Gespeichertes kann veralten);
gespeichert werden nur Ablehnungen in einer neuen Tabelle (Migration 5:
`dismissed_suggestion(kind, key, PRIMARY KEY(kind, key))`). Jeder Vorschlag hat einen stabilen
Schlüssel aus den beteiligten IDs.

## Vorschlagsarten

### 1. Rollen zusammenführen (`kind = 'role'`, Schlüssel `<kleinere charId>-<größere charId>`)
- **Im selben Werk**: derselbe Sprecher spricht dort zwei verschiedene Rollen (sichtbare Credits),
  deren Credits aus verschiedenen Quellen stammen (keine Quelle hat beide Rollen) **und** deren
  normalisierte Namen ein gemeinsames Wort (≥ 3 Buchstaben, kein Füllwort) haben **oder** der
  Sprecher hat in diesem Werk je Quelle genau eine Rolle. Beispiel: SK „Ernest“ + aniSearch
  „Ernest Drowrig“.
- **In derselben Kollektion**: derselbe Sprecher, zwei verschiedene Rollen des Kollektions-Scopes
  mit gemeinsamem Wort (≥ 3 Buchstaben, kein Füllwort). Beispiel: „Hershel Layton“ /
  „Professor Layton“ (Mario Hassert).
- Ziel: der längere Name (bei Gleichstand der mit mehr Credits); im Dialog änderbar. Übernehmen =
  `renameCharacter(quelle, zielname)` (erzeugt wie bisher die Umbenennungsregel).

### 2. Sprecher-Dubletten (`kind = 'speaker'`, Schlüssel `<kleinere id>-<größere id>`)
- Normalisierte Namen (normName) gleich bis auf die **Reihenfolge der Namensteile**, oder
  **Editierabstand 1** (bei Namen ab 8 Zeichen) bzw. **≤ 2** (ab 14 Zeichen). Exakt gleiche
  normalisierte Namen kommen nur vor, wenn die Quelle sie als verschiedene Personen führt
  (gleiche Quelle, andere URL) – auch diese werden vorgeschlagen, mit Hinweis.
- Grund zeigt Rollenanzahl und Quellen beider Sprecher. Übernehmen = `mergeSpeakers(behalten,
  zusammenführen)`; behalten wird der mit mehr Credits (im Dialog umschaltbar). Trennen bleibt
  wie bisher über die Sprecher-Seite möglich.
- Leistung: muss bei 5 000 Sprechern unter 1 s bleiben (Vorauswahl der Paare z. B. nach Länge und
  Anfangsbuchstaben/Wortmenge statt aller Paare).

### 3. Kollektionen (`kind = 'collection'`)
- Nur für Werke **ohne** Kollektion. Kandidaten: bestehende Kollektionen und andere Werke ohne
  Kollektion.
- Signale: gemeinsames Titelwort (normTitle-Wörter ≥ 4 Buchstaben, kein Füllwort wie „der“,
  „the“, „und“, „staffel“, „season“, „film“, „movie“) und gemeinsame Sprecher (verschiedene
  Sprecher mit sichtbaren Credits in beiden; Hauptrollen gesondert gezählt).
- Bedingung: **≥ 2 gemeinsame Sprecher** oder **gemeinsames Wort + ≥ 1 gemeinsamer Sprecher**.
- Schlüssel: `w<id>-c<id>` (zu Kollektion) bzw. `w<kleinere>-w<größere>` (neue Kollektion).
  Übernehmen: `setWorkCollection` bzw. `createCollection(name)` + beide Werke zuordnen; Name
  vorbelegt mit dem gemeinsamen Wort in Originalschreibweise, sonst dem kürzeren Titel; änderbar.
- Grund z. B. „gemeinsames Wort ‚Layton‘ · gemeinsame Sprecher: Mario Hassert (Hauptrolle),
  Sophia Längert“.

## Sprecher korrigieren
- Neue Funktion für ganze Zeilen (wie `setRowHidden`): Override `speaker_id` je Rohtupel der
  Zeile; manuelle Credits direkt. `null` = zurück zum Quellwert.
- Neuer Name: Sprecher über die bestehende Namensauflösung (`resolveSpeaker`, Quelle
  `manual`) – ein vorhandener Sprecher gleichen Namens wird verwendet.
- UI: Aktion „Sprecher korrigieren“ (Icon) je Zeile → Eingabefeld mit Suche über vorhandene
  Sprecher (`searchAll` mit Art `speaker`); Zeilen mit Korrektur zeigen sie an
  („korrigiert, Quelle: <Name>“) und bieten „Zurücksetzen“.

## Rahmenbedingungen
Wie bisher (keine SQL in Komponenten, `serialize`, positionale `?`, keine Transaktionen,
Migration über `PRAGMA user_version`). UI macht Gemini Neon; Claude prüft.

## Dem Builder überlassen
Genaue Füllwortliste, Darstellung der Vorschläge, Paar-Vorauswahl für den Editierabstand.

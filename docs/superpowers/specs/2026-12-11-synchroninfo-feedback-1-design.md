# Synchroninfo – Feedback-Runde 1 (Paket A)

Ergänzt `2026-12-11-synchroninfo-design.md`. Wo sich beide widersprechen, gilt dieses Dokument.

## Warum

Der Nutzer hat Teil 1 ausprobiert. Die Grundfunktion trägt, aber im Alltag stören: eine
Funktion, die scheinbar nicht lädt, zu viel Text in den Tabellen, eine leere Startseite und
fehlende Bequemlichkeit beim Hinzufügen. Paket A behebt das. Paket B (aniSearch, Spiele über
Spielestimmen, Mehrquellen-Zusammenführung) folgt danach mit eigenem Design.

## Ziele

1. **„Noch nicht importiert“ lädt spürbar schnell** (Bug). Ursache, live verifiziert: die
   MCU-Liste (TVDB-Liste 4) hat 87 Einträge; pro Eintrag eine Anfrage bei 1 Anfrage/s ≈ 90 s,
   und erst am Ende erscheint etwas. Die API-Antworten haben die erwartete Form.
2. **Hinzufügen**: eine gemeinsame Suche für Filme und Serien (kein Film/Serie-Umschalter);
   „Gesehen“ standardmäßig an; Option „Neue Kollektion erstellen“.
3. **Werk-Seite kompakter**: Aktionen als Icons statt Text-Buttons; Fassungen nur ausführlich,
   wenn es mehr als eine gibt.
4. **Startseite**: unter dem Suchfeld die Liste aller hinzugefügten Werke.
5. **Kollektion**: Werke sortierbar nach Titel und Erscheinungsdatum; bei Rollen mit mehreren
   Sprechern die Werke dem jeweiligen Sprecher zuordnen.

## Nicht-Ziele

- Alles aus Paket B (aniSearch, Spiele, Spielestimmen, Mehrquellen).
- Episoden, Emby, Rollen-Seiten mit Bildern.
- Ein neues visuelles Design. Der schlichte Synchronkartei-Stil bleibt.

## Anti-Ziele

- Wie bisher: Aktualisieren und Kollektionswechsel verlieren nie manuelle Änderungen;
  Sprecher werden nie stillschweigend zusammengeführt.
- Icons dürfen die Bedienung nicht rätselhaft machen. Jedes Icon hat einen Tooltip und ein
  `aria-label`, und der Zustand („kenne ich“ an/aus, ausgeblendet) ist ohne Hovern erkennbar.
- Die Höflichkeit gegenüber gescrapten Seiten (Synchronkartei usw.) bleibt unverändert.

## Ansätze für den Bug (betrachtet)

1. **TVDB schneller und Ergebnis speichern** – *gewählt vom Nutzer*. TVDB ist eine offizielle
   API mit großzügigen Limits; die 1-Anfrage/s-Regel war für gescrapte Seiten gedacht. Etwa 5
   parallele Anfragen, Einträge erscheinen nach und nach mit Fortschritt, Ergebnis wird in der DB
   gespeichert → erster Abruf ca. 10–15 s, danach sofort.
2. Limit behalten, nur Fortschritt zeigen: jedes Mal ca. 90 s.
3. Nur schneller, nichts speichern: nach jedem Neustart wieder ca. 15 s.

## Entscheidungen

### Netzwerk / TVDB

- **Höflichkeitsregel geändert**: gilt für gescrapte Seiten (1 Anfrage/s pro Host,
  sequentiell). Die TVDB-API bekommt einen eigenen Fetcher mit höchstens 5 gleichzeitigen
  Anfragen und ohne Pause dazwischen; bei HTTP 429 wird gewartet und erneut versucht
  (*Entscheidung von Claude*: bis zu 3 Versuche, Wartezeit aus `Retry-After` oder 2 s).
- **Listen-Mitglieder werden gespeichert** (neue Tabelle, z. B. `tvdb_list_member`: Listen-ID,
  Art, TVDB-ID, Titel, Originaltitel, Jahr, Bild, Erscheinungsdatum, Abrufzeit). Die
  Kollektions-Seite zeigt beim Öffnen sofort die gespeicherten fehlenden Einträge, ohne
  Netzwerk. „Prüfen“ (erstes Mal) bzw. „Neu laden“ ruft TVDB ab und ersetzt den Stand der Liste.
  Während des Abrufs: Fortschritt „x / n“, bereits gefundene fehlende Einträge erscheinen sofort.
- Ein Abbruch mittendrin (Fehler, Seite verlassen) darf den gespeicherten alten Stand nicht
  zerstören: neuer Stand wird erst nach vollständigem Abruf geschrieben.

### Erscheinungsdatum

- Neue Spalte `work.release_date` (ISO `YYYY-MM-DD`, nullable). TVDB liefert es bei der Suche
  (`first_air_time`) bzw. im Extended-Datensatz (`first_release`). Gesetzt beim Hinzufügen über
  TVDB. *Entscheidung von Claude*: bestehende Werke mit TVDB-ID bekommen es beim nächsten
  „Aktualisieren“ (eine TVDB-Anfrage; schlägt sie fehl oder fehlt der Key, wird das ignoriert,
  der Import läuft trotzdem). Außerdem füllt „Prüfen“/„Neu laden“ auf der Kollektions-Seite
  fehlende Daten lokaler Werke nebenbei auf: der Abruf lädt ohnehin den Datensatz jedes
  Listen-Mitglieds, auch der schon vorhandenen. Ein vorhandenes `release_date` wird dabei nicht
  überschrieben. Manuelle Werke: optional eingebbar, sonst nur Jahr.
- Sortierung „Erscheinungsdatum“: nach `release_date`, sonst Jahr (als 1. Januar), Werke ohne
  beides ans Ende; bei Gleichstand nach Titel.

### Hinzufügen

- **Eine Suche**: ein Eingabefeld, Treffer von Filmen und Serien gemischt, jeder mit Badge
  „Film“/„Serie“ und Jahr. (*Dem Builder überlassen*: eine TVDB-Suche ohne Typfilter und dann
  auf Film/Serie filtern, oder zwei Suchen parallel – Hauptsache, beide Arten erscheinen
  zuverlässig.) Der URL-Parameter `?tvdb=kind:id` bleibt gültig.
- **„Gesehen“** ist im Hinzufügen-Dialog eine Checkbox, standardmäßig an; beim Speichern wird
  `seen` entsprechend gesetzt. Gilt auch für manuell angelegte Werke.
- **Kollektionswahl** bekommt die Option „Neue Kollektion erstellen“ mit Namensfeld
  (vorbelegt mit dem Werktitel). Bisherige Optionen bleiben: keine, bestehende lokale
  Kollektion, TVDB-Liste.

### Werk-Seite

- Icons statt Text-Buttons in der Besetzungstabelle (*Wunsch des Nutzers*):
  - **Kenne ich**: Stern beim Sprecher (gefüllt = kenne ich).
  - **Hauptrolle**: Stern bei der Rolle (gefüllt = Hauptrolle). Beide Sterne müssen
    unterscheidbar sein (*Dem Builder/Neon überlassen*: z. B. Farbe oder Position).
  - **Umbenennen**: Stift bei der Rolle.
  - **Ausblenden**: Auge (durchgestrichenes Auge bzw. abgeschwächte Zeile, wenn ausgeblendet).
- Icons als inline-SVG oder Unicode, keine neue Icon-Bibliothek nötig (*Entscheidung von
  Claude*; Neon darf eine kleine Bibliothek vorschlagen).
- **Fassungen**: Hat ein Werk genau eine Quell-Zuordnung/Fassung, entfallen Fassungs-Spalte,
  Fassungs-Labels und „meine Fassung“-Steuerung; die Zuordnung erscheint als eine kompakte
  Zeile. Erst ab zwei Fassungen erscheint die heutige ausführliche Darstellung.
  *Entscheidung von Claude*: gezählt werden nur Quell-Zuordnungen (`source_mapping`); manuelle
  Credits gehören zur einzigen Fassung und machen keine zweite auf.

### Startseite

- Unter dem Suchfeld: Tabelle aller Werke (Titel, Typ, Jahr, Kollektion, gesehen-Häkchen),
  *Entscheidung von Claude*: neueste zuerst (Reihenfolge des Hinzufügens), Filter nach Typ
  (Alle/Filme/Serien/Spiele). Beim Tippen ins Suchfeld ersetzen die Suchergebnisse die Liste
  wie bisher. Bei vielen Werken genügt die komplette Liste ohne Paginierung (*Entscheidung von
  Claude*: ein privates Archiv mit einigen hundert Werken).

### Kollektions-Seite

- **Sortierung** der Werke-Tabelle: Umschalter „Titel“ / „Erscheinungsdatum“ (Standard:
  Erscheinungsdatum). Die Wahl darf pro Gerät im `localStorage` gemerkt werden.
- **Rollen mit mehreren Sprechern**: Statt alle Werke einer Rolle mit Komma zu reihen, bekommt
  jeder Sprecher eine eigene Zeile mit genau den Werken, in denen er die Rolle spricht:

  ```
  Luke Triton  ✎   Benjamin Stolz ☆   Detektei Layton: Katrielles rätselhafte Fälle (2018)
                   Sophia Längert ☆   Professor Layton und die ewige Diva (2009)
  ```

  Bei nur einem Sprecher bleibt es eine Zeile. Die Werke je Sprecher sind nach Erscheinungsdatum
  sortiert. Dafür ändert sich `CollectionView.characters[].speakers[]`: jeder Sprecher trägt
  seine eigenen `works`.

## Rahmenbedingungen

- Stack und Architekturregeln aus Teil 1 bleiben: keine SQL in Komponenten, alle Schreibzugriffe
  über `serialize`, positionale `?`-Parameter, keine Transaktionen/Cascades, Migrationen über
  `PRAGMA user_version` mit `IF NOT EXISTS`.
- Neue Spalten/Tabellen kommen als Migration 3.
- UI-Arbeit macht Gemini Neon (oder prüft sie); Claude prüft Neons Arbeit.

## Dem Builder überlassen

- Genaue Icon-Gestaltung, Farben, Abstände (im Stil von Teil 1).
- Wie die Fortschrittsanzeige aussieht.
- Ob die TVDB-Suche als eine oder zwei Anfragen läuft.

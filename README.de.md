# Minecraft Bedrock Inventory Editor

[🇬🇧 English](README.md) | **🇩🇪 Deutsch**

[![CI](https://github.com/dadeeen/MCBE_Inventory_Editor/actions/workflows/ci.yml/badge.svg)](https://github.com/dadeeen/MCBE_Inventory_Editor/actions/workflows/ci.yml)
[![Lizenz: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Python 3.12–3.14](https://img.shields.io/badge/Python-3.12%E2%80%933.14-blue.svg)](#lokaler-windows-start)

Bearbeite **Inventar, Ausrüstung und Endertruhe** deiner Minecraft-Bedrock-Spieler lokal im Browser oder in der Windows-App. Mit der [Geländekarte](#karten) findest du Lager und Dorfbewohner.

| [Inventar](#items-und-behälter-bearbeiten) | [Lagerkarte](#lager) |
| --- | --- |
| [![Diamantrüstung und eine verzauberte Spitzhacke im Inventareditor](docs/assets/editor-inventory.png)](docs/assets/editor-inventory.png) | [![Lagerorte auf der Geländekarte und der Inhalt einer Doppelkiste](docs/assets/editor-storage.png)](docs/assets/editor-storage.png) |

Die Bilder zeigen erfundene Beispieldaten und die mitgelieferten Icons. Klicke auf ein Bild, um es zu vergrößern.

Über das Zahnrad oben rechts wählst du die Sprache (Deutsch oder Englisch) und das Farbschema.

Dies ist ein inoffizielles Community-Projekt. Es ist weder mit Mojang Studios oder Microsoft verbunden noch von ihnen unterstützt oder autorisiert.

> **Vor jeder Bearbeitung:** Beende Minecraft oder den Bedrock-Server und erstelle eine vollständige, unabhängige Kopie der Welt. Behalte diese Kopie, bis die bearbeitete Welt in Minecraft geprüft wurde. App-Backups sind nur eine zusätzliche Schutzschicht.

Der Editor ist für die lokale Nutzung und vertrauenswürdige Heimnetze gedacht. Stelle ihn nicht direkt ins öffentliche Internet.

## Download → Backup → Start

Wähle, wie du den Editor starten möchtest:

| Variante | Einstieg | Voraussetzungen |
| --- | --- | --- |
| [Portable Windows-App](#portable-windows-app) | `_windows_x64.zip` → `MCBEInventoryEditor.exe` | Windows x64 und WebView2; Python ist enthalten |
| [Browser unter Windows](#lokaler-windows-start) | `_runtime.zip` → `setup.bat`, danach `start.bat` | Python 3.12–3.14 |
| [Docker / LAN](#docker-und-vertrauenswürdiges-lan) | Veröffentlichtes GHCR-Image und Compose | Docker mit Zugriff auf die beendeten Welten |

Alle drei Varianten verwenden denselben Editor. Die Release-ZIPs findest du unter [GitHub Releases](https://github.com/dadeeen/MCBE_Inventory_Editor/releases).

Beide Windows-ZIPs und das Docker-Image enthalten einen nur lesenden Rust-Helfer für die Spieler- und Lagersuche sowie beide Karten in großen Welten. Python übernimmt bei Bedarf automatisch. Unter **Werkzeuge → Status & Diagnose → Technische Details anzeigen** siehst du, wie die letzte Spielersuche lief. Mit `MCBE_NATIVE_SCAN=0` lässt sich der Helfer vor dem Start deaktivieren.

### Assistent für Item-Daten und Icons

Du kannst sofort eine Welt öffnen. Der Editor enthält die Item-Daten und 150 eigene Pixel-Icons. Texturen aus Resource-Packs und dem Vanilla-Download haben Vorrang. Für Items ohne passendes Bild erscheint ein neutraler Platzhalter. Mit **Assistent öffnen** unter der Weltenliste kannst du die Daten online abgleichen und Änderungen direkt speichern.

Für eine Vorschau wähle **Werkzeuge → Item-Daten → Update-Vorschau**. Der Editor prüft nur auf Anfrage online. Die Vorschau zeigt, was sich im Editor ändert. Unter **Details anzeigen** siehst du auch Ergänzungen in der gespeicherten Datei, die schon durch die mitgelieferten Daten aktiv waren.

[![Weltauswahl mit Ordnernamen und dem Assistenten für Item-Daten](docs/assets/editor-overview.png)](docs/assets/editor-overview.png)

## Warum es dieses Projekt gibt

Der Editor ist für einen privaten Bedrock-Server entstanden. Kleine Korrekturen an Inventar oder Spielerwerten bedeuteten jedes Mal, die Weltdateien an einen Windows-Rechner zu kopieren — für eine Routinekorrektur unverhältnismäßig viel Aufwand.

Ziel war, solche Anpassungen von jedem Gerät im selben Netz aus vornehmen zu können. Die Docker-Instanz läuft neben dem Server, die Weboberfläche funktioniert von Laptop, Tablet oder Handy — ohne Windows-Rechner und ohne lokale Kopie der Welt.

## Unterstützte Bereiche

| Bereich | Umfang |
|---|---|
| Inventar | Hotbar, Rucksack, Rüstung, Schildhand, Verschieben, Kopieren und Sammelaktionen |
| Endertruhe | Anzeigen und Bearbeiten einschließlich Transfers zwischen sichtbaren Bereichen |
| Spielerwerte | Gesundheit, Nahrung, Erfahrung, Position, Effekte sowie Lauf- und Fluggeschwindigkeit. Der gespeicherte Spielmodus ist schreibgeschützt. |
| Sicherheit | Backups vor dem Speichern, geprüfte Wiederherstellungen und Schutz vor gleichzeitigen Änderungen |
| Spielertransfer | Migration lokal ↔ Multiplayer und vollständiger `.mcbe-player.zip`-Import/-Export |
| Icons | Gemeinsame Vanilla-Icons, aktive Welt-Packs, `.mcpack`, `.zip` und eigene Icon-Ordner |
| Reittiere | Experimentelle Erzeugung von Pferden, Eseln, Maultieren, Skelettpferden und Kamelen |
| Dorfbewohner | Weltweiter Scan, Minecraft-Namen, Beruf und Handelsstufe, Einzel-/Sammelbearbeitung der Gesundheit, Vorräte, Regionen, Karte und Handels-/NBT-Details |
| Lager | Weltweite Item-Suche, Mengen, Karte und schreibgeschützte Inhaltsvorschau |
| Diagnose | Weltstatus, Runtime-Prüfungen, Berichte und privater Spieler-Rohdatenexport |

## Items und Behälter bearbeiten

Items lassen sich im Inventar sowie in Bündeln und Shulkerkisten bearbeiten. Die Editoren bieten passende Felder für Abnutzung und bekannte Varianten an.

Gültige Änderungen an Inventar-, Ausrüstungs- und Endertruhen-Slots werden direkt in den Editor übernommen. Die Item-Suche übernimmt die Auswahl beim Auswählen oder Verlassen des Feldes; ungültige Eingaben bleiben im Formular. Spezialdialoge für Bücher, Banner, Feuerwerk und Behälter behalten „Übernehmen“ und „Abbrechen“. Erst das Speichern des Spielers schreibt Änderungen in die Welt.

Unbekannte Originalwerte und nicht bearbeitete Zusatzdaten bleiben erhalten. Behälter berücksichtigen ihre Kapazität und erlaubte Verschachtelungen.

## Portable Windows-App

Entpacke das **gesamte** Release-Archiv mit der Endung `_windows_x64.zip` in einen beschreibbaren Ordner und starte `MCBEInventoryEditor.exe` per Doppelklick. Die EXE und der mitgelieferte Ordner `_internal` gehören zusammen. Eine separate Python-Installation ist nicht erforderlich.

Voraussetzung ist **Microsoft Edge WebView2 Runtime**. Falls sie fehlt, installiere die [offizielle Evergreen Runtime](https://developer.microsoft.com/microsoft-edge/webview2/).

Einstellungen, Icons und Backups liegen im Ordner `data` neben der EXE. Beim Schließen erinnert der Editor an ungespeicherte Änderungen und wartet auf laufende Schreibvorgänge.

**Programmupdate:** Beende den Editor, entpacke das vollständige neue Archiv in einen neuen Ordner und kopiere deinen bisherigen `data`-Ordner hinein. Starte dort `MCBEInventoryEditor.exe`.

Startfehler findest du in `data/desktop.log`. Bei unterbrochenen Wiederherstellungen hilft die [Recovery-Anleitung](SECURITY.de.md#unterbrochene-wiederherstellungen).

## Lokaler Windows-Start

1. Öffne [GitHub Releases](https://github.com/dadeeen/MCBE_Inventory_Editor/releases).
2. Lade die Datei mit der Endung `_runtime.zip` herunter. Die automatisch erzeugten **Source code**-Archive sind keine startfertigen Pakete.
3. **Optional:** Lade die zugehörige `.sha256`-Datei herunter und vergleiche die Prüfsumme mit dem Ergebnis von `Get-FileHash <runtime.zip> -Algorithm SHA256` in PowerShell.
4. Beende Minecraft oder den Server und kopiere den vollständigen Weltordner an einen unabhängigen Ort.
5. Für neue Installationen empfehlen wir die aktuelle [Python-Version der Reihe 3.14 für Windows](https://www.python.org/downloads/windows/). Python 3.12 und 3.13 werden weiter unterstützt. Aktiviere den Python Launcher oder **Add Python to PATH**.
6. Entpacke das Runtime-ZIP, führe einmal `setup.bat` aus und starte danach mit `start.bat`. Der Editor öffnet sich automatisch im Browser. Falls nicht, öffne `http://127.0.0.1:5000` selbst.

Lass das von `start.bat` geöffnete Kommandozeilenfenster während der Nutzung offen. Ein geschlossener Browser-Tab beendet den Editor nicht. Speichere deine Änderungen und beende ihn anschließend mit **Strg+C** im Kommandozeilenfenster.

`setup.bat` behält eine vorhandene `.venv` bei. Für den Wechsel auf Python 3.14 entpacke das ZIP in einen neuen Ordner und übernimm bei beendetem Editor nur den bisherigen Ordner `data/`. Im Quellcode-Checkout gelten dieselben Startbefehle.

Mit Python 3.14 kann der Editor die erste Spielersuche in großen Welten auf mehrere Prozessorkerne verteilen. Das geschieht automatisch, wenn die Datenbank dafür geeignet ist. Die Suche erfasst auch Spieler mit ungewöhnlichen Datenbankschlüsseln.

**Programmupdate:** Beende den Editor, entpacke die neue Version in einen neuen Ordner und kopiere deinen bisherigen `data`-Ordner hinein. Führe dort erneut `setup.bat` aus und starte mit `start.bat`.

### Beide Windows-Pakete deinstallieren

Beende den Editor. Sichere `data/` mit Einstellungen und Backups sowie alle im Programmordner gespeicherten Welten und Exporte an einem anderen Ort. Lösche anschließend nur den entpackten Editorordner. Datenordner außerhalb dieses Ordners bleiben erhalten. Andere Programme können Python und WebView2 weiterhin benötigen. Beim Browser-Paket kannst du zusätzlich die Websitedaten der lokalen Editor-Adresse löschen.

## Docker und vertrauenswürdiges LAN

Für einen einfachen Einstieg verwendest du `latest`, um das aktuelle stabile Image zu laden:

```bash
docker pull ghcr.io/dadeeen/mcbe-inventory-editor:latest
```

`latest` folgt den stabilen Releases. Für eine feste Version ersetze `latest` durch die Versionsnummer auf der [Releases-Seite](https://github.com/dadeeen/MCBE_Inventory_Editor/releases), ohne das führende `v`.

Speichere dieses Beispiel als `compose.yaml` oder verwende es als Stack. Ersetze `/PFAD/ZU/BEDROCK/WORLDS` durch den vorhandenen Hostordner mit deinen Welten. Trage bei `MCBE_SERVER_HOST` die aus dem Container erreichbare Adresse deines Bedrock-Servers ein und passe bei Bedarf dessen Port an:

```yaml
services:
  mcbe-editor:
    image: ghcr.io/dadeeen/mcbe-inventory-editor:latest
    restart: unless-stopped
    ports:
      - "8088:8080"
    environment:
      MCBE_SERVER_HOST: "192.168.1.100"
      MCBE_SERVER_PORT: "19132"
    volumes:
      - /PFAD/ZU/BEDROCK/WORLDS:/worlds:rw
      - mcbe-editor-data:/data:rw

volumes:
  mcbe-editor-data:
```

Lade im Verzeichnis mit der `compose.yaml` das Image und starte den Editor im Hintergrund:

```bash
docker compose pull
docker compose up -d
```

Öffne anschließend `http://<Docker-Host>:8088` im Browser.

Für ein Update schließe deine Bearbeitungen ab und führe dieselben Befehle erneut aus; das Datenvolume bleibt erhalten. In einer Stack-Verwaltung lädst du das Image neu und stellst den Stack erneut bereit. `latest` aktualisiert laufende Container nicht automatisch.

Zum Deinstallieren entfernst du den Editor-Container. Bei einem eigenen Compose-Projekt für den Editor genügt `docker compose down` im Projektordner. Das benannte Datenvolume mit den Backups und der eingebundene Weltordner bleiben erhalten.

Das ausführlich kommentierte [Compose-Beispiel auf GitHub](https://github.com/dadeeen/MCBE_Inventory_Editor/blob/main/docker-compose.example.yml) ergänzt Log-Rotation und Container-Beschränkungen.

Lege beim ersten Öffnen ein Passwort fest oder bestätige ausdrücklich den passwortlosen Betrieb in einem vertrauenswürdigen Netz. Schütze den Port mit Firewallregeln und richte weder öffentlichen Ingress noch öffentliche Tunnel ein.

Wichtiges Docker-Verhalten:

- Binde den gemeinsamen übergeordneten Weltordner unter `/worlds` ein, damit vollständige Wiederherstellungen möglich sind. Dauerhafte App-Daten und Backups liegen unter `/data`; halte dieses Volume persistent.
- `MCBE_REQUIRE_SERVER_OFFLINE=true` ist Standard. Ein erreichbarer konfigurierter Bedrock-Server blockiert Schreibvorgänge; ein unbekannter Status verlangt eine Bestätigung. Bei NetherNet muss der Editor auch den TCP-Port des Servers erreichen können.
- Für schreibgeschützten Zugriff verwende `MCBE_READ_ONLY=true` und zusätzlich `/worlds:ro`, siehe [Viewer-Beispiel](https://github.com/dadeeen/MCBE_Inventory_Editor/blob/main/docker-compose.viewer.example.yml). Docker `read_only: true` allein schützt eingebundene Welten nicht.
- Der Container läuft ohne Root-Rechte als UID/GID `10001`. Richte die nötigen [Schreibrechte für Docker-Welten](#schreibrechte-für-docker-welten) vor dem ersten Speichern ein.

### Schreibrechte für Docker-Welten

Die folgende Anleitung erklärt die Zugriffsrechte. Für vollständige Wiederherstellungen muss der Editor auch Eigentümer, Gruppen und Dateirechte übernehmen können; ACL- oder Gruppenschreibrechte allein garantieren das nicht. Verwende für vollständige Restore-Unterstützung dieselbe unprivilegierte UID/GID für Editor und Server wie unten beschrieben.

<details>
<summary>Docker-Dateirechte einrichten und Fehler prüfen</summary>

Ein `:rw`-Mount allein gewährt noch keine Schreibrechte. Wenn beispielsweise

```text
IO error: /worlds/MeineWelt/db/LOCK: Permission denied
```

erscheint, darf UID `10001` das Datenbankverzeichnis nicht beschreiben oder dort `LOCK` anlegen.

Beende den Bedrock-Server vor allen folgenden Änderungen und ermittle zuerst den tatsächlich eingebundenen Hostpfad:

```bash
docker inspect mcbe-editor --format \
  '{{range .Mounts}}{{println .Source "->" .Destination "Mode:" .Mode}}{{end}}'
```

Ersetze `mcbe-editor` gegebenenfalls durch den eigenen Containernamen.

#### Empfohlen: gezielte ACL für UID 10001

Dieser Weg lässt Eigentümer und Gruppe der Serverdateien unverändert und gewährt nur dem Editor zusätzlich Zugriff. Installiere auf Debian/Ubuntu bei Bedarf zuerst das Paket `acl` (auf anderen Distributionen mit dem jeweiligen Paketmanager) und setze `WORLDS_ROOT` auf den Hostpfad, den `docker inspect` für `/worlds` anzeigt:

```bash
sudo apt-get install -y acl

WORLDS_ROOT="/var/lib/docker/volumes/MEIN_VOLUME/_data/worlds" # Diesen Beispielpfad ersetzen

sudo setfacl -R -m u:10001:rwX "$WORLDS_ROOT"
sudo find "$WORLDS_ROOT" -type d -exec setfacl -m d:u:10001:rwX {} +
```

Die Default-ACL auf den Verzeichnissen sorgt dafür, dass neu angelegte Dateien und Unterordner den Editorzugriff erben.

Prüfe anschließend mit dem tatsächlichen Weltordner. `ls /worlds` gibt die echten Ordnernamen aus; setze `WORLD` auf einen davon, statt den Platzhalter stehen zu lassen:

```bash
docker exec mcbe-editor sh -lc '
id
ls /worlds
WORLD=/worlds/MeineWelt/db
if [ ! -d "$WORLD" ]; then
  echo "Pfad nicht gefunden: $WORLD"
elif [ -w "$WORLD" ]; then
  echo "Welt-Datenbank ist beschreibbar"
else
  echo "Welt-Datenbank ist NICHT beschreibbar"
fi
'
```

#### Kompatibilitätsmodus: gemeinsame Gruppe oder gemeinsame UID

Wenn ACLs auf dem Host-Dateisystem nicht zuverlässig verfügbar sind, können der Bedrock-Server und der Editor absichtlich eine dedizierte gemeinsame Gruppe verwenden. Beispiel mit GID `12000`:

```yaml
services:
  mcbe-editor:
    group_add:
      - "12000"
```

Auf dem Host müssen die Weltdateien dieser Gruppe gehören, gruppenbeschreibbar sein und neue Unterordner die Gruppe erben:

```bash
WORLDS_ROOT="/var/lib/docker/volumes/MEIN_VOLUME/_data/worlds" # Diesen Beispielpfad ersetzen

sudo chgrp -R 12000 "$WORLDS_ROOT"
sudo chmod -R g+rwX "$WORLDS_ROOT"
sudo find "$WORLDS_ROOT" -type d -exec chmod g+s {} +
```

Der Bedrock-Serverprozess benötigt dieselbe zusätzliche Gruppe. Beide Prozesse müssen neue Dateien gruppenbeschreibbar anlegen, üblicherweise mit `umask 0002`; ohne diese gemeinsame Umask ist der Gruppenmodus für später neu angelegte Dateien nicht zuverlässig.

Für maximale Kompatibilität können beide Container stattdessen bewusst unter derselben **nicht privilegierten** UID/GID laufen:

```yaml
services:
  mcbe-editor:
    user: "1234:1234"  # Beispiel: dieselbe UID/GID wie der Bedrock-Server
    volumes:
      - /srv/bedrock/worlds:/worlds:rw
      - /srv/mcbe-editor-data:/data:rw
```

Vor dem Start müssen `/srv/bedrock/worlds` und `/srv/mcbe-editor-data` für diese Identität schreibbar sein. Verwende hier niemals UID `0`.

Jeder Prozess in der gemeinsamen Gruppe beziehungsweise mit der gemeinsamen UID kann die Welten verändern. Verwende dafür eine eigene Gruppe oder nicht privilegierte Dienst-UID und keine breit verwendete Systemgruppe.

Nicht unterstützte Abkürzungen:

- kein `chmod -R 777` auf Welt- oder Datenverzeichnisse;
- kein `privileged: true` und kein Betrieb des Editors als Root zur Umgehung von Dateirechten;
- die LevelDB-Datei `db/LOCK` weder löschen noch Sperrprüfungen deaktivieren, um einen laufenden Server zu übergehen.

</details>

## Sicherer Arbeitsablauf

1. Beende Minecraft oder den Bedrock-Server.
2. Erstelle eine unabhängige Kopie der vollständigen Welt.
3. Lade eine Welt und wähle einen Spieler aus. Ist nur ein Spieler bearbeitbar, öffnet sich sein Inventar direkt. Pro Speichervorgang bearbeitest du einen Spieler. Öffne zum Wechseln **Spieler**. Bei offenen Änderungen führt **Speichern und wechseln** zur Prüfung. Erst nach erfolgreichem Speichern öffnet sich der nächste Spieler. **Verwerfen und wechseln** verwirft auch vorgemerkte Reittiere. Änderungen an Dorfbewohnern bleiben dabei vorgemerkt.
4. Wähle einen Slot und suche das Item nach Name oder ID. Lore und NBT-Details findest du unter **Erweitert**. Mit **Änderungen prüfen** oder **Strg+S** kontrollierst du Ziel, Werte und Warnungen. Offene Spielerwerte werden dabei in den Entwurf übernommen.
5. Speichere. Vor einem tatsächlichen Schreibvorgang wird ein Backup erstellt.
6. Schließe den Editor, öffne die Welt in Minecraft und prüfe das Ergebnis.
7. Behalte die unabhängige Kopie bis zum Abschluss der Prüfung.

Der Editor beendet oder startet Minecraft beziehungsweise einen Bedrock-Server nicht selbst.

### Spieler erkennen

Unter **Spieler** kannst du nach Name, Alias oder Kennung suchen. Im Mehrspielermodus unterscheidet eine Kurzkennung wie `…a1b2c3` oder `#47bf09` die Einträge in der aktuellen Liste auch bei gleichen oder fehlenden Namen. Soweit verfügbar, zeigt die Liste auch die Namensquelle, die Dimension und die zuletzt gespeicherte Position.

Der Editor liest `PlayerName` direkt aus der Welt aus und greift ersatzweise auf das Namensschild (`NameTag`) zurück. Das funktioniert offline und ohne Add-on. Beide Felder können fehlen oder vom aktuellen Gamertag abweichen.

Über **Alias** neben einem Spieler kannst du einen Anzeigenamen vergeben oder entfernen. Der Alias hat Vorrang vor dem gespeicherten Namen. Der Editor speichert Aliase pro Weltpfad unter `data/player_aliases/`. Die Welt bleibt unverändert. Alle Nutzer dieser Editor-Installation teilen sich die Aliase. Im schreibgeschützten Modus kannst du sie nur ansehen.

## Spielermigration und Import

Unter **Spielerdaten → Vergleichen & Übernehmen** ist der geladene Spieler das Ziel. Wähle einen zweiten bearbeitbaren Spieler als Quelle. Übernimm zuerst offene Eingaben. **Vergleich anzeigen** stellt die Spieler nebeneinander. Die Vorschau zeigt vor dem Bestätigen, was ersetzt wird. Geschützte Plätze bleiben erhalten. Die Position wird nur mit ihrer Dimension übernommen, wenn beides bei Quelle und Ziel zuverlässig lesbar und beim Ziel bearbeitbar ist. Die Änderungen bleiben bis zum Speichern im Entwurf.

Die **Migration lokal ↔ Multiplayer** überträgt ausgewählte Spielerdaten und bewahrt die Identität des Zielspielers. Der Multiplayer-Zielspieler muss der Welt bereits einmal beigetreten sein. Der Quellspieler bleibt erhalten. Haustierbesitz wird nicht übertragen. Bleibt der Zieldatensatz unverändert, entfallen Backup und Schreibvorgang.

Ein `.mcbe-player.zip`-Import ersetzt den vollständigen Spielerdatensatz durch den exportierten Stand. Prüfe den Zielspieler anschließend in Minecraft.

Spielerexporte enthalten nicht anonymisierte Daten. Behandle sie als privat und hänge sie weder an öffentliche Issues noch an Commits.

## Lager

Öffne **Lager** nach der Weltwahl, auch ohne ausgewählten Spieler. Die Liste durchsucht platzierte Kisten, Doppelkisten, Fässer und Shulkerkisten über alle Dimensionen. Suche nach Namen, einer genauen Item-ID wie `minecraft:diamond` oder Koordinaten wie `-20 64 54`. Ein Klick auf ein Item über der Liste filtert nach seiner ID. Die **Karte** zeigt jeweils eine Dimension. Bei Treffern in anderen Dimensionen kannst du neben der Trefferzahl direkt dorthin wechseln. Wähle eine Markierung, um Inhalt und Koordinaten zu sehen.

Wähle einen belegten Platz, um Resthaltbarkeit und Verzauberungen zu sehen. **Details** öffnet die schreibgeschützte Ansicht mit weiteren Angaben wie der eigenen Itembeschreibung, Buchseiten, Behälterinhalt und NBT. Mit **Zurück** und **Weiter** wechselst du zwischen belegten Plätzen.

Die Suche zählt auch den direkten Inhalt von Shulkerkisten und Bündeln im Lager. Deaktiviere **Nur mit Inhalt**, um leere Lager und noch nicht erzeugte Beute zu sehen. Ungewisse Kistenpaare bleiben getrennt. Bei unvollständigen Daten zählen nur lesbare Stapel. **Neu scannen** aktualisiert Lager, gespeicherte Spielerpositionen und Entfernungen. Die Welt bleibt unverändert.

## Karten

**Lager** und **Dorfbewohner** öffnen ab 1.101 Pixeln Fensterbreite zuerst die Karte. In schmaleren Fenstern startest du mit der Liste. Der Editor merkt sich deine Wahl für jeden Reiter separat auf diesem Gerät. Nur sichtbare Karten laden Gelände.

[![Dorf am Fluss mit Lagern, Dorfbewohnern und Spielerposition auf der Geländekarte](docs/assets/editor-map-de.png)](docs/assets/editor-map-de.png)

Auf beiden Karten kannst du Lager, Dorfbewohner, Arbeitsplätze, Betten und Spieler ein- und ausblenden. Der Kartenausschnitt bleibt dabei gleich. Mit **Alle anzeigen** holst du alle Markierungen der aktiven Ebenen ins Bild.

Die Suche filtert die eigene Ansicht. Ebenen aus dem anderen Reiter laden beim ersten Einschalten die gespeicherten Positionen und zeigen die gewählte Dimension. Öffne den jeweiligen Reiter, um Inhalte zu prüfen oder Bewohner zu bearbeiten.

Weiße Zahlen stehen für Lager, grüne für Bewohner. Gelbe Zahlen fassen die eingeblendeten Betten und Arbeitsplätze zusammen. Spieler zählen separat. Wähle eine Gruppe zum Vergrößern. Bei übereinanderliegenden Punkten hilft die Auswahlliste mit Höhenangaben.

**Gelände** zeigt das Höhenrelief der Oberwelt. Blau hebt Wasser hervor, Orangebraun typische Baumaterialien an der Oberfläche. Das gibt Hinweise auf Bebauung. Einzelne Häuser und schmale Flüsse können beim Herauszoomen verschwinden. Unbekannte Flächen bleiben durchsichtig. Beim Heranzoomen siehst du die Blockfarben der Oberfläche.

[![Geländeübersicht mit Flüssen, bewaldeten Höhenzügen und 135 Dorfbewohnern in sieben Gruppen](docs/assets/editor-terrain-de.png)](docs/assets/editor-terrain-de.png)

Beide Karten teilen sich die Geländeübersicht. Der Editor speichert die letzte Übersicht im Datenordner unter `cache/terrain.bin` und prüft beim Laden den Welt- und Datenbankstand. Du kannst die Datei bei geschlossenem Editor löschen. Der erste Aufbau kann bei großen Welten ohne Rust länger dauern. Ist die Welt zu groß für die Übersicht, kannst du weiterhin bis zu den Blockfarben heranzoomen.

Hast du eine Welt mit einem externen Werkzeug überschrieben oder aus einer Sicherung wiederhergestellt, klicke auf **Neu scannen**. So aktualisierst du Gelände und Markierungen auch dann, wenn das Werkzeug Dateigrößen und Änderungszeiten beibehalten hat. Der Editor liest beim Verschieben der Karte nicht jedes Mal die komplette Datenbank.

## Dorfbewohner

Im Feld **Handelsangebot** findest du Items und Verzauberungen auf beiden Seiten eines Tauschs, etwa `Rotes Bett` oder `Reparatur`. Mit Stufenangabe sucht der Editor nach dem vollständigen Namen. `Schutz IV` und `Schutz 4` liefern dieselben Treffer und schließen Feuerschutz aus. Die Treffer zeigen gespeicherte Kosten, Handelsstufe und verbleibende Nutzungen. Persönliche Rabatte im Spiel können den Preis verändern. Öffne den Bewohner für alle passenden Angebote.

**Arbeitsplätze** und **Betten** zeigen eindeutig zugeordnete, gespeicherte Positionen auf der Karte. Klicke auf eine Markierung, um den zugehörigen Bewohner zu öffnen. **Weitere Filter → Ohne Arbeitsplatz** zeigt erwachsene Berufstätige mit ausdrücklich leerer Zuordnung. Fehlende Dorfdaten gelten als unbekannt.

[![Dorfbewohner, Arbeitsplätze und Betten auf der Karte von Willow Bay](docs/assets/editor-villagers.png)](docs/assets/editor-villagers.png)

Der Reiter **Dorfbewohner** durchsucht alle Dimensionen, auch ohne ausgewählten Spieler. Die Karte berücksichtigt alle gefilterten Bewohner mit bekannter Position in der gewählten Dimension. Öffne eine Markierung per Klick oder mit Bild ↑ / ↓ und Enter. **Bereich auswählen** nutzt auch bei Gruppen die genauen X/Z-Koordinaten jedes Bewohners. Ziehe ein Rechteck, tippe zwei Ecken an oder setze beide Ecken mit Pfeiltasten und Enter. Das ersetzt die bisherige Auswahl. Spielermarkierungen zeigen gespeicherte Positionen. Benannte Regionen und Aliase bleiben im Editor.

Bearbeite Minecraft-Namen, Lebenspunkte und Vorräte. Lebenspunkte lassen sich für bis zu **1.000 Bewohner** gemeinsam ändern. Einzelne Handelsangebote, Ausrüstung und NBT-Rohdaten sind schreibgeschützt.

Unter **Beruf und Handelsstufe** siehst du vor dem Speichern, wie sich die Handelserfahrung ändert und ab wie vielen XP die nächste Stufe beginnt. Diese experimentelle Funktion unterstützt erwachsene Vanilla-Dorfbewohner. Bei aktiven Behavior-Packs bleibt die Bearbeitung gesperrt und die Anzeige der nächsten Stufe entfällt. Ein Berufswechsel setzt Angebote und Handelserfahrung zurück. Ersetze den Arbeitsplatz in Minecraft wie in der Vorschau angegeben.

Mit **Änderungen vormerken** sammelst du Änderungen für mehrere Dorfbewohner derselben Welt. Beim Spielerwechsel bleiben diese Vormerkungen erhalten. **Änderungen prüfen** zeigt für jeden Bewohner die bisherigen und die neuen Werte. Bei mehr als 50 Bewohnern kannst du den sichtbaren Bereich wechseln. Gespeichert werden immer alle Vormerkungen. Du kannst sie allein oder zusammen mit den Änderungen eines Spielers und seinen Reittieren speichern. Der Editor erstellt dafür ein gemeinsames Welt-Backup. Bei laufendem Server oder veränderter Welt bleibt der letzte Scan lesbar, die Bearbeitung ist gesperrt. Stoppe den Server und scanne erneut, bevor du Änderungen vornimmst.

Prüfe Änderungen auf einer Weltkopie in Minecraft. Die [Engine-Prüfungen](https://github.com/dadeeen/MCBE_Inventory_Editor/blob/main/docs/engine-checks.md#villager-reference) beschreiben getestete Versionen, Prüfumfang und Grenzen.

## Experimentelle Reittiere

In der Mount-Ansicht kannst du Reittiere nahe dem Spieler in der Oberwelt vormerken. Die Platzierungsprüfung zeigt:

- **Grün:** Platzierung zulässig.
- **Gelb:** Platzierung unsicher; Bestätigung erforderlich.
- **Rot:** Platzierung blockiert.

Erst beim Speichern werden Spieleränderungen und vorgemerkte Reittiere gemeinsam in die Welt geschrieben. Die Funktion ist experimentell; teste sie zuerst auf entbehrlichen Weltkopien.

## Datensicherheit und Datenschutz

Der Editor sendet keine Nutzungsstatistiken. Welt- und Spielerdaten verarbeitet er auf dem Rechner, auf dem er läuft. Im LAN erhält auch der verbundene Browser die angezeigten Daten. Die [Datenschutzhinweise](SECURITY.de.md#daten-und-netzwerkverbindungen) beschreiben lokale Speicherung und externe Verbindungen.

- Bearbeiten funktioniert offline. Online-Prüfungen für **Item-DB** und **Vanilla-Icons** nutzen HTTPS. Nach einem Item-DB-Update prüft der Editor die installierten Icons lokal. Passen sie noch, meldet er **Bereits aktuell**. Andernfalls kannst du unter **Icons → Aktualität prüfen** das passende Quellarchiv wiederverwenden oder herunterladen. Fehlgeschlagene Prüfungen lassen sich wiederholen.
- Die **Item-DB** lässt sich auch aktualisieren, wenn bei Mojang eine Übersetzung fehlt. Eine spätere offizielle Übersetzung kann einen Ersatznamen ablösen. Deine eigenen Katalognamen bleiben für Deutsch und Englisch getrennt erhalten. Unter **Details anzeigen** siehst du, woher ein Name stammt oder weshalb nur ein Teil des Updates übernommen wurde. Übersprungene Bereiche behalten ihre bisherigen Daten.
- Vor dem Speichern prüft der Editor Serverstatus, Dateisperren und zwischenzeitliche Änderungen. Vor jeder tatsächlichen Änderung erstellt er ein vollständiges Welt-Backup.
- Bei einer unterbrochenen Wiederherstellung oder ungewissem Ausgang behalte Backup und Wiederherstellungsdateien und folge vor weiteren Bearbeitungen der [Recovery-Anleitung](SECURITY.de.md#unterbrochene-wiederherstellungen).
- Weltordner müssen reguläre Dateien und Verzeichnisse enthalten. Symlinks, Windows-Junctions und andere Reparse-Points werden nicht unterstützt.
- Backups und Wiederherstellungen sind standardmäßig auf **1 GiB unkomprimiert** und **50.000 Einträge** pro Archiv begrenzt. Die Vorschau zur Wiederherstellung zeigt die entpackte Größe und das bei der Prüfung verwendete Limit. Prüfe die Einstellung unter **Werkzeuge → Backup-Manager** und halte genügend freien Speicher für Backup- und Restore-Kopien bereit.
- Die automatische Bereinigung überspringt ZIP-Dateien ohne erkennbare Bedrock-Datenbank. Vor dem Austausch der Welt prüft der Editor die entpackte Datenbank. Das kann bei großen Welten einige Zeit dauern.
- Welten, Backups, Exporte und Diagnosedaten können persönliche Angaben enthalten. Halte sie privat.

Die [Sicherheitsrichtlinie](SECURITY.de.md) beschreibt Betrieb, Wiederherstellung und Sicherheitsmeldungen. Der [Speichervertrag](https://github.com/dadeeen/MCBE_Inventory_Editor/blob/main/docs/save_contract.md#backups-and-restore) erläutert Backup-Limits und Prüfungen im Detail.

## Kompatibilität und Grenzen

- Die Serverprüfung ersetzt das Beenden von Minecraft oder des Bedrock-Servers nicht.
- Nicht alle Bedrock-Versionen, Add-ons und Weltformate sind abgedeckt. Prüfe Änderungen in Minecraft.
- Bei erkannten Datenbankfehlern oder fehlenden Dateien blockiert der Editor Schreibvorgänge. Er repariert beschädigte Datenbanken nicht.

## Entwicklung und Lizenz

Fehlerberichte und Beiträge sind willkommen. Verwende synthetische Beispieldaten und bereinigte Logs ohne persönliche Angaben oder Zugangsdaten.

Hinweise für Mitwirkende stehen in der [Entwicklerdokumentation](https://github.com/dadeeen/MCBE_Inventory_Editor/blob/main/docs/development.md). Die [Bedrock-Engine-Prüfungen](https://github.com/dadeeen/MCBE_Inventory_Editor/blob/main/docs/engine-checks.md) beschreiben geprüfte Versionen, Testumfang und Grenzen.

Der eigene Projektcode steht unter der [MIT-Lizenz](LICENSE). Für Abhängigkeiten gelten deren jeweilige Lizenzen.

Minecraft-Inhalte gehören Mojang Studios/Microsoft und unterliegen deren Bedingungen. Die mitgelieferte Item-Datenbank basiert auf `Mojang/bedrock-samples` und Microsoft Learn; Vanilla-Icons werden nur auf Anforderung heruntergeladen.

Wichtige vorgelagerte Projekte sind das [Amulet Team](https://github.com/Amulet-Team), Flask und das Pallets-Team sowie das [Minecraft Wiki](https://minecraft.wiki/) als Referenz für manuell geprüfte Spielmechaniken.

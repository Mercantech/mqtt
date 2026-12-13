# mqtt

MQTT pensum og undervisningsserver til **Arduino Opla** og **C#**.

## Indhold

- **Pensumside** — Interaktiv MQTT-teori på dansk (topics, QoS, arkitektur, kodeeksempler)
- **MQTT broker** — Indbygget broker via [Aedes](https://github.com/moscajs/aedes)
- **Live demo** — Publish/subscribe direkte i browseren

## Brug skolens broker

Åbn [mqtt.mercantec.tech](https://mqtt.mercantec.tech) for at læse teorien og prøve live-demoen.

| Klient | Adresse | Port |
|---|---|---|
| Arduino, ESP32 og C# (MQTT over TCP) | `mosquitto.mercantec.tech` | `1883` |
| Projektenheder (MQTT over TLS) | `mosquitto.mercantec.tech` | `8883` |
| Browser (MQTT over WSS) | `wss://mosquitto.mercantec.tech/mqtt` | `443` |

Begge forbindelser bruger samme Aedes-broker. Eksisterende klienter kan fortsat bruge `wss://mqtt.mercantec.tech/mqtt`.

Brug kun øvelsesdata. Klassen deler brokeren, og port 1883 sender beskeder uden kryptering. Brug aldrig enhedsnøgler på 1883 eller ukrypteret WebSocket.

## MQTT Explore

Åbn [MQTT Explore](https://mqtt.mercantec.tech/explore) fra menuen for at se
topics, statistik og aktivitet på skolens broker. [Send besked](https://mqtt.mercantec.tech/explore#send)
åbner sendeværktøjet efter login med Mercantec Auth. [Elevguiden i Explore](https://mqtt.mercantec.tech/explore/#guide)
bevarer dine filtre og kladder, mens du læser. Du kan også linke direkte til
[afsnittet om QoS](https://mqtt.mercantec.tech/explore/#guide/qos).
[Den offentlige elevguide](https://mqtt.mercantec.tech/explore/guide) kan stadig læses uden login.

Explore kører som en separat tjeneste på MainHost. Cloudflare Tunnel sender
domænet direkte til `localhost:3001`. Pensumserveren videresender kun
`/explore` og underliggende stier til Explore. Den bevarer præfikset,
login-cookies og browserens Origin. Pensum, `/api/health` og `/mqtt` er uændrede.

Explore lytter på `MQTT_EXPLORE_PROXY_ADDRESS` (Docker-broens gateway) med
`MQTT_EXPLORE_PROXY_ORIGIN=https://mqtt.mercantec.tech`. OAuth-klienten
`mqtt-explore` har returadressen `https://mqtt.mercantec.tech/explore/auth/callback`.
Lokale kopier af pensum og broker kan køre uden Explore.
I Explore-tjenestens public-mappe henter `explore/guide.js` indholdet fra
`./guide` én gang og viser det under `#guide`. Guidens afsnit bruger
`#guide/<afsnit>`, så fx `#topics` stadig åbner dashboardets topicliste.

## Projektstier

1. Log på [Projektstier](https://mqtt.mercantec.tech/explore#projekter) med Mercantec Auth. Vælg **Anmod om en sti**, og angiv fx `h3-drivhus` samt hold og formål. En rod er ét topic-niveau på 2–48 tegn. Store og små bogstaver tæller.
2. Brugere med rollen `Admin` eller `Underviser` kan behandle anmodninger, sætte godkendte projekter på pause og genåbne dem. Godkendere får kun skriveret, hvis de selv er medlemmer.
3. Projektejerne inviterer gruppemedlemmer med engangskoder, der gælder i 15 minutter. Medlemmer kan vælge **Nyt topic** og sende til fx `h3-drivhus/sensor/temperatur` uden tidligere trafik.
4. Vælg **Opret enhed** som ejer, og gem den viste enhedsnøgle sikkert. Brug et separat brugernavn og en nøgle pr. enhed, et unikt klient-id og TLS på 8883 med validering af værtsnavn og certifikat. En nøgle kan tilbagekaldes. Læg den aldrig i browserkode, topics eller Git.

Alle kan læse topics. Den åbne undervisningsdemo omfatter `demo/hej` og
understier til `demo/lab` og `demo/opla`. `$SYS` er skrivebeskyttet.

### Eksterne MQTT-klienter

Brokeren kontrollerer den første besked og hver efterfølgende publicering
fra både Explore og eksterne klienter på TCP, TLS og WebSocket. Et abonnement
giver ingen skriveret og opretter ingen projektsti. Under **Send besked**
viser Explore kun tidligere publiceringer og gemte retained-beskeder.

Ved fuld kontrol skal en Arduino, MQTT Explorer eller en anden afsender vente
på godkendelsen, før projektejeren kan vælge **Opret enhed**. Brug enhedens
brugernavn og nøgle over MQTT med TLS på port `8883` eller WSS på `/mqtt`.
En nøgle til `h3-drivhus` kan sende til `h3-drivhus/sensor/temp` uden en
ny ansøgning for hvert underniveau. Den gælder ikke for `h3-drivhus2`.
Port `1883` kan stadig bruges til at læse. Send aldrig nøgler over den port.
En afvist publicering kan afbryde klientens forbindelse. Godkendere kan se
årsagen under **Projektstier → Skriveforsøg**.

| `MQTT_ACCESS_MODE` | Adfærd |
|---|---|
| `off` | Lokal standard uden projektservice |
| `audit` | Eksisterende udstyr kan fortsat sende. **Skriveforsøg** viser, hvad der ville blive afvist, uden at gemme payloads i kontrolloggen. Ugyldige projektnøgler og nye enhedslogin uden TLS afvises allerede her |
| `enforce` | Kun gruppen og dens aktive enhedsnøgler kan skrive på godkendte stier. Andre projektbeskeder afvises |

Gennemgå **Skriveforsøg** i observationstilstand, fordel nøgler, og kontrollér
klienternes egne statusbeskeder, Last Will og retained-beskeder før skift til
`enforce`. Listen samler gentagelser og viser højst 500 kombinationer med
aktivitet inden for syv dage. Skift sker manuelt via miljøet. En genstart af
Aedes afbryder aktive klienter og rydder brokerens hukommelse, herunder
retained-beskeder. Projektdata ligger separat i Docker-volumenet `mqtt-projects`.

### Drift af projektkontrol

Node 22 i Docker bruger SQLite til ansøgninger, medlemskab, nøglehash og
kontrollog. Den lokale Explore-tjeneste videresender verificeret identitet
til projekt-API'et på `127.0.0.1:3094`. `explore/projects.js` og
`explore/projects.css` hører til i den separate Explore-tjenestes public-mappe.

- Sæt `MQTT_ACCESS_DIR` til en privat mappe uden for Git. Montér den skrivebeskyttet i containeren med en tilfældig `projects.key` på mindst 32 tegn samt `fullchain.pem` og `privkey.pem` for `BROKER_DOMAIN`.
- Explore bruger `MQTT_PROJECTS_URL=http://127.0.0.1:3094` og systemd `LoadCredential=projects.key` med samme nøgle. Tjenesten bruger den aktuelle Mercantec Auth-session ved hver ændring.
- Sæt `MQTT_TLS_PROXY_IP` til Traefiks kilde-IP. Kun de konfigurerede TLS-proxyer må angive krypteret WebSocket-transport.
- På MainHost eksporterer `deploy/sync-mqtt-tls.py --initial` kun brokerens certifikat fra Traefik. Systemd-timeren i `deploy/` genindlæser certifikatet ved fornyelse. Dens miljøfil definerer `TRAEFIK_ACME_FILE`, `MQTT_ACCESS_DIR` og `BROKER_DOMAIN`.
- Kør `npm test` på Node 22.13+ og kontrollér `/api/health` efter udrulning. Brokeren bruger [Aedes' adgangskontrol](https://github.com/moscajs/aedes/blob/v0.51.3/docs/Aedes.md#handler-authorizepublish-client-packet-callback) og kontrollerer også interne Explore-beskeder og QoS 2 ved levering.

## Kør din egen broker lokalt

### Docker (anbefalet)

```bash
docker compose up --build
```

Åbn [http://localhost:3001](http://localhost:3001) i browseren.

Stop med `Ctrl+C`. Du kan også starte og stoppe serveren i baggrunden.

```bash
docker compose up -d --build
docker compose down
```

### Med Node.js

```bash
npm install
npm start
```

### Lokale adresser

| Tjeneste | Docker Compose | Node.js |
|---|---|---|
| Pensum og live-demo | `http://localhost:3001` | `http://localhost:3000` |
| MQTT over TCP | `mqtt://localhost:1883` | `mqtt://localhost:1883` |
| MQTT over WebSocket | `ws://localhost:3001/mqtt` | `ws://localhost:3000/mqtt` |
| Direkte WebSocket (valgfri) | `ws://localhost:8888` | `ws://localhost:8888` |

## Arduino Opla (MKR WiFi 1010)

Sketchen ligger i `Arduino-MQTT/` og publicerer til `demo/opla/*` topics på brokeren.

### Opsætning

1. Installer **WiFiNINA**, **PubSubClient** og **Arduino_MKRIoTCarrier** i Arduino IDE.
2. Kopiér `Arduino-MQTT/secrets.h.example` til `Arduino-MQTT/secrets.h`. Git ignorerer den lokale kopi.
3. Udfyld dine Wi-Fi-oplysninger, og giv dit board et unikt `MQTT_CLIENT_ID`, fx `opla-hold2-07`.
4. Brug `mosquitto.mercantec.tech` som `MQTT_SERVER` og `1883` som `MQTT_PORT`. Har du allerede en `secrets.h`, kan du rette de to værdier direkte.
5. Upload til MKR WiFi 1010 med Opla carrier.

### Topics

| Topic | Retning | Beskrivelse |
|-------|---------|-------------|
| `demo/opla/temp` | Publish | Temperatur (°C) |
| `demo/opla/humidity` | Publish | Luftfugtighed (%) |
| `demo/opla/light` | Publish | Lysniveau |
| `demo/opla/button` | Publish | Knap-tryk (`btn-0` … `btn-4`) |
| `demo/opla/status` | Publish | `online` / `offline` (retained) |
| `demo/opla/cmd/led/0` … `/4` | Subscribe | `R,G,B` (fx `255,128,0`) eller `off` |
| `demo/opla/cmd/led` | Subscribe | `off` — sluk alle LED'er |
| `demo/opla/cmd/buzzer` | Subscribe | `beep` — afspil lyd |

Subscribe til `demo/opla/#` i pensum-demoen for at se Opla-data live.

## C#

```bash
dotnet add package MQTTnet --version 5.2.0.1603
```

Se [C#-eksemplet på pensumsiden](https://mqtt.mercantec.tech/#csharp), som lytter på `demo/opla/#` med MQTT 3.1.1.

## Projektstruktur

```
mqtt/
├── server/index.js      # Express + Aedes MQTT broker
├── public/
│   ├── index.html       # Pensumside
│   ├── css/style.css    # MQTT-tema styling
│   └── js/mqtt-demo.js  # Live demo klient
├── Dockerfile
├── docker-compose.yml
└── package.json
```

## Miljøvariabler

| Variabel    | Standard | Beskrivelse        |
|-------------|----------|--------------------|
| `HTTP_PORT` | 3000     | Pensumserver       |
| `MQTT_PORT` | 1883     | MQTT TCP broker    |
| `WS_PORT`   | 8888     | MQTT WebSocket     |
| `APP_DOMAIN` | `mqtt.mercantec.tech` | Undervisningssidens værtsnavn i Compose |
| `BROKER_DOMAIN` | `mosquitto.mercantec.tech` | DNS-navn til MQTT og WSS i Compose |
| `TRAEFIK_MQTT_URL` | `http://172.17.0.1:3001` | HTTP-adressen set fra Traefik på MainHosts Docker-bro |
| `EXPLORE_URL` | tom | Intern HTTP-origin til Explore på port 8793. Tom værdi slår integrationen fra |
| `EXPLORE_PROXY_IP` | tom | Tunnelens kilde-IP set fra containeren. Brug Compose-nettets gateway ved trafik fra localhost |

På MainHost peger brokerens A-post direkte på serveren med **DNS only** i Cloudflare.
TCP bruger den publicerede port 1883. Traefik udsteder certifikat via Let's Encrypt
på port 80 og videresender WSS på port 443 til `/mqtt`. Et besøg på brokerens
forside sender browseren videre til undervisningssiden. Lokale demoer bruger
fortsat deres egen vært og port.

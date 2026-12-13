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
| Browser (MQTT over WSS) | `wss://mosquitto.mercantec.tech/mqtt` | `443` |

Begge forbindelser bruger samme Aedes-broker. Eksisterende klienter kan fortsat bruge `wss://mqtt.mercantec.tech/mqtt`.

Brug kun øvelsesdata. Klassen deler brokeren, og port 1883 sender beskeder uden kryptering.

## MQTT Explore

Åbn [MQTT Explore](https://mqtt.mercantec.tech/explore) fra menuen for at se
topics, statistik og aktivitet på skolens broker. [Send besked](https://mqtt.mercantec.tech/explore#send)
åbner sendeværktøjet efter login med Mercantec Auth. [Elevguiden](https://mqtt.mercantec.tech/explore/guide)
er tilgængelig uden login.

Explore kører som en separat tjeneste på MainHost. Cloudflare Tunnel sender
domænet direkte til `localhost:3001`. Pensumserveren videresender kun
`/explore` og underliggende stier til Explore. Den bevarer præfikset,
login-cookies og browserens Origin. Pensum, `/api/health` og `/mqtt` er uændrede.

Explore lytter på `MQTT_EXPLORE_PROXY_ADDRESS` (Docker-broens gateway) med
`MQTT_EXPLORE_PROXY_ORIGIN=https://mqtt.mercantec.tech`. OAuth-klienten
`mqtt-explore` har returadressen `https://mqtt.mercantec.tech/explore/auth/callback`.
Lokale kopier af pensum og broker kan køre uden Explore.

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

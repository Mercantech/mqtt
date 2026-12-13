const express = require("express");
const http = require("http");
const path = require("path");
const aedes = require("aedes")();
const ws = require("ws");
const net = require("net");
const { setupExplore } = require("./explore");
const { startAccess } = require("./access");

const HTTP_PORT = process.env.HTTP_PORT || 3000;
const MQTT_PORT = process.env.MQTT_PORT || 1883;
const WS_PORT = process.env.WS_PORT || 8888;
const { APP_DOMAIN, BROKER_DOMAIN } = process.env;

const app = express();
const server = http.createServer(app);
const hasExplore = setupExplore(app, process.env);
const accessMode = startAccess(aedes, process.env);

app.use(express.static(path.join(__dirname, "..", "public")));

// Lokale kopier skal forbinde til deres egen broker, også på en anden port.
app.get("/mqtt-config.js", (req, res) => {
  const url = APP_DOMAIN && BROKER_DOMAIN && req.hostname === APP_DOMAIN
    ? `wss://${BROKER_DOMAIN}/mqtt`
    : null;
  res.set("Cache-Control", "no-store").type("js").send(
    `window.mqttWebSocketUrl = ${JSON.stringify(url)};\nwindow.mqttExploreEnabled = ${hasExplore(req)};`
  );
});

app.get("/api/health", (_req, res) => {
  res.json({
    status: "ok",
    mqtt: {
      tcp: MQTT_PORT,
      websocketPath: "/mqtt",
      websocketPort: WS_PORT,
      accessMode,
      ...(accessMode !== "off" && { tls: 8883 }),
    },
    http: HTTP_PORT,
  });
});

const HOST = "0.0.0.0";

/**
 * MQTT over WebSocket på samme HTTP-server (path /mqtt).
 * Så HTTPS-siden kan bruge wss://host/mqtt via Cloudflare/Traefik
 * uden Mixed Content (ws:// på port 8888 blokeres fra HTTPS).
 */
function attachMqttWs(wss, label, behindProxy = false) {
  wss.on("connection", (socket, req) => {
    const stream = ws.createWebSocketStream(socket, { objectMode: false });
    const remote = req.socket.remoteAddress;
    stream.mqttSecure = behindProxy &&
      [process.env.EXPLORE_PROXY_IP, process.env.MQTT_TLS_PROXY_IP].includes(remote) &&
      ["https", "wss"].includes(req.headers["x-forwarded-proto"]);
    aedes.handle(stream, req);
  });
  console.log(label);
}

const wsOnHttp = new ws.Server({ server, path: "/mqtt" });
attachMqttWs(
  wsOnHttp,
  `MQTT broker (WebSocket path) wss?://<host>/mqtt  (via HTTP ${HTTP_PORT})`,
  true
);

// Ekstra direkte WS-port til lokal HTTP-udvikling / ældre klienter
const wsDirect = new ws.Server({ port: WS_PORT, host: HOST });
attachMqttWs(
  wsDirect,
  `MQTT broker (WebSocket port) ws://localhost:${WS_PORT}`
);

server.listen(HTTP_PORT, HOST, () => {
  console.log(`Pensumserver kører på http://localhost:${HTTP_PORT}`);
});

const mqttServer = net.createServer(aedes.handle);
mqttServer.listen(MQTT_PORT, HOST, () => {
  console.log(`MQTT broker (TCP) kører på mqtt://localhost:${MQTT_PORT}`);
});

aedes.on("client", (client) => {
  console.log(`[MQTT] Klient tilsluttet: ${client ? client.id : "ukendt"}`);
});

aedes.on("clientDisconnect", (client) => {
  console.log(`[MQTT] Klient frakoblet: ${client ? client.id : "ukendt"}`);
});

aedes.on("publish", (packet, client) => {
  if (client) {
    console.log(
      `[MQTT] ${JSON.stringify(client.id)} → ${JSON.stringify(packet.topic)} (${packet.payload.length} bytes)`
    );
  }
});

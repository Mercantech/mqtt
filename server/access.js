const fs = require("node:fs");
const path = require("node:path");
const tls = require("node:tls");
const { timingSafeEqual } = require("node:crypto");
const express = require("express");
const { decideWrite, setupAcl } = require("./acl");

// This API only listens on the loopback-published port. Explore supplies the
// validated Mercantec Auth identity, never an identity from browser form data.
function projectApi({ projects, broker, mode, secret, domain }) {
  if (secret.length < 32) throw new Error("Missing project service key");
  const authorization = Buffer.from("Bearer " + secret);
  const api = express();
  api.disable("x-powered-by");
  api.use((req, res, next) => {
    res.set("Cache-Control", "private, no-store");
    const header = Buffer.from(req.headers.authorization || "");
    if (header.length !== authorization.length || !timingSafeEqual(header, authorization)) {
      return res.status(403).json({ error: "Ingen adgang." });
    }
    next();
  });
  api.use(express.json({ limit: "160kb", inflate: false }));
  api.post("/projects", (req, res) => {
    const { user, body } = req.body;
    if (body === null) {
      return res.json({ ...projects.list(user), mode, domain });
    }
    res.json(projects.act(user, body));
  });
  // Aedes' internal publish does not call authorizePublish. Apply the same
  // rule here before delivering a message on behalf of an Explore user.
  api.post("/publish", (req, res) => {
    const { user, body } = req.body;
    const { topic, encoding, payload, qos } = body || {};
    if (typeof user?.sub !== "string" || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(user.sub)) {
      return res.status(401).json({ error: "Log ind igen." });
    }
    if (typeof topic !== "string" || !topic || topic.length > 512 || topic.startsWith("$") ||
        /[+#\0]/.test(topic) || typeof payload !== "string" ||
        !["utf8", "base64"].includes(encoding) || ![0, 1, 2].includes(qos)) {
      return res.status(400).json({ error: "Kontrollér topic, payload og QoS." });
    }
    const data = Buffer.from(payload, encoding);
    if (data.length > 16384) return res.status(413).json({ error: "Payload er for stor." });
    const warning = decideWrite(projects, { sub: user.sub }, topic);
    if (warning) {
      projects.recordDenied({
        root: topic.split("/", 1)[0], topic, clientId: "Explore · " + user.name,
        kind: "explore", reason: warning,
      });
      if (mode === "enforce") return res.status(403).json({ error: warning });
    }
    broker.publish({ cmd: "publish", topic, payload: data, qos, retain: false }, error => {
      if (error) return res.status(503).json({ error: "Brokeren kunne ikke sende beskeden." });
      res.json({ topic, bytes: data.length, qos, warning });
    });
  });
  api.use((err, req, res, next) => {
    if (err.type) return res.status(400).json({ error: "Ugyldig anmodning." });
    if (err.status >= 400 && err.status < 500) return res.status(err.status).json({ error: err.message });
    res.status(500).json({ error: "Projektændringen kunne ikke gemmes." });
  });
  return api;
}

function startAccess(broker, env) {
  const mode = env.MQTT_ACCESS_MODE || "off";
  if (mode === "off") return mode;
  if (!["audit", "enforce"].includes(mode)) throw new Error("Invalid MQTT_ACCESS_MODE");
  const dir = env.MQTT_ACCESS_DIR || "/run/mqtt-access";
  const read = filename => fs.readFileSync(path.join(dir, filename), "utf8").trim();
  const certificate = () => ({ cert: read("fullchain.pem"), key: read("privkey.pem"), minVersion: "TLSv1.2" });
  const { createProjects } = require("./projects");
  const projects = createProjects(env.MQTT_PROJECTS_DB || "/var/lib/mqtt-projects/projects.sqlite");
  setupAcl(broker, projects, mode);
  const service = projectApi({ projects, broker, mode, secret: read("projects.key"), domain: env.BROKER_DOMAIN });
  service.listen(3094, env.MQTT_PROJECTS_BIND || "127.0.0.1");
  const secure = tls.createServer(certificate(), socket => {
    socket.mqttSecure = true;
    broker.handle(socket);
  });
  secure.listen(8883, "0.0.0.0");
  process.on("SIGHUP", () => {
    try { secure.setSecureContext(certificate()); }
    catch { console.error("MQTT TLS kunne ikke genindlæses. Tidligere certifikat er stadig aktivt."); }
  });
  process.once("exit", () => projects.close());
  console.log("MQTT projektkontrol: " + mode + " · TLS på 8883");
  return mode;
}

module.exports = { projectApi, startAccess };

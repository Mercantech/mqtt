const INVALID_TOPIC = "Ugyldigt MQTT-topic";

function rootOf(topic) {
  return topic.split("/", 1)[0];
}

// Samme beslutning bruges for enheder på brokeren og brugere i Explore.
function decideWrite(projects, identity, topic) {
  if (typeof topic !== "string" || !topic || /[+#\0]/.test(topic)) return INVALID_TOPIC;
  if (topic.startsWith("$")) return "Systemtopics er skrivebeskyttede";
  if (topic === "demo/hej" || /^demo\/(lab|opla)\/[^/]/.test(topic)) return null;

  const root = rootOf(topic);
  if (!root || /^(demo|system)$/i.test(root)) return "Stien er ikke åben for publicering";
  if (identity?.sub) {
    return projects.canWrite(identity.sub, root) ? null : "Du har ikke skriveadgang til projektet";
  }
  if (!identity?.username) return "Der mangler en projektnøgle";
  if (identity.root !== root) return "Nøglen tilhører en anden projektsti";
  return projects.deviceActive(identity.username, root) ? null : "Projektet eller nøglen er inaktiv";
}

function setupAcl(aedes, projects, mode) {
  if (mode !== "audit" && mode !== "enforce") throw new Error("Ukendt MQTT-adgangstilstand");

  // ClientId vælges frit af klienten. Kun den godkendte forbindelse får rettigheder.
  const sessions = new WeakMap();
  const pending = new Map();
  function check(client, topic, kind, previousReason) {
    const reason = decideWrite(projects, sessions.get(client)?.identity, topic);
    // CONNECT og PUBREL skal ikke tælle samme besked to gange i audit.
    if (reason && reason !== previousReason) {
      projects.recordDenied({ root: rootOf(topic), topic, clientId: client?.id || "", reason, kind });
    }
    return reason;
  }

  function blocked(topic, reason) {
    // $-topics er reserveret af MQTT, også når vi kun observerer gamle klienter.
    return reason && (mode === "enforce" || reason === INVALID_TOPIC || topic.startsWith("$"));
  }

  aedes.preConnect = (client, packet, done) => {
    sessions.set(client, { will: packet.will, identity: null });
    done(null, true);
  };

  aedes.authenticate = (client, username, password, done) => {
    const session = sessions.get(client);
    const reject = reason => {
      projects.recordDenied({ root: "", topic: "", clientId: client.id, reason, kind: "connect" });
      done(null, false);
    };
    if (Buffer.isBuffer(username)) username = username.toString("utf8");
    if (typeof username === "string" && /^device-[0-9a-f]{24}$/.test(username)) {
      if (client.conn.mqttSecure !== true) return reject("Projektnøgler kræver TLS eller WSS");
      const root = projects.lookupDevice(username, password);
      if (!root) return reject("Ugyldig eller inaktiv projektnøgle");
      session.identity = { username, root };
    }
    // Aedes 0.51 bruger et almindeligt objekt som klientregister.
    if (Object.hasOwn(Object.prototype, client.id)) return reject("Reserveret klient-id");
    const active = aedes.clients[client.id];
    if (active && sessions.get(active)?.identity?.username !== session.identity?.username) {
      return reject("Klient-id bruges af en anden forbindelse");
    }
    if (session.will) {
      session.willReason = check(client, session.will.topic, "will");
      if (blocked(session.will.topic, session.willReason)) return done(null, false);
    }
    const previous = pending.get(client.id);
    if (client.clean || previous?.username !== session.identity?.username) pending.delete(client.id);
    done(null, true);
  };

  aedes.authorizePublish = (client, packet, done) => {
    const session = sessions.get(client);
    const will = !client || !!packet.clientId || packet === session?.will;
    // Et forældet testamente må aldrig arve rettigheder fra et genbrugt klient-id.
    const owner = will && packet !== session?.will ? null : client;
    const reason = check(owner, packet.topic, will ? "will" : "publish", will ? session?.willReason : null);
    if (blocked(packet.topic, reason)) return done(new Error(reason));
    if (!will && packet.qos === 2) {
      let state = pending.get(client.id);
      if (!state) {
        state = { username: session.identity?.username, ids: new Map() };
        pending.set(client.id, state);
      }
      state.ids.set(packet.messageId, reason);
    }
    done(null);
  };

  // Aedes 0.51 sender QoS 2 direkte fra persistence ved PUBREL uden at kalde
  // authorizePublish igen. Tjek derfor både sessionen og den aktuelle adgang her.
  const store = aedes.persistence;
  const getPacket = store.incomingGetPacket.bind(store);
  store.incomingGetPacket = (client, request, done) => {
    const state = pending.get(client.id);
    if (!state || state.username !== sessions.get(client)?.identity?.username ||
        !state.ids.has(request.messageId)) {
      return done(new Error("Ukendt MQTT-session eller besked"));
    }
    const previousReason = state.ids.get(request.messageId);
    state.ids.delete(request.messageId);
    if (!state.ids.size) pending.delete(client.id);
    getPacket(client, request, (error, packet) => {
      if (error) return done(error);
      const reason = check(client, packet.topic, "publish", previousReason);
      if (blocked(packet.topic, reason)) {
        return store.incomingDelPacket(client, packet, () => done(new Error(reason)));
      }
      done(null, packet);
    });
  };
  aedes.on("clientDisconnect", client => {
    if (client.clean) pending.delete(client.id);
  });
}

module.exports = { decideWrite, setupAcl };

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { promisify } = require("node:util");
const { randomUUID } = require("node:crypto");
const net = require("node:net");
const mqtt = require("mqtt");
const createBroker = require("aedes");
const { decideWrite, setupAcl } = require("../server/acl");
const { createProjects } = require("../server/projects");

const username = "device-" + "7".repeat(24);
const device = { username, password: "lokal-test" };

function fakeProjects() {
  return {
    active: true,
    denied: [],
    canWrite(sub, root) { return this.active && sub === "member" && root === "hold2"; },
    deviceActive(user, root) { return this.active && user === username && root === "hold2"; },
    lookupDevice(user, pass) {
      return this.deviceActive(user, "hold2") && pass?.toString() === device.password ? "hold2" : null;
    },
    recordDenied(event) { this.denied.push(event); },
  };
}

test("Kun godkendte medlemmer og egne enheder kan skrive på projektets præcise rod", () => {
  const projects = fakeProjects();
  for (const identity of [{ sub: "member" }, { username, root: "hold2" }]) {
    for (const topic of ["hold2", "hold2/hus/temperatur"]) {
      assert.equal(decideWrite(projects, identity, topic), null);
    }
    for (const topic of ["hold20/temp", "Hold2/temp", "/hold2/temp", "hold2/+", "hold2/#", "$SYS/status"]) {
      assert.ok(decideWrite(projects, identity, topic));
    }
    projects.active = false;
    assert.ok(decideWrite(projects, identity, "hold2/temp"));
    projects.active = true;
  }
  assert.ok(decideWrite(projects, { sub: "other" }, "hold2/temp"));
  for (const topic of ["demo/lab/will", "demo/opla/cmd/led/0", "demo/hej"]) {
    assert.equal(decideWrite(projects, null, topic), null);
  }
  for (const topic of ["demo/hej/ekstra", "demo/lab", "demo/opla2/x", "demo/nyt", "hold2/temp"]) {
    assert.ok(decideWrite(projects, null, topic));
  }
});

// Rigtig MQTT 3.1.1 over loopback. Kun transportens TLS-markering simuleres.
async function fixture(t, mode, projects = fakeProjects()) {
  const broker = createBroker();
  setupAcl(broker, projects, mode);
  const clients = [];
  const servers = [false, true].map(secure => net.createServer(socket => {
    socket.mqttSecure = secure;
    broker.handle(socket);
  }).listen(0, "127.0.0.1"));
  t.after(async () => {
    for (const c of clients) c.end(true);
    await new Promise(resolve => broker.close(resolve));
    for (const s of servers) s.close();
    projects.close?.();
  });
  await Promise.all(servers.map(s => once(s, "listening")));
  async function connect(options = {}, secure = false) {
    const port = servers[Number(secure)].address().port;
    const c = mqtt.connect("mqtt://127.0.0.1:" + port, {
      reconnectPeriod: 0, connectTimeout: 2000, protocolVersion: 4, ...options,
    });
    clients.push(c);
    await once(c, "connect");
    return c;
  }
  return { broker, projects, connect };
}

test("Ekstern MQTT skal have godkendt rod og aktiv nøgle før første publicering", { timeout: 8000 }, async t => {
  const { connect, projects, broker } = await fixture(t, "enforce", createProjects(":memory:"));
  const student = { sub: randomUUID(), roles: ["User"] };
  const admin = { sub: randomUUID(), roles: ["Admin"] };
  const root = "h3-drivhus";
  const topic = root + "/sensor/temperatur";
  const reader = await connect();
  await reader.subscribeAsync(root + "/#");
  const delivered = [];
  broker.on("publish", packet => {
    if (!packet.topic.startsWith("$")) delivered.push(packet.topic);
  });
  async function denied(client, path) {
    const closed = once(client, "close");
    client.publish(path, "afvis", { qos: 1, retain: true });
    await closed;
  }
  await denied(await connect(), topic);
  assert.equal(projects.list(admin).projects.length, 0);
  projects.act(student, { action: "request", root, title: "Drivhus" });
  await denied(await connect({}, true), topic);
  assert.throws(() => projects.act(student, { action: "device", root, label: "sensor" }), /godkendt/);
  projects.act(admin, { action: "approve", root });
  await denied(await connect(), topic);
  assert.deepEqual(delivered, []);
  const key = projects.act(student, { action: "device", root, label: "sensor" });
  const sensor = await connect(key, true);
  const received = once(reader, "message");
  await sensor.publishAsync(topic, "22", { qos: 1 });
  assert.equal((await received)[1].toString(), "22");
  await denied(sensor, root + "2/sensor/temperatur");
  const connected = await connect(key, true);
  projects.act(student, { action: "revokeDevice", root, username: key.username });
  await denied(connected, topic);
  assert.deepEqual(delivered, [topic]);
  assert.equal(projects.list(admin).audit.reduce((n, row) => n + row.count, 0), 5);
});

test("Audit lader ældre enheder skrive og registrerer kun metadata", { timeout: 5000 }, async t => {
  const { connect, projects } = await fixture(t, "audit");
  const reader = await connect();
  await reader.subscribeAsync("#");
  const old = await connect({ username: "legacy", password: "old-password" });
  const received = once(reader, "message");
  await old.publishAsync("gammel/temp", "hemmelig tekst", { qos: 2 });
  assert.equal((await received)[0], "gammel/temp");
  assert.equal(projects.denied.length, 1);
  assert.deepEqual(Object.keys(projects.denied[0]).sort(), ["clientId", "kind", "reason", "root", "topic"]);
  assert.equal(projects.denied[0].root, "gammel");
  assert.doesNotMatch(JSON.stringify(projects.denied), /hemmelig|old-password/);
  const closed = once(old, "close");
  old.publish("$SYS/ulovlig", "x");
  await closed;
  assert.equal(projects.denied.at(-1).topic, "$SYS/ulovlig");
  await assert.rejects(connect(device), /authorized/i);
  await assert.rejects(connect({ username, password: "forkert" }, true), /authorized/i);
});

test("Enforce tillader åben læsning og retained, men afviser forkert rod og tilbagekaldt nøgle", { timeout: 5000 }, async t => {
  const { connect, projects } = await fixture(t, "enforce");
  const writer = await connect({ ...device, clientId: "sensor" }, true);
  await assert.rejects(connect({ clientId: "sensor" }), /authorized/i);
  await writer.publishAsync("hold2/temp", "21", { qos: 2, retain: true });
  const reader = await connect();
  const retained = once(reader, "message");
  await reader.subscribeAsync("#");
  const [topic, value, packet] = await retained;
  assert.equal(topic, "hold2/temp");
  assert.equal(value.toString(), "21");
  assert.equal(packet.retain, true);
  for (const [client, path] of [[reader, "hold2/temp"], [writer, "hold20/temp"]]) {
    const closed = once(client, "close");
    client.publish(path, "", { retain: true, qos: 1 });
    await closed;
    assert.equal(projects.denied.at(-1).topic, path);
  }
  const next = await connect(device, true);
  projects.active = false;
  const closed = once(next, "close");
  next.publish("hold2/temp", "22");
  await closed;
  assert.match(projects.denied.at(-1).reason, /inaktiv/);
  const late = await connect();
  const original = once(late, "message");
  await late.subscribeAsync("hold2/#");
  assert.equal((await original)[1].toString(), "21");
});

test("Last Will kræver skriveadgang både ved CONNECT og ved afbrydelse", { timeout: 5000 }, async t => {
  const { connect, projects, broker } = await fixture(t, "enforce");
  const will = { topic: "hold2/status", payload: "offline", retain: true, qos: 1 };
  await assert.rejects(connect({ will }), /authorized/i);
  const reader = await connect();
  await reader.subscribeAsync("#");
  const demo = await connect({ will: { ...will, topic: "demo/lab/will" } });
  const message = once(reader, "message");
  demo.end(true);
  assert.equal((await message)[0], "demo/lab/will");
  const deviceClient = await connect({ ...device, will }, true);
  projects.active = false;
  const disconnected = once(broker, "clientDisconnect");
  deviceClient.end(true);
  await disconnected;
  assert.equal(projects.denied.at(-1).kind, "will");
  assert.match(projects.denied.at(-1).reason, /inaktiv/);
});

test("QoS 2 tjekkes på ny ved PUBREL efter suspension", { timeout: 5000 }, async t => {
  const { connect, projects, broker } = await fixture(t, "enforce");
  const sender = await connect(device, true);
  const published = [];
  broker.on("publish", p => { if (!p.topic.startsWith("$")) published.push(p.topic); });
  sender.on("packetreceive", packet => {
    if (packet.cmd === "pubrec") projects.active = false;
  });
  const closed = once(sender, "close");
  sender.publish("hold2/status", "må ikke gemmes", { qos: 2, retain: true });
  await closed;
  assert.deepEqual(published, []);
  assert.match(projects.denied.at(-1).reason, /inaktiv/);
});

test("Kun samme enhed i en genoptaget session kan færdiggøre en QoS 2-besked", async t => {
  const { broker } = await fixture(t, "enforce");
  const store = broker.persistence;
  const message = { topic: "hold2/temp", payload: Buffer.from("21"), qos: 2, messageId: 7 };
  const resume = async (id, credentials, clean) => {
    const client = { id, conn: { mqttSecure: true }, clean };
    await promisify(broker.preConnect)(client, {});
    assert.ok(await promisify(broker.authenticate)(client, credentials?.username, credentials?.password));
    return client;
  };
  for (const [id, credentials, clean] of [["samme", device, false], ["fremmed", null, false], ["ny", device, true]]) {
    const first = await resume(id, device, false);
    await promisify(broker.authorizePublish)(first, message);
    await promisify(store.incomingStorePacket.bind(store))(first, message);
    broker.emit("clientDisconnect", first);
    const second = await resume(id, credentials, clean);
    const release = promisify(store.incomingGetPacket)(second, message);
    if (id === "samme") assert.equal((await release).topic, message.topic);
    else await assert.rejects(release, /session/);
  }
});

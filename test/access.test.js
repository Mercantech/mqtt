const { test } = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID, randomBytes } = require("node:crypto");
const { once } = require("node:events");
const { createProjects } = require("../server/projects");
const { projectApi } = require("../server/access");

for (const mode of ["audit", "enforce"]) {
  test("Explore og brokeren bruger samme projektgrænser i " + mode, async t => {
    const secret = randomBytes(32).toString("hex");
    const projects = createProjects(":memory:");
    const messages = [];
    const broker = { publish(packet, cb) { messages.push(packet.topic); cb(); } };
    const student = { sub: randomUUID(), name: "Elev", roles: ["User"] };
    const teacher = { sub: randomUUID(), name: "Underviser", roles: ["Underviser"] };
    const server = projectApi({ projects, broker, secret, mode }).listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => { server.close(); projects.close(); });
    const post = async (path, user, body, key = secret) => {
      const r = await fetch("http://127.0.0.1:" + server.address().port + path, {
        method: "POST",
        headers: { authorization: "Bearer " + key, "content-type": "application/json" },
        body: JSON.stringify({ user, body }),
      });
      return { status: r.status, data: await r.json() };
    };
    assert.equal((await post("/projects", teacher, null, "wrong")).status, 403);
    const root = "h3-test";
    assert.equal((await post("/projects", student, { action: "request", root, title: "Test" })).status, 200);
    const approve = { action: "approve", root, user: teacher, roles: ["Admin"] };
    assert.equal((await post("/projects", student, approve)).status, 403);
    assert.equal((await post("/projects", teacher, approve)).status, 200);
    const send = (user, topic) => post("/publish", user, { topic, qos: 1, encoding: "utf8", payload: "lokal" });
    assert.equal((await send(student, root + "/first")).data.warning, null);
    assert.equal((await send(student, "$SYS/admin")).status, 400);
    for (const [user, topic] of [[student, root + "2/sensor"], [teacher, root + "/sensor"]]) {
      const r = await send(user, topic);
      assert.equal(r.status, mode === "audit" ? 200 : 403);
      assert.ok(r.data.warning || r.data.error);
    }
    assert.equal(messages.length, mode === "audit" ? 3 : 1);
    assert.equal((await post("/projects", student, null)).data.audit.length, 0);
    const report = (await post("/projects", teacher, null)).data;
    assert.equal(report.audit.length, 2);
    assert.equal(report.mode, mode);
    assert.equal(JSON.stringify(report).includes("lokal"), false);
  });
}

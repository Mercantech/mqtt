const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { createProjects } = require("../server/projects");

const user = (name, ...roles) => ({ sub: randomUUID(), name, roles });
const owner = user("Projektleder", "User");
const member = user("Gruppemedlem", "User");
const teacher = user("Lærer", "Underviser");
const admin = user("Administrator", "Admin");
const root = "Hold_3-lys";
const request = { root, action: "request", title: "Lysstyring" };

function setup(t, approved = false) {
  const db = createProjects(":memory:");
  t.after(() => db.close());
  if (approved) {
    db.act(owner, request);
    db.act(teacher, { root, action: "approve" });
  }
  return db;
}

test("kun Admin og Underviser kan behandle anmodninger, og de får ikke selv skriveret", t => {
  const db = setup(t);
  assert.throws(() => db.list({ sub: "ikke-guid", roles: ["Admin"] }), { status: 401 });
  db.act(owner, { ...request, ownerSub: admin.sub, roles: ["Admin"], status: "approved" });
  assert.equal(db.list(owner).projects[0].ownerSub, owner.sub);
  assert.equal(db.canWrite(owner.sub, root), false);
  assert.deepEqual(db.list(member).projects, []);
  for (const role of ["User", "Teacher", "Administrator", "EquipmentManager", "SuperAdmin", "Admin "]) {
    const viewer = user(role, role);
    assert.equal(db.list(viewer).me.canApprove, false);
    assert.throws(() => db.act(viewer, { root, action: "approve" }), { status: 403 });
  }
  assert.throws(() => db.act(owner, { root, action: "device", label: "Opla" }), { status: 409 });
  assert.equal(db.list(user("En anden", "User", "UNDERVISER")).me.canApprove, true);
  db.act(admin, { root, action: "approve" });
  assert.equal(db.canWrite(owner.sub.toUpperCase(), root), true);
  assert.equal(db.canWrite(owner.sub, root.toLowerCase()), false);
  assert.equal(db.canWrite(owner.sub, root + "/andet"), false);
  assert.equal(db.canWrite(admin.sub, root), false);
  assert.throws(() => db.act(teacher, { root, action: "device", label: "Skærm" }), { status: 403 });
  assert.throws(() => db.act(teacher, { root, action: "reject" }), { status: 409 });
});

test("en rod er et unikt, gyldigt topic-niveau, og afslag frigiver navnet", t => {
  const db = setup(t);
  for (const bad of [null, 34, "a", "to ord", "/", "a/b", "_lys", "+", "#", "$SYS", "DEMO", "system", "x".repeat(49)]) {
    assert.throws(() => db.act(owner, { ...request, root: bad }), { status: 400 });
  }
  db.act(owner, request);
  assert.throws(() => db.act(member, request), { status: 409 });
  db.act(teacher, { root, action: "reject", note: "Vælg en mere præcis sti" });
  assert.equal(db.list(owner).projects[0].decisionNote, "Vælg en mere præcis sti");
  assert.throws(() => db.act(member, { ...request, title: "" }), { status: 400 });
  assert.equal(db.list(owner).projects[0].status, "rejected");
  db.act(member, request);
  db.act(teacher, { root, action: "approve" });
  assert.equal(db.canWrite(member.sub, root), true);
  assert.equal(db.canWrite(owner.sub, root), false);
  assert.deepEqual(db.list(owner).projects, []);
});

test("invitationen kan bruges én gang, og fjernelse stopper adgangen", t => {
  const db = setup(t, true);
  const { code } = db.act(owner, { root, action: "invite" });
  const join = { action: "join", code };
  assert.throws(() => db.act(owner, join), { status: 409 });
  db.act(member, join);
  assert.throws(() => db.act(admin, join), { status: 400 });
  assert.equal(db.canWrite(member.sub, root), true);
  assert.equal(db.list(member).projects[0].members.length, 2);
  assert.throws(() => db.act(member, { root, action: "invite" }), { status: 403 });
  assert.throws(() => db.act(owner, { root, action: "removeMember", sub: owner.sub }), { status: 409 });
  db.act(owner, { root, action: "removeMember", sub: member.sub });
  assert.equal(db.canWrite(member.sub, root), false);
  assert.deepEqual(db.list(member).projects, []);
});

test("suspension spærrer gruppen og eksisterende enheder, og tilbagekaldelse er permanent", t => {
  const db = setup(t, true);
  const invite = db.act(owner, { action: "invite", root });
  const { username, password } = db.act(owner, { root, action: "device", label: "Sensor 1" });
  assert.equal(db.lookupDevice(username, "x".repeat(43)), null);
  assert.equal(db.lookupDevice(username, Buffer.from(password)), root);
  assert.equal(db.deviceActive(username, "andet"), false);
  assert.equal(db.deviceActive(username, root), true);
  assert.throws(() => db.act(owner, { root, action: "suspend" }), { status: 403 });
  db.act(teacher, { root, action: "suspend" });
  assert.equal(db.deviceActive(username, root), false);
  assert.equal(db.lookupDevice(username, password), null);
  assert.equal(db.canWrite(owner.sub, root), false);
  db.act(admin, { root, action: "resume" });
  assert.throws(() => db.act(member, { ...invite, action: "join" }), { status: 400 });
  assert.equal(db.deviceActive(username, root), true);
  assert.equal(db.canWrite(owner.sub, root), true);
  db.act(member, { ...db.act(owner, { root, action: "invite" }), action: "join" });
  assert.deepEqual(db.list(member).projects[0].devices, []);
  assert.equal(db.list(admin).projects[0].devices.length, 1);
  assert.throws(() => db.act(member, { root, action: "revokeDevice", username }), { status: 403 });
  db.act(teacher, { root, action: "revokeDevice", username });
  assert.equal(db.lookupDevice(username, password), null);
  assert.equal(db.deviceActive(username, root), false);
  assert.deepEqual(db.list(owner).projects[0].devices, []);
});

test("projekt, nøglehash og optælling overlever genstart uden at gemme koder eller payloads", t => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "mqtt-projects-"));
  let reopened;
  t.after(() => {
    reopened?.close();
    fs.rmSync(folder, { recursive: true, force: true });
  });
  const file = path.join(folder, "projects.sqlite");
  const db = createProjects(file);
  db.act(owner, request);
  db.act(teacher, { root, action: "approve" });
  const { code } = db.act(owner, { root, action: "invite" });
  const { username, password } = db.act(owner, { root, action: "device", label: "Sensor 2" });
  const event = { root, topic: root + "/lys", clientId: "sensor", kind: "publish", reason: "mangler adgang", payload: "privat-indhold" };
  db.recordDenied(event);
  db.recordDenied(event);
  db.close();
  const bytes = fs.readFileSync(file);
  for (const secret of [event.payload, password, code]) assert.equal(bytes.includes(secret), false);
  reopened = createProjects(file);
  assert.equal(reopened.lookupDevice(username, password), root);
  reopened.act(member, { action: "join", code });
  assert.equal(reopened.canWrite(member.sub, root), true);
  assert.deepEqual(reopened.list(owner).audit, []);
  reopened.recordDenied(event);
  const report = reopened.list(teacher);
  assert.equal(report.audit[0].count, 3);
  assert.equal(typeof report.audit[0].lastAt, "number");
  for (const secret of [event.payload, password, code]) assert.equal(JSON.stringify(report).includes(secret), false);
});

test("udløbne invitationer afvises, og audit afgrænses i både tid og antal", t => {
  const db = setup(t, true);
  const now = Date.now();
  const { code } = db.act(owner, { root, action: "invite" });
  t.mock.method(Date, "now", () => now + 16 * 60000);
  assert.throws(() => db.act(member, { action: "join", code }), { status: 400 });
  const event = { root, topic: root + "/lys", reason: "mangler adgang", kind: "publish" };
  for (let i = 0; i < 510; i++) db.recordDenied({ ...event, clientId: String(i) });
  assert.equal(db.list(teacher).audit.length, 500);
  Date.now.mock.mockImplementation(() => now + 8 * 86400000);
  assert.deepEqual(db.list(teacher).audit, []);
});

const { createHash, randomBytes, timingSafeEqual } = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");

const GUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const ROOT = /^[A-Za-z0-9][A-Za-z0-9_-]{1,47}$/;
const APPROVERS = new Set(["admin", "underviser"]);
const INVITE_LIFETIME = 15 * 60 * 1000;
const AUDIT_LIFETIME = 7 * 24 * 60 * 60 * 1000;
const AUDIT_LIMIT = 500;
const TRANSITIONS = new Map([
  ["approve", ["pending", "approved"]], ["reject", ["pending", "rejected"]],
  ["suspend", ["approved", "suspended"]], ["resume", ["suspended", "approved"]],
]);

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function text(value, label, max, optional = false) {
  if (optional && value == null) return "";
  if (typeof value !== "string" || (!optional && !value.trim()) ||
      value.trim().length > max || value.includes("\0")) {
    fail(400, `${label} skal være på ${optional ? 0 : 1}–${max} tegn.`);
  }
  return value.trim();
}

// Identiteten kommer udelukkende fra den verificerede Mercantec Auth-session.
function identity(user) {
  if (typeof user?.sub !== "string" || !GUID.test(user.sub)) fail(401, "Log ind med Mercantec Auth.");
  return {
    sub: user.sub.toLowerCase(),
    name: typeof user.name === "string" && user.name.trim() ? user.name.trim().slice(0, 120) : "Bruger",
    canApprove: Array.isArray(user.roles) && user.roles.some(
      role => typeof role === "string" && APPROVERS.has(role.toLowerCase())
    ),
  };
}

// Koder og enhedsnøgler er tilfældige med hhv. 144 og 256 bits entropi.
const digest = value => createHash("sha256").update(value).digest();

function createProjects(filename) {
  const db = new DatabaseSync(filename);
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS projects (
      root TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT NOT NULL,
      ownerSub TEXT NOT NULL, ownerName TEXT NOT NULL, createdAt INTEGER NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('pending','approved','rejected','suspended')),
      decisionNote TEXT NOT NULL DEFAULT '', decidedBy TEXT, decidedAt INTEGER
    );
    CREATE TABLE IF NOT EXISTS members (
      root TEXT REFERENCES projects(root) ON DELETE CASCADE,
      sub TEXT NOT NULL, name TEXT NOT NULL, PRIMARY KEY (root,sub)
    );
    CREATE INDEX IF NOT EXISTS member_projects ON members(sub,root);
    CREATE TABLE IF NOT EXISTS devices (
      username TEXT PRIMARY KEY, root TEXT NOT NULL REFERENCES projects(root) ON DELETE CASCADE,
      label TEXT NOT NULL, digest BLOB NOT NULL, createdAt INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS project_devices ON devices(root);
    CREATE TABLE IF NOT EXISTS invites (
      digest BLOB PRIMARY KEY, root TEXT NOT NULL REFERENCES projects(root) ON DELETE CASCADE,
      expiresAt INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS audit (
      root TEXT NOT NULL, topic TEXT NOT NULL, clientId TEXT NOT NULL,
      reason TEXT NOT NULL, kind TEXT NOT NULL, count INTEGER NOT NULL, lastAt INTEGER NOT NULL,
      PRIMARY KEY (root,topic,clientId,reason,kind)
    );
    CREATE INDEX IF NOT EXISTS audit_latest ON audit(lastAt DESC);
  `);

  // MQTT-forbindelser kontrolleres også efter tilslutning. Kun denne proces
  // ændrer enhederne, så hver publish kan kontrolleres uden diskadgang.
  const active = new Map();
  const activeDevices = db.prepare(`
    SELECT username, root, digest FROM devices JOIN projects USING(root)
    WHERE status='approved' AND (? IS NULL OR root=?)
  `);
  function refreshDevices(root = null) {
    for (const [username, device] of active) {
      if (device.root === root) active.delete(username);
    }
    for (const d of activeDevices.all(root, root)) active.set(d.username, d);
  }
  refreshDevices();

  function lookupDevice(username, password) {
    if (Buffer.isBuffer(username)) username = username.toString("utf8");
    const device = active.get(username);
    if (!device || (typeof password !== "string" && !Buffer.isBuffer(password)) ||
        password.length !== 43) return null;
    return timingSafeEqual(digest(password), device.digest) ? device.root : null;
  }

  function deviceActive(username, root) {
    if (Buffer.isBuffer(username)) username = username.toString("utf8");
    return typeof root === "string" && active.get(username)?.root === root;
  }

  const allowed = db.prepare(`
    SELECT 1 FROM members JOIN projects USING(root)
    WHERE sub=? AND root=? AND status='approved'
  `);
  function canWrite(sub, root) {
    return typeof sub === "string" && GUID.test(sub) && typeof root === "string" &&
      !!allowed.get(sub.toLowerCase(), root);
  }

  // Gentagne afvisninger samles i hukommelsen. Ingen payload, kode eller
  // adgangsnøgle indgår i optællingen. Begræns både kø og historik.
  const pending = new Map();
  const countDenied = db.prepare(`
    INSERT INTO audit (root,topic,clientId,reason,kind,count,lastAt) VALUES (?,?,?,?,?,?,?)
    ON CONFLICT(root,topic,clientId,reason,kind) DO UPDATE SET
      count=count+excluded.count, lastAt=excluded.lastAt
  `);
  const field = (value, size) => typeof value === "string" ? value.slice(0, size).replaceAll("\0", "") : "";
  function recordDenied({ root, topic, clientId, reason, kind }) {
    const fields = [field(root, 64), field(topic, 256), field(clientId, 96), field(reason, 120), field(kind, 32)];
    const key = JSON.stringify(fields);
    if (!pending.has(key) && pending.size >= AUDIT_LIMIT) pending.delete(pending.keys().next().value);
    pending.set(key, { fields, count: (pending.get(key)?.count || 0) + 1, lastAt: Date.now() });
  }

  function transaction(fn) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  function flush() {
    if (!pending.size) return;
    transaction(() => {
      db.prepare("DELETE FROM audit WHERE lastAt < ?").run(Date.now() - AUDIT_LIFETIME);
      for (const { fields, count, lastAt } of pending.values()) countDenied.run(...fields, count, lastAt);
      db.prepare("DELETE FROM audit WHERE rowid IN (SELECT rowid FROM audit ORDER BY lastAt DESC LIMIT -1 OFFSET ?)")
        .run(AUDIT_LIMIT);
    });
    pending.clear();
  }
  const timer = setInterval(() => {
    try { flush(); } catch { console.error("Kunne ikke gemme MQTT-afvisninger."); }
  }, 3000);
  timer.unref();

  function list(user) {
    const me = identity(user);
    const projects = db.prepare(`
      SELECT root,title,description,status,ownerSub,ownerName,createdAt,decisionNote FROM projects
      WHERE ? OR root IN (SELECT root FROM members WHERE sub=?)
      ORDER BY status='pending' DESC, createdAt DESC, root
    `).all(Number(me.canApprove), me.sub);
    const members = db.prepare("SELECT sub,name FROM members WHERE root=? ORDER BY name");
    const devices = db.prepare("SELECT username,label,createdAt FROM devices WHERE root=? ORDER BY createdAt DESC");
    for (const project of projects) {
      project.members = members.all(project.root);
      project.devices = me.canApprove || project.ownerSub === me.sub ? devices.all(project.root) : [];
    }
    let audit = [];
    if (me.canApprove) {
      flush();
      audit = db.prepare("SELECT * FROM audit WHERE lastAt >= ? ORDER BY lastAt DESC").all(Date.now() - AUDIT_LIFETIME);
    }
    return { me, projects, audit };
  }

  function addMember(root, me) {
    db.prepare("INSERT INTO members(root,sub,name) VALUES (?,?,?)").run(root, me.sub, me.name);
  }

  function change(me, body) {
    const { action, root } = body;
    const now = Date.now();
    if (action === "join") {
      const code = text(body.code, "Invitationskoden", 24);
      const key = digest(code);
      const invite = db.prepare(`
        SELECT root FROM invites JOIN projects USING(root)
        WHERE digest=? AND expiresAt>? AND status='approved'
      `).get(key, now);
      if (!invite) fail(400, "Invitationskoden er ugyldig eller udløbet.");
      if (canWrite(me.sub, invite.root)) fail(409, "Du er allerede medlem af projektet.");
      addMember(invite.root, me);
      db.prepare("DELETE FROM invites WHERE digest=?").run(key);
      return {};
    }

    if (typeof root !== "string" || !ROOT.test(root) || /^(demo|system)$/i.test(root)) {
      fail(400, "Vælg en ledig projektsti på 2–48 tegn. Brug bogstaver fra A til Z, tal, _ eller - og start med et bogstav eller tal. Demo og system er reserveret.");
    }
    const p = db.prepare("SELECT status,ownerSub FROM projects WHERE root=?").get(root);
    if (action === "request") {
      if (p && p.status !== "rejected") fail(409, "Projektstien er allerede i brug eller afventer godkendelse.");
      const title = text(body.title, "Projektnavnet", 100);
      const description = text(body.description, "Beskrivelsen", 500, true);
      if (db.prepare("SELECT COUNT(*) AS n FROM projects WHERE ownerSub=? AND status='pending'").get(me.sub).n >= 10) {
        fail(409, "Du kan have højst 10 anmodninger til godkendelse ad gangen.");
      }
      if (p) db.prepare("DELETE FROM projects WHERE root=?").run(root);
      db.prepare(`
        INSERT INTO projects(root,title,description,ownerSub,ownerName,createdAt,status)
        VALUES (?,?,?,?,?,?,'pending')
      `).run(root, title, description, me.sub, me.name, now);
      addMember(root, me);
      return {};
    }
    if (!p) fail(404, "Projektet findes ikke.");
    const owner = me.sub === p.ownerSub;
    if (TRANSITIONS.has(action)) {
      if (!me.canApprove) fail(403, "Kun undervisere og administratorer kan godkende eller lukke projektstier.");
      const [from, to] = TRANSITIONS.get(action);
      if (p.status !== from) fail(409, "Projektets status er ændret. Opdater listen.");
      const note = text(body.note, "Beskeden", 300, true);
      db.prepare("UPDATE projects SET status=?,decisionNote=?,decidedBy=?,decidedAt=? WHERE root=?")
        .run(to, note, me.sub, now, root);
      if (action === "suspend") db.prepare("DELETE FROM invites WHERE root=?").run(root);
      return {};
    }

    if (action === "revokeDevice") {
      if (!owner && !me.canApprove) fail(403, "Du kan ikke fjerne denne enhed.");
      const name = text(body.username, "Brugernavnet", 64);
      if (!db.prepare("DELETE FROM devices WHERE username=? AND root=?").run(name, root).changes) {
        fail(404, "Enheden findes ikke i projektet.");
      }
      return {};
    }
    if (!owner) fail(403, "Kun projektets ejer kan ændre gruppen eller oprette enheder.");
    if (action === "removeMember") {
      if (typeof body.sub !== "string" || !GUID.test(body.sub)) fail(400, "Ugyldigt medlem.");
      const member = body.sub.toLowerCase();
      if (member === p.ownerSub) fail(409, "Projektets ejer kan ikke fjernes.");
      if (!db.prepare("DELETE FROM members WHERE root=? AND sub=?").run(root, member).changes) {
        fail(404, "Medlemmet findes ikke i projektet.");
      }
      return {};
    }
    if (p.status !== "approved") fail(409, "Projektet skal være godkendt og aktivt.");
    if (action === "invite") {
      db.prepare("DELETE FROM invites WHERE expiresAt<=?").run(now);
      const code = randomBytes(18).toString("base64url");
      db.prepare("INSERT INTO invites(digest,root,expiresAt) VALUES (?,?,?)").run(digest(code), root, now + INVITE_LIFETIME);
      return { code };
    }
    if (action === "device") {
      const label = text(body.label, "Enhedens navn", 80);
      if (db.prepare("SELECT COUNT(*) AS n FROM devices WHERE root=?").get(root).n >= 64) {
        fail(409, "Et projekt kan have højst 64 enheder. Fjern en gammel enhed først.");
      }
      const username = "device-" + randomBytes(12).toString("hex");
      const password = randomBytes(32).toString("base64url");
      db.prepare("INSERT INTO devices(username,root,label,digest,createdAt) VALUES (?,?,?,?,?)")
        .run(username, root, label, digest(password), now);
      return { username, password };
    }
    fail(400, "Ukendt projekthandling.");
  }

  function act(user, body) {
    const me = identity(user);
    if (!body || typeof body.action !== "string") fail(400, "Vælg en projekthandling.");
    const result = transaction(() => change(me, body));
    if (["device", "revokeDevice", "suspend", "resume"].includes(body.action)) refreshDevices(body.root);
    return result;
  }

  function close() {
    clearInterval(timer);
    try { flush(); } finally { db.close(); }
  }
  return { list, act, canWrite, lookupDevice, deviceActive, recordDenied, close };
}

module.exports = { createProjects };

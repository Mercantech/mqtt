const { test } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { once } = require("node:events");
const express = require("express");
const { setupExplore } = require("../server/explore");

async function listen(t, handler) {
  const server = http.createServer(handler).listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  return "http://127.0.0.1:" + server.address().port;
}

test("Explore bevarer callback, cookies og Origin uden at overtage andre stier", async t => {
  const target = await listen(t, async (req, res) => {
    if (req.url === "/explore/auth/callback?code=a%2Bb&state=b") {
      res.writeHead(303, {
        location: "/explore/",
        "set-cookie": ["pending=; Max-Age=0", "session=example; HttpOnly"],
      });
      return res.end();
    }
    let body = "";
    for await (const chunk of req) body += chunk;
    res.end(JSON.stringify([req.url, req.headers.origin, req.headers.cookie, body]));
  });
  const config = { APP_DOMAIN: "127.0.0.1", EXPLORE_URL: target, EXPLORE_PROXY_IP: "127.0.0.1" };
  const app = express();
  setupExplore(app, config);
  const base = await listen(t, app);
  const redirect = await fetch(base + "/explore/auth/callback?code=a%2Bb&state=b", { redirect: "manual" });
  assert.equal(redirect.status, 303);
  assert.equal(redirect.headers.get("location"), "/explore/");
  assert.deepEqual(redirect.headers.getSetCookie(), ["pending=; Max-Age=0", "session=example; HttpOnly"]);
  const payload = JSON.stringify({ payload: "æøå" });
  const response = await fetch(base + "/explore/api/publish", {
    method: "POST", body: payload,
    headers: { origin: base, cookie: "session=example", "content-type": "application/json" },
  });
  assert.deepEqual(await response.json(), ["/explore/api/publish", base, "session=example", payload]);
  for (const path of ["/", "/explorer", "/api/health", "/mqtt"]) {
    assert.equal((await fetch(base + path)).status, 404);
  }
  for (const overrides of [{ EXPLORE_URL: "" }, { APP_DOMAIN: "other.test" }, { EXPLORE_PROXY_IP: "192.0.2.1" }]) {
    const local = express();
    setupExplore(local, { ...config, ...overrides });
    const url = await listen(t, local);
    assert.equal((await fetch(url + "/explore")).status, 404);
  }
});

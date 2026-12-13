const http = require("node:http");

// Cloudflare Tunnel rammer pensum direkte på værten. Kun den lokale
// forbindelse fra tunnelen må nå Explore via den publicerede HTTP-port.
function setupExplore(app, { APP_DOMAIN, EXPLORE_URL, EXPLORE_PROXY_IP }) {
  if (!EXPLORE_URL) return () => false;
  const target = new URL(EXPLORE_URL);
  if (!APP_DOMAIN || !EXPLORE_PROXY_IP || target.protocol !== "http:" ||
      target.href !== target.origin + "/") {
    throw new Error("Explore kræver APP_DOMAIN, EXPLORE_PROXY_IP og en intern HTTP-origin");
  }

  const enabled = req => req.hostname === APP_DOMAIN && req.socket.remoteAddress === EXPLORE_PROXY_IP;
  app.use("/explore", (req, res, next) => {
    if (!enabled(req)) return next();
    if (!["GET", "HEAD", "POST"].includes(req.method)) return res.sendStatus(405);

    // Send stien urørt, også OAuth-parametre. Bevar Origin til POST-kontrollen.
    const headers = { host: APP_DOMAIN };
    for (const name of ["content-type", "content-length", "cookie", "origin"]) {
      if (req.headers[name] !== undefined) headers[name] = req.headers[name];
    }
    const upstream = http.request(target, {
      method: req.method,
      path: req.originalUrl,
      headers,
      timeout: 20000,
    }, response => {
      // Node håndterer selv forbindelsen og eventuel chunking af CSV-eksport.
      const { connection, "transfer-encoding": encoding, ...forward } = response.headers;
      res.writeHead(response.statusCode, forward);
      response.on("error", () => res.destroy());
      response.pipe(res);
    });
    upstream.on("timeout", () => upstream.destroy(new Error("Explore timeout")));
    upstream.on("error", () => {
      if (res.headersSent) res.destroy();
      else if (!res.destroyed) res.set("Cache-Control", "no-store").sendStatus(502);
    });
    res.on("close", () => upstream.destroy());
    req.pipe(upstream);
  });
  return enabled;
}

module.exports = { setupExplore };

// nginx-like static server for a web export.
// Usage: node serve.mjs <exportDir> <port> [extraScriptHash...]
// - location / : try_files $uri $uri/ (index.html) $uri.html /index.html
// - sends the enforced CSP from nginx.conf.template (plus extra script hashes)
// - gzips .js/.html when the client accepts it
// - proxies /__api/* to api-preview.gogocash.co with Origin stripped
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import zlib from "node:zlib";

const [dirArg, portArg, ...extraHashes] = process.argv.slice(2);
const dir = path.resolve(dirArg);
const port = Number(portArg || 8090);
const template = fs.readFileSync(
  "/Users/kunanonjarat/Developer/gogocash/.claude/worktrees/agent-a781c8484ce6561ac/apps/app/nginx.conf.template",
  "utf8",
);
const locationRoot = template.slice(template.indexOf("  location / {"));
let csp = locationRoot.match(/add_header Content-Security-Policy "([^"]+)"/)[1];
if (extraHashes.length) {
  csp = csp.replace("script-src 'self'", `script-src 'self' ${extraHashes.map((h) => `'${h}'`).join(" ")}`);
}
csp = csp.replace("connect-src 'self'", "connect-src 'self' http://localhost:" + port);

const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript",
  ".json": "application/json",
  ".css": "text/css",
  ".png": "image/png",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ttf": "font/ttf",
  ".ico": "image/x-icon",
  ".txt": "text/plain",
};

function resolveFile(urlPath) {
  const decoded = decodeURIComponent(urlPath);
  const candidates = [decoded, path.join(decoded, "index.html"), `${decoded}.html`];
  for (const candidate of candidates) {
    const full = path.join(dir, candidate);
    if (full.startsWith(path.resolve(dir)) && fs.existsSync(full) && fs.statSync(full).isFile()) {
      return { full, fallback: false };
    }
  }
  return { full: path.join(dir, "index.html"), fallback: true };
}

http
  .createServer((req, res) => {
    const url = new URL(req.url, `http://localhost:${port}`);
    if (url.pathname.startsWith("/__api/")) {
      const headers = { ...req.headers, host: "api-preview.gogocash.co" };
      delete headers.origin;
      delete headers.referer;
      const upstream = https.request(
        {
          host: "api-preview.gogocash.co",
          path: url.pathname.slice("/__api".length) + url.search,
          method: req.method,
          headers,
        },
        (up) => {
          res.writeHead(up.statusCode || 502, up.headers);
          up.pipe(res);
        },
      );
      upstream.on("error", () => {
        res.writeHead(502);
        res.end();
      });
      req.pipe(upstream);
      return;
    }
    const { full, fallback } = resolveFile(url.pathname);
    const ext = path.extname(full);
    const headers = { "Content-Type": types[ext] || "application/octet-stream" };
    if (ext === ".html") {
      headers["Content-Security-Policy"] = csp;
      headers["Cache-Control"] = "no-cache";
      headers["X-Spike-Fallback"] = String(fallback);
    }
    let body = fs.readFileSync(full);
    if (/gzip/.test(req.headers["accept-encoding"] || "") && (ext === ".js" || ext === ".html")) {
      body = zlib.gzipSync(body);
      headers["Content-Encoding"] = "gzip";
    }
    res.writeHead(200, headers);
    res.end(body);
  })
  .listen(port, () => console.log(`serving ${dir} on http://localhost:${port}`));

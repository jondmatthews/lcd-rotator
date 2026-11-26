// Rotator Probe server - throwaway spike. Zero dependencies.
// Serves remote code, test videos, a WebSocket and SSE stream, and collects probe reports.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(here, "public");
const RESULTS = path.join(here, "results");
const PORT = Number(process.env.PORT || 8787);
fs.mkdirSync(RESULTS, { recursive: true });

const TYPES = {
  ".js": "text/javascript", ".mjs": "text/javascript", ".html": "text/html; charset=utf-8",
  ".mp4": "video/mp4", ".webm": "video/webm", ".json": "application/json",
  ".icuewidget": "application/octet-stream",
};

function cors(res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "*");
  res.setHeader("Access-Control-Allow-Private-Network", "true");
}

function log(req, extra = "") {
  console.log(`${new Date().toLocaleTimeString()} ${req.socket.remoteAddress} ${req.method} ${req.url} ${extra}`);
}

function serveFile(req, res, file) {
  let stat;
  try { stat = fs.statSync(file); } catch { res.writeHead(404); return res.end("not found"); }
  const type = TYPES[path.extname(file)] || "application/octet-stream";
  const range = req.headers.range;
  if (range) {
    const [s, e] = range.replace(/bytes=/, "").split("-");
    const start = Number(s);
    const end = e ? Number(e) : stat.size - 1;
    res.writeHead(206, {
      "Content-Type": type, "Accept-Ranges": "bytes",
      "Content-Range": `bytes ${start}-${end}/${stat.size}`, "Content-Length": end - start + 1,
    });
    return fs.createReadStream(file, { start, end }).pipe(res);
  }
  res.writeHead(200, { "Content-Type": type, "Content-Length": stat.size, "Accept-Ranges": "bytes", "Cache-Control": "no-store" });
  fs.createReadStream(file).pipe(res);
}

function summarize(r) {
  const lines = [`instance ${r.instance}  final=${r.final}  isPreview=${r.env?.isPreview}  viewport=${r.env?.innerWidth}x${r.env?.innerHeight}`];
  for (const [k, c] of Object.entries(r.checks || {})) {
    lines.push(`  ${c.ok === null ? "..." : c.ok ? "OK " : "NO "} ${k.padEnd(20)} ${typeof c.value === "string" ? c.value : JSON.stringify(c.value)}`);
  }
  if (r.errors?.length) lines.push("  errors: " + r.errors.join(" | "));
  return lines.join("\n");
}

const server = http.createServer((req, res) => {
  cors(res);
  const url = new URL(req.url, "http://x");
  if (req.method === "OPTIONS") { res.writeHead(204); return res.end(); }

  if (url.pathname === "/ping") {
    log(req);
    res.writeHead(200, { "Content-Type": "text/plain" });
    return res.end("pong " + new Date().toISOString());
  }

  if (url.pathname === "/report" && req.method === "POST") {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      try {
        const r = JSON.parse(body);
        r.receivedFrom = req.socket.remoteAddress;
        const name = `${r.env?.isPreview === true ? "preview" : "device"}-${r.instance}.json`;
        fs.writeFileSync(path.join(RESULTS, name), JSON.stringify(r, null, 2));
        fs.writeFileSync(path.join(RESULTS, `latest-${r.instance}.json`), JSON.stringify(r, null, 2));
        console.log("\n=== REPORT ===\n" + summarize(r) + "\n");
        res.writeHead(200); res.end("ok");
      } catch (e) {
        log(req, "bad report: " + e.message);
        res.writeHead(400); res.end("bad json");
      }
    });
    return;
  }

  if (url.pathname === "/results") {
    const files = fs.readdirSync(RESULTS).filter((f) => f.startsWith("latest-"));
    const reports = files.map((f) => JSON.parse(fs.readFileSync(path.join(RESULTS, f), "utf8")));
    res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
    return res.end(reports.map(summarize).join("\n\n") || "no reports yet");
  }

  if (url.pathname === "/sse") {
    log(req);
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive" });
    res.write(`data: hello-sse ${Date.now()}\n\n`);
    const t = setInterval(() => res.write(`data: tick ${Date.now()}\n\n`), 2000);
    req.on("close", () => clearInterval(t));
    return;
  }

  if (url.pathname === "/" ) {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    return res.end(`<h1>Rotator Probe server</h1><ul>
      <li><a href="/probe.icuewidget">Download probe.icuewidget</a></li>
      <li><a href="/results">Results</a></li></ul>`);
  }

  if (url.pathname === "/probe.icuewidget") {
    log(req);
    res.setHeader("Content-Disposition", 'attachment; filename="RotatorProbe.icuewidget"');
    return serveFile(req, res, path.join(here, "..", "rotator-probe.icuewidget"));
  }

  const file = path.normalize(path.join(PUBLIC, url.pathname));
  if (!file.startsWith(PUBLIC)) { res.writeHead(403); return res.end(); }
  log(req, req.headers.range || "");
  serveFile(req, res, file);
});

// Minimal WebSocket: handshake, send one text frame, log what the client sends back.
server.on("upgrade", (req, socket) => {
  log(req, "upgrade");
  if (new URL(req.url, "http://x").pathname !== "/ws") return socket.destroy();
  const accept = crypto.createHash("sha1")
    .update(req.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
  socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
    `Sec-WebSocket-Accept: ${accept}\r\n\r\n`);
  const msg = Buffer.from("hello-ws " + Date.now());
  socket.write(Buffer.concat([Buffer.from([0x81, msg.length]), msg]));
  socket.on("data", (buf) => {
    const opcode = buf[0] & 0x0f;
    if (opcode === 0x8) return socket.end();
    const len = buf[1] & 0x7f; // small frames only
    const mask = buf.subarray(2, 6);
    const payload = Buffer.from(buf.subarray(6, 6 + len).map((b, i) => b ^ mask[i % 4]));
    console.log(`  ws <- ${payload.toString()}`);
  });
  socket.on("error", () => {});
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Rotator Probe server on http://0.0.0.0:${PORT}`);
});

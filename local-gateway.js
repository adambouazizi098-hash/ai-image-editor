import http from "node:http";
import { timingSafeEqual } from "node:crypto";

const PORT = Number(process.env.GATEWAY_PORT || 8190);
const TOKEN = process.env.COMFYUI_GATEWAY_TOKEN;

if (!TOKEN || TOKEN.length < 32) {
  console.error("Set COMFYUI_GATEWAY_TOKEN to a random secret of at least 32 characters.");
  process.exit(1);
}

function securePath(originalPath) {
  const parsed = new URL(originalPath, "http://localhost");
  const segments = parsed.pathname.split("/");
  const supplied = Buffer.from(segments[1] || "");
  const expected = Buffer.from(TOKEN);
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return null;
  parsed.pathname = "/" + segments.slice(2).join("/");
  return parsed.pathname + parsed.search;
}

function proxy(req, resOrSocket, isUpgrade = false, head = null) {
  const upstreamPath = securePath(req.url || "/");
  if (upstreamPath === null) {
    if (isUpgrade) {
      resOrSocket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
      resOrSocket.destroy();
    } else {
      resOrSocket.writeHead(404, { "Content-Type": "application/json" });
      resOrSocket.end(JSON.stringify({ error: "Not found" }));
    }
    return;
  }

  const headers = { ...req.headers, host: "127.0.0.1:8188" };
  const upstream = http.request({
    hostname: "127.0.0.1",
    port: 8188,
    path: upstreamPath,
    method: req.method,
    headers
  });

  if (isUpgrade) {
    upstream.on("upgrade", (response, upstreamSocket, upstreamHead) => {
      let responseHeaders = `HTTP/1.1 ${response.statusCode} ${response.statusMessage}\r\n`;
      for (const [name, value] of Object.entries(response.headers)) responseHeaders += `${name}: ${value}\r\n`;
      resOrSocket.write(responseHeaders + "\r\n");
      if (upstreamHead?.length) resOrSocket.write(upstreamHead);
      if (head?.length) upstreamSocket.write(head);
      upstreamSocket.pipe(resOrSocket);
      resOrSocket.pipe(upstreamSocket);
    });
    upstream.on("response", () => resOrSocket.destroy());
    upstream.on("error", () => resOrSocket.destroy());
    upstream.end();
  } else {
    upstream.on("response", (upstreamRes) => {
      resOrSocket.writeHead(upstreamRes.statusCode || 502, upstreamRes.headers);
      upstreamRes.pipe(resOrSocket);
    });
    upstream.on("error", () => {
      if (!resOrSocket.headersSent) resOrSocket.writeHead(502);
      resOrSocket.end("ComfyUI is unavailable.");
    });
    req.pipe(upstream);
  }
}

const server = http.createServer((req, res) => proxy(req, res));
server.on("upgrade", (req, socket, head) => proxy(req, socket, true, head));

server.listen(PORT, "127.0.0.1", () => {
  console.log(`Private ComfyUI gateway listening on http://127.0.0.1:${PORT}`);
});

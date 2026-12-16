import http from "node:http";
import { timingSafeEqual } from "node:crypto";

const PORT = Number(process.env.GATEWAY_PORT || 8190);
const TOKEN = process.env.COMFYUI_GATEWAY_TOKEN;

if (!TOKEN || TOKEN.length < 32) {
  console.error("Set COMFYUI_GATEWAY_TOKEN to a random secret of at least 32 characters.");
  process.exit(1);
}

function authorized(value) {
  if (!value || !value.startsWith("Bearer ")) return false;
  const supplied = Buffer.from(value.slice(7));
  const expected = Buffer.from(TOKEN);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

const server = http.createServer((req, res) => {
  if (!authorized(req.headers.authorization)) {
    res.writeHead(401, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ error: "Unauthorized" }));
  }

  const headers = { ...req.headers };
  delete headers.authorization;
  headers.host = "127.0.0.1:8188";

  const upstream = http.request({
    hostname: "127.0.0.1",
    port: 8188,
    path: req.url,
    method: req.method,
    headers
  }, (upstreamRes) => {
    res.writeHead(upstreamRes.statusCode || 502, upstreamRes.headers);
    upstreamRes.pipe(res);
  });

  upstream.on("error", () => {
    if (!res.headersSent) res.writeHead(502);
    res.end("ComfyUI is unavailable.");
  });

  req.pipe(upstream);
});

server.on("upgrade", (req, socket, head) => {
  if (!authorized(req.headers.authorization)) {
    socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
    return socket.destroy();
  }

  const headers = { ...req.headers, host: "127.0.0.1:8188" };
  delete headers.authorization;
  const upstream = http.request({
    hostname: "127.0.0.1",
    port: 8188,
    path: req.url,
    method: req.method,
    headers
  });

  upstream.on("upgrade", (response, upstreamSocket, upstreamHead) => {
    let responseHeaders = `HTTP/1.1 ${response.statusCode} ${response.statusMessage}\r\n`;
    for (const [name, value] of Object.entries(response.headers)) {
      responseHeaders += `${name}: ${value}\r\n`;
    }
    socket.write(responseHeaders + "\r\n");
    if (upstreamHead?.length) socket.write(upstreamHead);
    if (head?.length) upstreamSocket.write(head);
    upstreamSocket.pipe(socket);
    socket.pipe(upstreamSocket);
  });

  upstream.on("response", (response) => {
    socket.write(`HTTP/1.1 ${response.statusCode} ${response.statusMessage}\r\nConnection: close\r\n\r\n`);
    socket.destroy();
  });
  upstream.on("error", () => socket.destroy());
  upstream.end();
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`Private ComfyUI gateway listening on http://127.0.0.1:${PORT}`);
});

import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { extname, join, normalize } from "node:path";

const root = normalize(process.argv[2] || ".");
const port = Number(process.env.PORT || 4173);

const contentTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".ico": "image/x-icon"
};

const demoBridge = new Map();
const bridgeRoot = "/api/demo/bridge";

function setCors(request, response) {
  const origin = request.headers.origin;
  if (origin === "http://localhost:3000" || origin === "http://127.0.0.1:3000") {
    response.setHeader("Access-Control-Allow-Origin", origin);
  }
  response.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  response.setHeader("Access-Control-Allow-Headers", "Content-Type");
}

createServer(async (request, response) => {
  try {
    setCors(request, response);
    const url = new URL(request.url, "http://localhost");
    if (url.pathname === bridgeRoot) {
      if (request.method === "OPTIONS") {
        response.writeHead(204);
        response.end();
        return;
      }
      if (request.method === "GET") {
        const login = url.searchParams.get("login");
        if (!login) {
          response.writeHead(400, { "Content-Type": "application/json" });
          response.end(JSON.stringify({ error: "Demo login is required" }));
          return;
        }
        const state = demoBridge.get(login) || { accountKind: "demo", login, balance: 10000, equity: 10000, freeMargin: 10000, profit: 0, positions: [], pending: [] };
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end(JSON.stringify(state));
        return;
      }
      if (request.method === "POST") {
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        const payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (payload.accountKind !== "demo" || !Number.isSafeInteger(payload.login)) {
          response.writeHead(403, { "Content-Type": "application/json" });
          response.end(JSON.stringify({ error: "Only Demo account updates are allowed" }));
          return;
        }
        const login = String(payload.login);
        const previous = demoBridge.get(login) || { accountKind: "demo", login: payload.login, balance: 10000, equity: 10000, freeMargin: 10000, profit: 0, positions: [], pending: [] };
        const state = {
          ...previous,
          ...payload,
          accountKind: "demo",
          login: payload.login,
        };
        demoBridge.set(login, state);
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end(JSON.stringify(state));
        return;
      }
      response.writeHead(405, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ error: "Method not allowed" }));
      return;
    }
    const pathname = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
    const relativePath = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
    let filePath = join(root, relativePath);

    if ((await stat(filePath)).isDirectory()) {
      filePath = join(filePath, "index.html");
    }

    const body = await readFile(filePath);
    response.writeHead(200, {
      "Content-Type": contentTypes[extname(filePath).toLowerCase()] || "application/octet-stream"
    });
    response.end(body);
  } catch (reason) {
    console.error("Exness server request failed:", reason);
    response.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
    response.end("Server request failed");
  }
}).listen(port, () => {
  console.log(`Exness running at http://localhost:${port}`);
});

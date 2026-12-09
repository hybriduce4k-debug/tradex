import { createServer } from "node:http";
import { readFile, rename, stat, writeFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";

const root = normalize(process.argv[2] || ".");
const port = Number(process.env.PORT || 4173);
const bridgeFile = join(process.cwd(), ".tradex-demo-accounts.json");
const bridgeTempFile = `${bridgeFile}.${process.pid}.tmp`;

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
let activeDemoLogin = null;

function setCors(request, response) {
  const origin = request.headers.origin;
  if (origin && isLocalOrigin(origin)) {
    response.setHeader("Access-Control-Allow-Origin", origin);
    response.setHeader("Vary", "Origin");
  }
  response.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  response.setHeader("Access-Control-Allow-Headers", "Content-Type");
}

function isLocalOrigin(origin) {
  try {
    const { hostname, protocol } = new URL(origin);
    if (protocol !== "http:" && protocol !== "https:") return false;
    return hostname === "localhost"
      || hostname === "127.0.0.1"
      || hostname.endsWith(".local")
      || /^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(hostname)
      || /^192\.168\.\d{1,3}\.\d{1,3}$/.test(hostname)
      || /^172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}$/.test(hostname);
  } catch {
    return false;
  }
}

function sendJson(response, status, value) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(value));
}

function balanceVersion(state) {
  if (Number.isFinite(state.balanceUpdatedAt)) return state.balanceUpdatedAt;
  if (Number.isFinite(state.updatedAt)) return state.updatedAt;
  return 0;
}

async function loadBridgeState() {
  try {
    const snapshot = JSON.parse(await readFile(bridgeFile, "utf8"));
    if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) {
      throw new Error("Persisted TradeX Demo data has an invalid shape");
    }
    if (typeof snapshot.activeDemoLogin === "string" && /^\d{1,20}$/.test(snapshot.activeDemoLogin)) {
      activeDemoLogin = snapshot.activeDemoLogin;
    }
    if (snapshot.accounts && typeof snapshot.accounts === "object" && !Array.isArray(snapshot.accounts)) {
      for (const [login, state] of Object.entries(snapshot.accounts)) {
        if (/^\d{1,20}$/.test(login) && state?.accountKind === "demo" && Number.isFinite(state.balance)) {
          demoBridge.set(login, { ...state, balanceUpdatedAt: balanceVersion(state) });
        }
      }
    }
  } catch (error) {
    if (error?.code === "ENOENT") return;
    throw error;
  }
}

let writeQueue = Promise.resolve();
function persistBridgeState() {
  const contents = JSON.stringify({
    activeDemoLogin,
    accounts: Object.fromEntries(demoBridge),
  });
  const write = writeQueue.then(async () => {
    await writeFile(bridgeTempFile, contents, "utf8");
    await rename(bridgeTempFile, bridgeFile);
  });
  writeQueue = write.catch((error) => {
    console.error("Could not persist TradeX Demo data:", error);
  });
  return write;
}

const server = createServer(async (request, response) => {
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
        if (url.searchParams.get("active") === "1") {
          sendJson(response, 200, { login: activeDemoLogin });
          return;
        }
        const login = url.searchParams.get("login");
        if (!login || !/^\d{1,20}$/.test(login)) {
          sendJson(response, 400, { error: "A numeric Demo login is required" });
          return;
        }
        if (activeDemoLogin !== login) {
          activeDemoLogin = login;
          await persistBridgeState();
        }
        const savedState = demoBridge.get(login);
        const state = savedState || {
          accountKind: "demo",
          login,
          balance: 10000,
          balanceUpdatedAt: 0,
          equity: 10000,
          freeMargin: 10000,
          profit: 0,
          positions: [],
          pending: [],
        };
        sendJson(response, 200, { ...state, persisted: Boolean(savedState) });
        return;
      }
      if (request.method === "POST") {
        const chunks = [];
        let size = 0;
        for await (const chunk of request) {
          size += chunk.length;
          if (size > 1_000_000) {
            sendJson(response, 413, { error: "Demo update is too large" });
            return;
          }
          chunks.push(chunk);
        }
        let payload;
        try {
          payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        } catch {
          sendJson(response, 400, { error: "Demo update must be valid JSON" });
          return;
        }
        if (!payload || typeof payload !== "object" || Array.isArray(payload)
          || payload.accountKind !== "demo" || !Number.isSafeInteger(payload.login) || !Number.isFinite(payload.balance)) {
          sendJson(response, 403, { error: "Only valid Demo account updates are allowed" });
          return;
        }
        const login = String(payload.login);
        const previous = demoBridge.get(login) || {
          accountKind: "demo",
          login: payload.login,
          balance: 10000,
          balanceUpdatedAt: 0,
          equity: 10000,
          freeMargin: 10000,
          profit: 0,
          positions: [],
          pending: [],
        };
        const incomingVersion = Number.isFinite(payload.balanceUpdatedAt) && payload.balanceUpdatedAt >= 0
          ? payload.balanceUpdatedAt
          : Date.now();
        const previousVersion = balanceVersion(previous);
        const acceptBalance = incomingVersion >= previousVersion;
        const state = {
          ...previous,
          ...payload,
          accountKind: "demo",
          login: payload.login,
          balance: acceptBalance ? payload.balance : previous.balance,
          balanceUpdatedAt: acceptBalance ? incomingVersion : previousVersion,
          updatedAt: Date.now(),
        };
        activeDemoLogin = login;
        demoBridge.set(login, state);
        await persistBridgeState();
        sendJson(response, 200, state);
        return;
      }
      sendJson(response, 405, { error: "Method not allowed" });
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
});

loadBridgeState().then(() => {
  server.listen(port, "0.0.0.0", () => {
    console.log(`Tradex running on port ${port} (persistent local Demo sync enabled)`);
  });
}).catch((error) => {
  console.error("Could not load persisted TradeX Demo data:", error);
  process.exitCode = 1;
});

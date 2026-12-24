const bridgeRoot = "/api/demo/bridge";

function sendJson(response, status, value) {
  response.statusCode = status;
  response.setHeader("Content-Type", "application/json; charset=utf-8");
  response.setHeader("Cache-Control", "no-store");
  response.end(JSON.stringify(value));
}

function applyCors(request, response) {
  const origin = request.headers.origin;
  if (!origin) return true;

  const allowedOrigins = (process.env.ALLOWED_ORIGINS || "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  if (!allowedOrigins.includes(origin)) return false;

  response.setHeader("Access-Control-Allow-Origin", origin);
  response.setHeader("Vary", "Origin");
  response.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  response.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  return true;
}

function getSupabaseConfig() {
  const url = process.env.SUPABASE_URL;
  const secretKey = process.env.SUPABASE_SECRET_KEY;
  const legacyServiceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const key = secretKey || legacyServiceRoleKey;
  if (!url || !key) throw new Error("Supabase bridge configuration is missing");
  return {
    url: url.replace(/\/+$/, ""),
    key,
    useLegacyAuthorization: !secretKey && Boolean(legacyServiceRoleKey),
  };
}

async function supabaseRequest(path, options = {}) {
  const { url, key, useLegacyAuthorization } = getSupabaseConfig();
  const headers = {
    apikey: key,
    "Content-Type": "application/json",
    ...options.headers,
  };
  if (useLegacyAuthorization) headers.Authorization = `Bearer ${key}`;
  const response = await fetch(`${url}/rest/v1${path}`, {
    ...options,
    headers,
  });
  const body = await response.text();
  if (!response.ok) {
    console.error("Supabase demo bridge request failed:", response.status, body.slice(0, 500));
    throw new Error("Supabase demo bridge request failed");
  }
  return body ? JSON.parse(body) : null;
}

async function readActiveLogin() {
  const rows = await supabaseRequest(
    "/demo_bridge_settings?key=eq.active_demo_login&select=value",
  );
  const login = rows?.[0]?.value;
  return typeof login === "string" && /^\d{1,20}$/.test(login) ? login : null;
}

async function setActiveLogin(login) {
  await supabaseRequest("/demo_bridge_settings?on_conflict=key", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify({ key: "active_demo_login", value: login }),
  });
}

async function readAccount(login) {
  const rows = await supabaseRequest(
    `/demo_bridge_accounts?login=eq.${encodeURIComponent(login)}&select=state`,
  );
  const state = rows?.[0]?.state;
  if (!state || typeof state !== "object" || Array.isArray(state)) return null;
  return state;
}

function defaultAccount(login) {
  return {
    accountKind: "demo",
    login,
    balance: 500,
    equity: 500,
    freeMargin: 500,
    profit: 0,
    positions: [],
    pending: [],
    balanceUpdatedAt: 0,
  };
}

async function readRequestBody(request) {
  if (request.body !== undefined) {
    if (typeof request.body === "string") return JSON.parse(request.body);
    if (Buffer.isBuffer(request.body)) return JSON.parse(request.body.toString("utf8"));
    return request.body;
  }

  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 1_000_000) throw new Error("Demo update is too large");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

export default async function handler(request, response) {
  if (!applyCors(request, response)) {
    sendJson(response, 403, { error: "Origin is not allowed" });
    return;
  }

  if (request.method === "OPTIONS") {
    response.statusCode = 204;
    response.end();
    return;
  }

  const url = new URL(request.url, "https://bridge.invalid");
  if (url.pathname !== bridgeRoot) {
    sendJson(response, 404, { error: "Not found" });
    return;
  }

  if (request.method !== "GET" && request.method !== "POST") {
    response.setHeader("Allow", "GET, POST, OPTIONS");
    sendJson(response, 405, { error: "Method not allowed" });
    return;
  }

  if (request.method === "GET") {
    try {
      if (url.searchParams.get("active") === "1") {
        sendJson(response, 200, { login: await readActiveLogin() });
        return;
      }

      const login = url.searchParams.get("login");
      if (!login || !/^\d{1,20}$/.test(login)) {
        sendJson(response, 400, { error: "A numeric Demo login is required" });
        return;
      }
      if (url.searchParams.get("readOnly") !== "1") await setActiveLogin(login);
      const saved = await readAccount(login);
      sendJson(response, 200, { ...(saved || defaultAccount(login)), persisted: Boolean(saved) });
    } catch (error) {
      console.error("Could not read hosted Demo state:", error);
      sendJson(response, 503, { error: "Hosted Demo storage is unavailable" });
    }
    return;
  }

  try {
    const payload = await readRequestBody(request);
    if (!payload || typeof payload !== "object" || Array.isArray(payload)
      || payload.accountKind !== "demo"
      || !Number.isSafeInteger(payload.login)
      || !Number.isFinite(payload.balance)
      || (payload.balanceUpdatedAt !== undefined && !Number.isFinite(payload.balanceUpdatedAt))) {
      sendJson(response, 400, { error: "Only valid Demo account updates are allowed" });
      return;
    }

    const result = await supabaseRequest("/rpc/sync_demo_bridge_account", {
      method: "POST",
      body: JSON.stringify({
        p_login: String(payload.login),
        p_payload: payload,
      }),
    });
    sendJson(response, 200, result);
  } catch (error) {
    console.error("Could not update hosted Demo state:", error);
    sendJson(response, 503, { error: "Hosted Demo storage is unavailable" });
  }
}

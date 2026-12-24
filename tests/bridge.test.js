import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import handler from "../api/demo/bridge.js";

const originalEnv = { ...process.env };
const originalFetch = globalThis.fetch;

function makeResponse() {
  return {
    headers: {},
    statusCode: 0,
    body: "",
    setHeader(name, value) {
      this.headers[name] = value;
    },
    end(body = "") {
      this.body = body;
    },
  };
}

function setBridgeEnv() {
  process.env.SUPABASE_URL = "https://project.supabase.co";
  process.env.SUPABASE_SECRET_KEY = "server-only-key";
  process.env.ALLOWED_ORIGINS = "https://simulator.example";
}

afterEach(() => {
  process.env = { ...originalEnv };
  globalThis.fetch = originalFetch;
});

test("public bridge reads the active demo login without a session", async () => {
  setBridgeEnv();
  const requestedUrls = [];
  globalThis.fetch = async (url, options = {}) => {
    requestedUrls.push(url);
    assert.equal(options.headers.apikey, "server-only-key");
    assert.equal(options.headers.Authorization, undefined);
    return new Response(JSON.stringify([{ value: "12345" }]), { status: 200 });
  };
  const response = makeResponse();

  await handler({
    method: "GET",
    url: "/api/demo/bridge?active=1",
    headers: { origin: "https://simulator.example" },
  }, response);

  assert.equal(response.statusCode, 200);
  assert.deepEqual(JSON.parse(response.body), { login: "12345" });
  assert.deepEqual(requestedUrls, [
    "https://project.supabase.co/rest/v1/demo_bridge_settings?key=eq.active_demo_login&select=value",
  ]);
  assert.equal(response.headers["Access-Control-Allow-Origin"], "https://simulator.example");
});

test("public bridge reads snapshots from its dedicated table", async () => {
  setBridgeEnv();
  let requestUrl = "";
  globalThis.fetch = async (url) => {
    requestUrl = url;
    return new Response(JSON.stringify([{ state: { login: "12345", balance: 500 } }]), { status: 200 });
  };
  const response = makeResponse();

  await handler({
    method: "GET",
    url: "/api/demo/bridge?login=12345&readOnly=1",
    headers: { origin: "https://simulator.example" },
  }, response);

  assert.equal(response.statusCode, 200);
  assert.deepEqual(JSON.parse(response.body), {
    login: "12345",
    balance: 500,
    persisted: true,
  });
  assert.equal(
    requestUrl,
    "https://project.supabase.co/rest/v1/demo_bridge_accounts?login=eq.12345&select=state",
  );
});

test("public bridge accepts demo balance updates without a Supabase session", async () => {
  setBridgeEnv();
  let requestUrl = "";
  let requestOptions;
  globalThis.fetch = async (url, options = {}) => {
    requestUrl = url;
    requestOptions = options;
    return new Response(null, { status: 204 });
  };
  const response = makeResponse();

  await handler({
    method: "POST",
    url: "/api/demo/bridge",
    headers: { origin: "https://simulator.example" },
    body: JSON.stringify({ accountKind: "demo", login: 12345, balance: 500, balanceUpdatedAt: 10 }),
  }, response);

  assert.equal(response.statusCode, 200);
  assert.equal(requestUrl, "https://project.supabase.co/rest/v1/rpc/sync_demo_bridge_account");
  assert.equal(requestOptions.headers.apikey, "server-only-key");
  assert.equal(requestOptions.headers.Authorization, undefined);
  assert.deepEqual(JSON.parse(requestOptions.body), {
    p_login: "12345",
    p_payload: { accountKind: "demo", login: 12345, balance: 500, balanceUpdatedAt: 10 },
  });
});

test("public bridge keeps legacy service-role JWT compatibility", async () => {
  process.env.SUPABASE_URL = "https://project.supabase.co";
  delete process.env.SUPABASE_SECRET_KEY;
  process.env.SUPABASE_SERVICE_ROLE_KEY = "legacy-service-role-jwt";
  process.env.ALLOWED_ORIGINS = "https://simulator.example";
  let requestOptions;
  globalThis.fetch = async (_url, options = {}) => {
    requestOptions = options;
    return new Response(JSON.stringify([{ value: "12345" }]), { status: 200 });
  };
  const response = makeResponse();

  await handler({
    method: "GET",
    url: "/api/demo/bridge?active=1",
    headers: { origin: "https://simulator.example" },
  }, response);

  assert.equal(response.statusCode, 200);
  assert.equal(requestOptions.headers.apikey, "legacy-service-role-jwt");
  assert.equal(requestOptions.headers.Authorization, "Bearer legacy-service-role-jwt");
});

test("public bridge rejects requests from unlisted browser origins", async () => {
  setBridgeEnv();
  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls += 1;
    throw new Error("Unexpected request");
  };
  const response = makeResponse();

  await handler({
    method: "GET",
    url: "/api/demo/bridge?active=1",
    headers: { origin: "https://unlisted.example" },
  }, response);

  assert.equal(response.statusCode, 403);
  assert.equal(fetchCalls, 0);
});

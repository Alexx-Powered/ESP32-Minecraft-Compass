import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import worker from "../src/index.js";

const SITE_ORIGIN = "https://your-site-domain.example";
const COUNTER_URL = "https://counter.example/api/view";

function makeRequest({
  method = "POST",
  origin = SITE_ORIGIN,
  body,
  headers = {},
  url = COUNTER_URL
} = {}) {
  const requestHeaders = new Headers(headers);
  if (origin !== null) requestHeaders.set("Origin", origin);
  return new Request(url, { method, headers: requestHeaders, body });
}

function callWorker(request, overrides = {}) {
  return worker.fetch(request, { ...env, ...overrides });
}

describe("POST /api/view", () => {
  it("increments and returns only the cumulative total with exact-origin CORS and no-store", async () => {
    const response = await callWorker(makeRequest());

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ total: 1 });
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe(SITE_ORIGIN);
    expect(response.headers.get("Access-Control-Allow-Credentials")).toBeNull();
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });

  it("returns distinct atomic totals for concurrent requests", async () => {
    const responses = await Promise.all(
      Array.from({ length: 24 }, () => callWorker(makeRequest()))
    );
    const totals = await Promise.all(responses.map(async (response) => {
      expect(response.status).toBe(200);
      return (await response.json()).total;
    }));

    expect([...totals].sort((a, b) => a - b)).toEqual(
      Array.from({ length: 24 }, (_, index) => index + 1)
    );
    const row = await env.DB.prepare(
      "SELECT total FROM view_counter_totals WHERE id = 1"
    ).first();
    expect(row.total).toBe(24);
  });

  it("increments UTC daily aggregates atomically when enabled", async () => {
    const response = await callWorker(makeRequest(), { DAILY_ENABLED: "true" });
    const expectedDay = new Date().toISOString().slice(0, 10);
    const daily = await env.DB.prepare(
      "SELECT day, total FROM view_counter_daily WHERE day = ?"
    ).bind(expectedDay).first();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ total: 1 });
    expect(daily).toEqual({ day: expectedDay, total: 1 });
  });

  it("rolls back the cumulative increment if the optional daily write fails", async () => {
    await env.DB.exec(
      "CREATE TRIGGER reject_daily_insert " +
      "BEFORE INSERT ON view_counter_daily " +
      "BEGIN SELECT RAISE(ABORT, 'test failure'); END;"
    );

    const response = await callWorker(makeRequest(), { DAILY_ENABLED: "true" });
    const row = await env.DB.prepare(
      "SELECT total FROM view_counter_totals WHERE id = 1"
    ).first();

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "Counter is unavailable" });
    expect(row.total).toBe(0);
  });

  it("rejects an unlisted origin without changing the total", async () => {
    const response = await callWorker(makeRequest({ origin: "https://attacker.example" }));
    const row = await env.DB.prepare(
      "SELECT total FROM view_counter_totals WHERE id = 1"
    ).first();

    expect(response.status).toBe(403);
    expect(response.headers.get("Access-Control-Allow-Origin")).toBeNull();
    expect(row.total).toBe(0);
  });

  it("rejects requests without an Origin header", async () => {
    const response = await callWorker(makeRequest({ origin: null }));
    expect(response.status).toBe(403);
  });

  it("fails closed for wildcard or malformed origin configuration", async () => {
    for (const allowedOrigins of ["*", "https://good.example/path", ""]) {
      const response = await callWorker(makeRequest(), { ALLOWED_ORIGINS: allowedOrigins });
      expect(response.status).toBe(503);
    }
  });

  it("answers only the narrow POST preflight", async () => {
    const response = await callWorker(makeRequest({
      method: "OPTIONS",
      headers: { "Access-Control-Request-Method": "POST" }
    }));

    expect(response.status).toBe(204);
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe(SITE_ORIGIN);
    expect(response.headers.get("Access-Control-Allow-Methods")).toBe("POST");
    expect(response.headers.get("Access-Control-Allow-Headers")).toBeNull();
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });

  it("rejects preflights for other methods or custom headers", async () => {
    const wrongMethod = await callWorker(makeRequest({
      method: "OPTIONS",
      headers: { "Access-Control-Request-Method": "DELETE" }
    }));
    const customHeader = await callWorker(makeRequest({
      method: "OPTIONS",
      headers: {
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "authorization"
      }
    }));

    expect(wrongMethod.status).toBe(403);
    expect(customHeader.status).toBe(403);
  });

  it("rejects a request body before writing", async () => {
    const response = await callWorker(makeRequest({ body: "unexpected" }));
    const row = await env.DB.prepare(
      "SELECT total FROM view_counter_totals WHERE id = 1"
    ).first();

    expect(response.status).toBe(400);
    expect(row.total).toBe(0);
  });

  it("keeps routes and methods finite", async () => {
    const unknownPath = await callWorker(makeRequest({ url: "https://counter.example/api/other" }));
    const queryString = await callWorker(makeRequest({ url: COUNTER_URL + "?page=1" }));
    const get = await callWorker(makeRequest({ method: "GET" }));
    const put = await callWorker(makeRequest({ method: "PUT" }));

    expect(unknownPath.status).toBe(404);
    expect(queryString.status).toBe(404);
    expect(get.status).toBe(405);
    expect(get.headers.get("Allow")).toBe("POST, OPTIONS");
    expect(put.status).toBe(405);
  });

  it("fails closed when the daily flag is invalid or D1 is missing", async () => {
    const invalidFlag = await callWorker(makeRequest(), { DAILY_ENABLED: "yes" });
    const missingDatabase = await callWorker(makeRequest(), { DB: undefined });

    expect(invalidFlag.status).toBe(503);
    expect(missingDatabase.status).toBe(503);
  });
});

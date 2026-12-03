import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import worker from "../src/index.js";

const SITE_ORIGIN = "https://your-site-domain.example";
const COUNTER_URL = "https://counter.example/api/view";
const migration = readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8");

class LocalD1Statement {
  constructor(database, sql, values = []) {
    this.database = database;
    this.sql = sql;
    this.values = values;
  }

  bind(...values) {
    return new LocalD1Statement(this.database, this.sql, values);
  }

  first() {
    return this.database.prepare(this.sql).get(...this.values) ?? null;
  }
}

class LocalD1 {
  constructor() {
    this.database = new DatabaseSync(":memory:");
    this.database.exec(migration);
  }

  prepare(sql) {
    return new LocalD1Statement(this.database, sql);
  }

  exec(sql) {
    return this.database.exec(sql);
  }

  batch(statements) {
    this.database.exec("BEGIN");
    try {
      const results = statements.map((statement) => ({
        results: this.database.prepare(statement.sql).all(...statement.values)
      }));
      this.database.exec("COMMIT");
      return results;
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  close() {
    this.database.close();
  }

  total() {
    return this.database.prepare(
      "SELECT total FROM view_counter_totals WHERE id = 1"
    ).get().total;
  }
}

function setup(t, { daily = false, allowedOrigins = SITE_ORIGIN } = {}) {
  const DB = new LocalD1();
  t.after(() => DB.close());
  return {
    DB,
    ALLOWED_ORIGINS: allowedOrigins,
    DAILY_ENABLED: daily ? "true" : "false"
  };
}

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

function callWorker(request, env) {
  return worker.fetch(request, env);
}

test("increments and returns only the cumulative total with exact-origin CORS and no-store", async (t) => {
  const env = setup(t);
  const response = await callWorker(makeRequest(), env);

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { total: 1 });
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), SITE_ORIGIN);
  assert.equal(response.headers.get("Access-Control-Allow-Credentials"), null);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
});

test("returns distinct atomic totals for concurrent requests", async (t) => {
  const env = setup(t);
  const responses = await Promise.all(
    Array.from({ length: 24 }, () => callWorker(makeRequest(), env))
  );
  const totals = await Promise.all(responses.map(async (response) => {
    assert.equal(response.status, 200);
    return (await response.json()).total;
  }));

  assert.deepEqual([...totals].sort((a, b) => a - b), Array.from({ length: 24 }, (_, i) => i + 1));
  assert.equal(env.DB.total(), 24);
});

test("accepts a zero-byte streamed POST with or without a length header", async (t) => {
  const env = setup(t);
  for (const headers of [{}, { "Content-Length": "0" }]) {
    const request = makeRequest({ body: new Uint8Array(0), headers });
    assert.notEqual(request.body, null);
    assert.equal((await callWorker(request, env)).status, 200);
  }
  const nonempty = makeRequest({ body: "x", headers: { "Content-Length": "0" } });
  assert.equal((await callWorker(nonempty, env)).status, 400);
  assert.equal(env.DB.total(), 2);
});

test("increments UTC daily aggregates in the same atomic batch when enabled", async (t) => {
  const env = setup(t, { daily: true });
  const response = await callWorker(makeRequest(), env);
  const expectedDay = new Date().toISOString().slice(0, 10);
  const daily = env.DB.database.prepare(
    "SELECT day, total FROM view_counter_daily WHERE day = ?"
  ).get(expectedDay);

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { total: 1 });
  assert.equal(daily.day, expectedDay);
  assert.equal(daily.total, 1);
});

test("rolls back the cumulative increment if the optional daily write fails", async (t) => {
  const env = setup(t, { daily: true });
  env.DB.exec(
    "CREATE TRIGGER reject_daily_insert " +
    "BEFORE INSERT ON view_counter_daily " +
    "BEGIN SELECT RAISE(ABORT, 'test failure'); END;"
  );

  const response = await callWorker(makeRequest(), env);
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: "Counter is unavailable" });
  assert.equal(env.DB.total(), 0);
});

test("rejects unlisted and missing origins without changing the total", async (t) => {
  const env = setup(t);
  const unlisted = await callWorker(makeRequest({ origin: "https://attacker.example" }), env);
  const missing = await callWorker(makeRequest({ origin: null }), env);

  assert.equal(unlisted.status, 403);
  assert.equal(unlisted.headers.get("Access-Control-Allow-Origin"), null);
  assert.equal(missing.status, 403);
  assert.equal(env.DB.total(), 0);
});

test("fails closed for wildcard or malformed origin configuration", async (t) => {
  const DB = new LocalD1();
  t.after(() => DB.close());

  for (const ALLOWED_ORIGINS of ["*", "https://good.example/path", ""]) {
    const response = await callWorker(makeRequest(), {
      DB,
      ALLOWED_ORIGINS,
      DAILY_ENABLED: "false"
    });
    assert.equal(response.status, 503);
  }
  assert.equal(DB.total(), 0);
});

test("answers only the narrow POST preflight and rejects broader requests", async (t) => {
  const env = setup(t);
  const allowed = await callWorker(makeRequest({
    method: "OPTIONS",
    headers: { "Access-Control-Request-Method": "POST" }
  }), env);
  const wrongMethod = await callWorker(makeRequest({
    method: "OPTIONS",
    headers: { "Access-Control-Request-Method": "DELETE" }
  }), env);
  const customHeader = await callWorker(makeRequest({
    method: "OPTIONS",
    headers: {
      "Access-Control-Request-Method": "POST",
      "Access-Control-Request-Headers": "authorization"
    }
  }), env);

  assert.equal(allowed.status, 204);
  assert.equal(allowed.headers.get("Access-Control-Allow-Origin"), SITE_ORIGIN);
  assert.equal(allowed.headers.get("Access-Control-Allow-Methods"), "POST");
  assert.equal(allowed.headers.get("Access-Control-Allow-Headers"), null);
  assert.equal(allowed.headers.get("Cache-Control"), "no-store");
  assert.equal(wrongMethod.status, 403);
  assert.equal(customHeader.status, 403);
  assert.equal(env.DB.total(), 0);
});

test("rejects a body, unknown paths, query strings, and unsupported methods", async (t) => {
  const env = setup(t);
  const body = await callWorker(makeRequest({ body: "unexpected" }), env);
  const unknownPath = await callWorker(makeRequest({
    url: "https://counter.example/api/other"
  }), env);
  const queryString = await callWorker(makeRequest({
    url: COUNTER_URL + "?page=1"
  }), env);
  const get = await callWorker(makeRequest({ method: "GET" }), env);
  const put = await callWorker(makeRequest({ method: "PUT" }), env);

  assert.equal(body.status, 400);
  assert.equal(unknownPath.status, 404);
  assert.equal(queryString.status, 404);
  assert.equal(get.status, 405);
  assert.equal(get.headers.get("Allow"), "POST, OPTIONS");
  assert.equal(put.status, 405);
  assert.equal(env.DB.total(), 0);
});

test("fails closed when the daily flag or D1 binding is invalid", async (t) => {
  const env = setup(t);
  const invalidFlag = await callWorker(makeRequest(), { ...env, DAILY_ENABLED: "yes" });
  const missingDatabase = await callWorker(makeRequest(), { ...env, DB: undefined });

  assert.equal(invalidFlag.status, 503);
  assert.equal(missingDatabase.status, 503);
  assert.equal(env.DB.total(), 0);
});

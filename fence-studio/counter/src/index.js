const VIEW_PATH = "/api/view";
const ALLOW_METHODS = "POST, OPTIONS";
const MAX_SAFE_TOTAL = 9007199254740991;

const INCREMENT_TOTAL_SQL =
  "INSERT INTO view_counter_totals (id, total) VALUES (1, 1) " +
  "ON CONFLICT (id) DO UPDATE SET total = total + 1 RETURNING total";

const INCREMENT_DAILY_SQL =
  "INSERT INTO view_counter_daily (day, total) VALUES (?, 1) " +
  "ON CONFLICT (day) DO UPDATE SET total = total + 1 RETURNING total";

function parseAllowedOrigins(value) {
  if (typeof value !== "string" || value.trim() === "") return null;

  const origins = new Set();
  for (const entry of value.split(",")) {
    const origin = entry.trim();
    if (!origin || origin === "*") return null;

    let parsed;
    try {
      parsed = new URL(origin);
    } catch {
      return null;
    }

    if (
      parsed.origin !== origin ||
      (parsed.protocol !== "https:" && parsed.protocol !== "http:") ||
      parsed.username !== "" ||
      parsed.password !== ""
    ) {
      return null;
    }

    origins.add(origin);
  }

  return origins.size > 0 ? origins : null;
}

function jsonResponse(status, payload, origin = null, extraHeaders = {}) {
  const headers = new Headers({
    "Cache-Control": "no-store",
    "Vary": "Origin"
  });

  if (origin !== null) {
    headers.set("Access-Control-Allow-Origin", origin);
  }
  for (const [name, value] of Object.entries(extraHeaders)) {
    headers.set(name, value);
  }

  return Response.json(payload, { status, headers });
}

function preflightResponse(request, origin) {
  const requestedMethod = request.headers.get("Access-Control-Request-Method");
  const requestedHeaders = request.headers.get("Access-Control-Request-Headers");
  const headers = new Headers({
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "POST",
    "Access-Control-Max-Age": "600",
    "Cache-Control": "no-store",
    "Vary": "Origin, Access-Control-Request-Method, Access-Control-Request-Headers"
  });

  if (requestedMethod !== "POST" || (requestedHeaders !== null && requestedHeaders.trim() !== "")) {
    headers.set("Content-Type", "application/json; charset=utf-8");
    return new Response(JSON.stringify({ error: "Unsupported preflight request" }), {
      status: 403,
      headers
    });
  }

  return new Response(null, { status: 204, headers });
}

async function incrementView(env) {
  if (env.DAILY_ENABLED === "true") {
    const todayUtc = new Date().toISOString().slice(0, 10);
    const results = await env.DB.batch([
      env.DB.prepare(INCREMENT_TOTAL_SQL),
      env.DB.prepare(INCREMENT_DAILY_SQL).bind(todayUtc)
    ]);
    return results?.[0]?.results?.[0]?.total;
  }

  const row = await env.DB.prepare(INCREMENT_TOTAL_SQL).first();
  return row?.total;
}

async function hasEmptyBody(request) {
  const length = request.headers.get("Content-Length");
  if (length !== null && length !== "0") return false;
  if (request.body === null) return true;
  // Cloudflare can supply a stream even for a zero-byte POST. Stop reading as
  // soon as any data arrives instead of buffering an untrusted request body.
  const reader = request.body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return true;
      if (value.byteLength > 0) {
        void reader.cancel().catch(() => {});
        return false;
      }
    }
  } catch {
    return false;
  } finally {
    reader.releaseLock();
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== VIEW_PATH || url.search !== "") {
      return jsonResponse(404, { error: "Not found" });
    }

    const origins = parseAllowedOrigins(env?.ALLOWED_ORIGINS);
    if (origins === null) {
      return jsonResponse(503, { error: "Counter is not configured" });
    }

    const requestOrigin = request.headers.get("Origin");
    if (requestOrigin === null || !origins.has(requestOrigin)) {
      return jsonResponse(403, { error: "Origin not allowed" });
    }

    if (request.method === "OPTIONS") {
      return preflightResponse(request, requestOrigin);
    }

    if (request.method !== "POST") {
      return jsonResponse(
        405,
        { error: "Method not allowed" },
        requestOrigin,
        { Allow: ALLOW_METHODS }
      );
    }

    if (!(await hasEmptyBody(request))) {
      return jsonResponse(400, { error: "Request body must be empty" }, requestOrigin);
    }

    if (env.DAILY_ENABLED !== undefined && env.DAILY_ENABLED !== "true" && env.DAILY_ENABLED !== "false") {
      return jsonResponse(503, { error: "Counter is not configured" }, requestOrigin);
    }
    if (env.DB === undefined || env.DB === null) {
      return jsonResponse(503, { error: "Counter is unavailable" }, requestOrigin);
    }

    try {
      const total = await incrementView(env);
      if (!Number.isSafeInteger(total) || total < 1 || total > MAX_SAFE_TOTAL) {
        return jsonResponse(503, { error: "Counter is unavailable" }, requestOrigin);
      }
      return jsonResponse(200, { total }, requestOrigin);
    } catch {
      // Do not log request metadata or database errors; return no count unless the write succeeded.
      return jsonResponse(503, { error: "Counter is unavailable" }, requestOrigin);
    }
  }
};

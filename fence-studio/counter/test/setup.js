import { env } from "cloudflare:workers";
import { applyD1Migrations } from "cloudflare:test";
import { beforeEach } from "vitest";

beforeEach(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM view_counter_daily"),
    env.DB.prepare("UPDATE view_counter_totals SET total = 0 WHERE id = 1")
  ]);
});

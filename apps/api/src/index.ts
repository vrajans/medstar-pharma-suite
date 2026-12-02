import { serve } from "@hono/node-server";
import { createApp, VERSION } from "./app.js";
import { createNotifier } from "./auth/notify.js";
import { Sessions } from "./auth/sessions.js";
import { loadConfig } from "./config.js";
import { Database } from "./lib/db.js";
import { createStorage } from "./storage/index.js";

const cfg = loadConfig();
const db = new Database(cfg);
const check = await db.selfCheck();
if (check.superuser || check.bypassRls) {
  console.warn(JSON.stringify({ level: "warn", msg: `API connected as ${check.user}, which bypasses RLS outside requests. Prefer a dedicated user (scripts/deploy/create-api-db-user.sql). Requests still run as 'authenticated'.` }));
}
const deps = { cfg, db, notify: createNotifier(cfg), storage: createStorage(cfg), sessions: new Sessions(db, cfg) };
const { app } = createApp(deps);

const server = serve({ fetch: app.fetch, port: cfg.PORT, hostname: "0.0.0.0" }, (i) => {
  console.log(JSON.stringify({ level: "info", msg: `MedStar API ${VERSION} listening on :${i.port}`, db: `${check.user} @ Postgres ${check.version}`, storage: deps.storage.driver, mail: cfg.MAIL_DRIVER, sms: cfg.SMS_DRIVER }));
});

const stop = () => { server.close(); void db.end().finally(() => process.exit(0)); };
process.on("SIGTERM", stop);
process.on("SIGINT", stop);

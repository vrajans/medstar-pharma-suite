/**
 * Applies supabase/migrations/*.sql in order to any Postgres 15+ (Supabase, Azure, AWS RDS, Cloud SQL, self-hosted).
 *   MIGRATION_DATABASE_URL (or DATABASE_URL) — an owner-level connection (on Supabase: the `postgres` user, direct or session pooler)
 *   --seed      also load supabase/seed.sql (demo tenant; refused when NODE_ENV=production)
 *   --dry-run   list what would run
 *   API_DB_USER + API_DB_PASSWORD (optional) — create/update the API's login user as a member of medstar_api
 * Plain Postgres gets db/bootstrap/plain-postgres.sql first (roles + auth.uid()). On Supabase that already exists.
 * Versions applied earlier by the Supabase CLI are adopted, so nothing runs twice.
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

function findUp(rel: string): string | null {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 6; i++) {
    const p = join(dir, rel);
    if (existsSync(p)) return p;
    dir = resolve(dir, "..");
  }
  return null;
}

export interface MigrateOptions { url: string; dir?: string; bootstrap?: string; seed?: string | false; dryRun?: boolean; log?: (m: string) => void; apiUser?: { name: string; password: string } }

export async function migrate(o: MigrateOptions): Promise<string[]> {
  const log = o.log ?? ((m: string) => console.log(m));
  const dir = o.dir ?? process.env.MIGRATIONS_DIR ?? findUp("supabase/migrations") ?? findUp("migrations");
  const bootstrap = o.bootstrap ?? process.env.BOOTSTRAP_SQL ?? findUp("db/bootstrap/plain-postgres.sql");
  if (!dir) throw new Error("migrations folder not found (set MIGRATIONS_DIR)");
  const files = readdirSync(dir).filter((f) => /^\d+_.+\.sql$/.test(f)).sort();
  const local = /@(localhost|127\.0\.0\.1)[:/]|host=\/|^postgres(ql)?:\/\/[^@]*@\//.test(o.url) || o.url.includes("host=%2F");
  const client = new pg.Client({ connectionString: o.url, ssl: local || process.env.DATABASE_SSL === "disable" ? false : { rejectUnauthorized: false } });
  await client.connect();
  const applied: string[] = [];
  try {
    await client.query(`set client_min_messages = warning`);
    const hasUid = (await client.query(`select to_regprocedure('auth.uid()') is not null as ok`)).rows[0].ok;
    if (!hasUid) {
      if (!bootstrap) throw new Error("auth.uid() is missing and db/bootstrap/plain-postgres.sql was not found");
      log(o.dryRun ? "would bootstrap plain Postgres" : "bootstrapping plain Postgres (roles, auth.uid())");
      if (!o.dryRun) await client.query(readFileSync(bootstrap, "utf8"));
    }
    await client.query(`create schema if not exists medstar_meta;
      create table if not exists medstar_meta.schema_migrations (version text primary key, name text not null, checksum text, applied_at timestamptz not null default now(), source text not null default 'medstar')`);
    const cli = (await client.query(`select to_regclass('supabase_migrations.schema_migrations') is not null as ok`)).rows[0].ok;
    if (cli) {
      const r = await client.query(`insert into medstar_meta.schema_migrations (version, name, source)
        select version, coalesce(name, version), 'supabase-cli' from supabase_migrations.schema_migrations on conflict do nothing`);
      if (r.rowCount) log(`adopted ${r.rowCount} migration(s) applied by the Supabase CLI`);
    }
    const done = new Map((await client.query(`select version, checksum from medstar_meta.schema_migrations`)).rows.map((r) => [r.version as string, r.checksum as string | null]));
    for (const f of files) {
      const version = f.split("_")[0]!;
      const sql = readFileSync(join(dir, f), "utf8");
      const sum = createHash("sha256").update(sql).digest("hex").slice(0, 16);
      if (done.has(version)) {
        const was = done.get(version);
        if (was && was !== sum) log(`WARNING ${f} changed after it was applied — never edit an applied migration; add a new one`);
        continue;
      }
      if (o.dryRun) { log(`would apply ${f}`); applied.push(f); continue; }
      log(`applying ${f}`);
      await client.query("begin");
      try {
        await client.query(sql);
        await client.query(`insert into medstar_meta.schema_migrations (version, name, checksum) values ($1, $2, $3)`, [version, f, sum]);
        await client.query("commit");
      } catch (e) {
        await client.query("rollback");
        throw new Error(`${f} failed: ${(e as Error).message}`);
      }
      applied.push(f);
    }
    if (o.apiUser && !o.dryRun) {
      if (!/^[a-z_][a-z0-9_]{2,40}$/.test(o.apiUser.name)) throw new Error("API_DB_USER must be lower-case letters, digits or _");
      if (o.apiUser.password.length < 16) throw new Error("API_DB_PASSWORD must be at least 16 characters");
      const id = client.escapeIdentifier(o.apiUser.name), pw = client.escapeLiteral(o.apiUser.password);
      const exists = (await client.query(`select 1 from pg_roles where rolname = $1`, [o.apiUser.name])).rowCount;
      await client.query(exists ? `alter role ${id} login password ${pw}` : `create role ${id} login password ${pw}`);
      await client.query(`grant medstar_api to ${id}`);
      log(`API database user ${o.apiUser.name} ${exists ? "updated" : "created"} (member of medstar_api)`);
    }
    if (o.seed && !o.dryRun) {
      log(`loading seed ${o.seed}`);
      await client.query(readFileSync(o.seed, "utf8"));
    }
    log(applied.length ? `done: ${applied.length} migration(s)` : "database is up to date");
    return applied;
  } finally {
    await client.end();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const url = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL;
  if (!url) { console.error("Set MIGRATION_DATABASE_URL or DATABASE_URL"); process.exit(1); }
  const wantSeed = process.argv.includes("--seed");
  if (wantSeed && process.env.NODE_ENV === "production") { console.error("Refusing to load demo seed data with NODE_ENV=production"); process.exit(1); }
  const apiUser = process.env.API_DB_USER && process.env.API_DB_PASSWORD ? { name: process.env.API_DB_USER, password: process.env.API_DB_PASSWORD } : undefined;
  migrate({ url, seed: wantSeed ? (findUp("supabase/seed.sql") ?? false) : false, dryRun: process.argv.includes("--dry-run"), apiUser })
    .catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
}

import { z } from "zod";

const bool = (d: boolean) => z.enum(["true", "false", "1", "0"]).optional().transform((v) => (v === undefined ? d : v === "true" || v === "1"));
const list = z.string().optional().transform((v) => (v ? v.split(",").map((s) => s.trim()).filter(Boolean) : []));

const Env = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().default(8080),
  /** Postgres connection string. On Supabase: the pooler URL (transaction mode, port 6543) or the direct URL. */
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  DATABASE_POOL_MAX: z.coerce.number().int().default(10),
  DATABASE_SSL: z.enum(["auto", "require", "disable"]).default("auto"),
  /** Web origins allowed to call the API from a browser (CORS + CSRF origin check), comma-separated. */
  WEB_ORIGINS: list,
  TRUST_PROXY: bool(true),
  /** 32+ random characters. Signs file links and peppers one-time codes. */
  APP_SECRET: z.string().min(1).default("dev-only-secret-change-me-dev-only-secret"),
  COOKIE_SECURE: z.enum(["auto", "true", "false"]).default("auto"),
  SESSION_TTL_DAYS: z.coerce.number().default(30),
  SESSION_IDLE_DAYS: z.coerce.number().default(7),
  /** Skip email verification codes (local development / a pilot with no mail server). Never in production. */
  AUTH_AUTO_VERIFY_EMAIL: bool(false),
  /** Self-service sign-up of new pharmacies. Invited staff can always sign up. */
  AUTH_ALLOW_SIGNUP: bool(true),
  /** Sign-in calls allowed per client IP per minute (per API instance). */
  AUTH_RATE_LIMIT_PER_MIN: z.coerce.number().int().min(1).default(30),
  MAIL_DRIVER: z.enum(["console", "smtp"]).default("console"),
  SMTP_URL: z.string().optional(),
  MAIL_FROM: z.string().default("MedStar <no-reply@medstar.local>"),
  SMS_DRIVER: z.enum(["console", "msg91", "none"]).default("console"),
  MSG91_AUTH_KEY: z.string().optional(),
  MSG91_TEMPLATE_ID: z.string().optional(),
  STORAGE_DRIVER: z.enum(["fs", "s3", "azure"]).default("fs"),
  STORAGE_FS_ROOT: z.string().default("./data/files"),
  S3_ENDPOINT: z.string().optional(),
  S3_REGION: z.string().default("auto"),
  S3_BUCKET: z.string().optional(),
  S3_ACCESS_KEY_ID: z.string().optional(),
  S3_SECRET_ACCESS_KEY: z.string().optional(),
  S3_FORCE_PATH_STYLE: bool(true),
  /** Azure Blob Storage. Either a connection string (local / Azurite) or the account URL + managed identity (production, no keys). */
  AZURE_STORAGE_CONNECTION_STRING: z.string().optional(),
  AZURE_STORAGE_ACCOUNT_URL: z.string().optional(),
  AZURE_STORAGE_CONTAINER: z.string().default("medstar-files"),
  /** Client id of the user-assigned managed identity, when the app has more than one identity. */
  AZURE_CLIENT_ID: z.string().optional(),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
});

export type Config = z.infer<typeof Env> & { cookieSecure: boolean; isProd: boolean };

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const parsed = Env.safeParse(env);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`Invalid API configuration:\n${lines}`);
  }
  const c = parsed.data;
  const isProd = c.NODE_ENV === "production";
  if (isProd) {
    const problems: string[] = [];
    if (c.APP_SECRET.length < 32 || c.APP_SECRET.startsWith("dev-only")) problems.push("APP_SECRET must be 32+ random characters");
    if (c.AUTH_AUTO_VERIFY_EMAIL) problems.push("AUTH_AUTO_VERIFY_EMAIL must be false in production");
    if (c.MAIL_DRIVER === "smtp" && !c.SMTP_URL) problems.push("SMTP_URL is required when MAIL_DRIVER=smtp");
    if (c.STORAGE_DRIVER === "s3" && (!c.S3_BUCKET || !c.S3_ACCESS_KEY_ID || !c.S3_SECRET_ACCESS_KEY)) problems.push("S3_BUCKET, S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY are required when STORAGE_DRIVER=s3");
    if (c.STORAGE_DRIVER === "azure" && !c.AZURE_STORAGE_CONNECTION_STRING && !c.AZURE_STORAGE_ACCOUNT_URL) problems.push("AZURE_STORAGE_ACCOUNT_URL (managed identity) or AZURE_STORAGE_CONNECTION_STRING is required when STORAGE_DRIVER=azure");
    if (c.SMS_DRIVER === "msg91" && (!c.MSG91_AUTH_KEY || !c.MSG91_TEMPLATE_ID)) problems.push("MSG91_AUTH_KEY and MSG91_TEMPLATE_ID are required when SMS_DRIVER=msg91");
    if (problems.length) throw new Error(`Invalid production configuration:\n  ${problems.join("\n  ")}`);
  }
  const cookieSecure = c.COOKIE_SECURE === "auto" ? isProd : c.COOKIE_SECURE === "true";
  return { ...c, cookieSecure, isProd };
}

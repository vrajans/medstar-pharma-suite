import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { loadConfig } from "../src/config.js";
import { createStorage } from "../src/storage/index.js";

// Azure Blob driver against Azurite (Microsoft's local Blob emulator).
const PORT = 10931;
const CONN = `DefaultEndpointsProtocol=http;AccountName=devstoreaccount1;AccountKey=Eby8vdM02xNOcqFlqUwJPLlmEtlCDXJ1OUzFT50uSRZ6IFsuFq2UVErCz4I6tq/K1SZFPTOtr/KBHBeksoGMGw==;BlobEndpoint=http://127.0.0.1:${PORT}/devstoreaccount1;`;
let azurite: ChildProcess;

beforeAll(async () => {
  const bin = join(createRequire(import.meta.url).resolve("azurite/package.json"), "..", "dist", "src", "blob", "main.js");
  azurite = spawn(process.execPath, [bin, "--blobPort", String(PORT), "--location", mkdtempSync(join(tmpdir(), "azurite-")), "--silent", "--skipApiVersionCheck"], { stdio: "ignore" });
  for (let i = 0; i < 50; i++) {
    try { await fetch(`http://127.0.0.1:${PORT}/`); return; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  throw new Error("Azurite did not start");
}, 20_000);
afterAll(() => { azurite?.kill(); });

describe("azure blob storage driver", () => {
  it("stores, reads back with the content type, and returns null for a missing file", async () => {
    const cfg = loadConfig({ DATABASE_URL: "postgres://x", STORAGE_DRIVER: "azure", AZURE_STORAGE_CONNECTION_STRING: CONN, AZURE_STORAGE_CONTAINER: "medstar-test" });
    const s = createStorage(cfg);
    expect(s.driver).toBe("azure");
    const body = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 1, 2, 3]);
    await s.put("org-1/rx/abc.pdf", body, "application/pdf");
    const got = await s.get("org-1/rx/abc.pdf");
    expect(got?.contentType).toBe("application/pdf");
    expect([...got!.body]).toEqual([...body]);
    expect(await s.get("org-1/rx/missing.pdf")).toBeNull();
  });

  it("refuses production config without an account URL or connection string", () => {
    expect(() => loadConfig({ DATABASE_URL: "postgres://x", NODE_ENV: "production", APP_SECRET: "x".repeat(40), STORAGE_DRIVER: "azure" }))
      .toThrow(/AZURE_STORAGE_ACCOUNT_URL/);
    expect(loadConfig({ DATABASE_URL: "postgres://x", NODE_ENV: "production", APP_SECRET: "x".repeat(40), STORAGE_DRIVER: "azure",
      AZURE_STORAGE_ACCOUNT_URL: "https://medstarfiles.blob.core.windows.net" }).STORAGE_DRIVER).toBe("azure");
  });
});

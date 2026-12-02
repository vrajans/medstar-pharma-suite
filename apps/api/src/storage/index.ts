import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { BlobServiceClient, type ContainerClient } from "@azure/storage-blob";
import { DefaultAzureCredential, ManagedIdentityCredential } from "@azure/identity";
import type { Config } from "../config.js";

export interface StoredFile { body: Uint8Array; contentType: string }
export interface Storage {
  readonly driver: string;
  put(key: string, body: Uint8Array, contentType: string): Promise<void>;
  get(key: string): Promise<StoredFile | null>;
}

/** Buckets and their rules (same limits the Supabase Storage buckets had). */
export const BUCKETS = {
  prescriptions: { maxBytes: 10 * 1024 * 1024, mime: ["image/jpeg", "image/png", "image/webp", "image/heic", "application/pdf"] },
  documents: { maxBytes: 10 * 1024 * 1024, mime: ["image/jpeg", "image/png", "image/webp", "image/heic", "application/pdf"] },
} as const;
export type Bucket = keyof typeof BUCKETS;

const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/;
/** <org-id>/<…>/<file>; letters, digits, dot, dash, underscore; no "..". */
export function validPath(path: string): boolean {
  if (path.length > 400) return false;
  const parts = path.split("/");
  return parts.length >= 2 && parts.every((p) => SEGMENT.test(p) && p !== "." && p !== "..");
}

class FsStorage implements Storage {
  readonly driver = "fs";
  private root: string;
  constructor(root: string) { this.root = resolve(root); }
  private file(key: string) {
    const f = resolve(join(this.root, key));
    if (!f.startsWith(this.root + sep)) throw new Error("path escapes storage root");
    return f;
  }
  async put(key: string, body: Uint8Array, contentType: string) {
    const f = this.file(key);
    await mkdir(dirname(f), { recursive: true });
    await writeFile(f + ".tmp", body);
    await rename(f + ".tmp", f);
    await writeFile(f + ".meta.json", JSON.stringify({ contentType }));
  }
  async get(key: string) {
    const f = this.file(key);
    try { await stat(f); } catch { return null; }
    const meta = await readFile(f + ".meta.json", "utf8").then((t) => JSON.parse(t) as { contentType: string }).catch(() => ({ contentType: "application/octet-stream" }));
    return { body: new Uint8Array(await readFile(f)), contentType: meta.contentType };
  }
}

/** Any S3-compatible store: AWS S3, Cloudflare R2, Supabase Storage (S3 endpoint), Google Cloud Storage (interop), MinIO. */
class S3Storage implements Storage {
  readonly driver = "s3";
  private s3: S3Client;
  constructor(private cfg: Config) {
    this.s3 = new S3Client({
      region: cfg.S3_REGION, endpoint: cfg.S3_ENDPOINT || undefined, forcePathStyle: cfg.S3_FORCE_PATH_STYLE,
      credentials: { accessKeyId: cfg.S3_ACCESS_KEY_ID!, secretAccessKey: cfg.S3_SECRET_ACCESS_KEY! },
    });
  }
  async put(key: string, body: Uint8Array, contentType: string) {
    await this.s3.send(new PutObjectCommand({ Bucket: this.cfg.S3_BUCKET!, Key: key, Body: body, ContentType: contentType }));
  }
  async get(key: string) {
    try {
      const r = await this.s3.send(new GetObjectCommand({ Bucket: this.cfg.S3_BUCKET!, Key: key }));
      if (!r.Body) return null;
      return { body: await r.Body.transformToByteArray(), contentType: r.ContentType ?? "application/octet-stream" };
    } catch (e) {
      const name = (e as { name?: string }).name;
      if (name === "NoSuchKey" || name === "NotFound") return null;
      throw e;
    }
  }
}

/**
 * Azure Blob Storage. Production signs in with the app's managed identity (no keys stored anywhere);
 * local development and tests use a connection string (Azurite). The container is private: files are only
 * ever served through the API's signed /v1/files/dl links, never by a public blob URL.
 */
class AzureBlobStorage implements Storage {
  readonly driver = "azure";
  private container: ContainerClient;
  private ready: Promise<unknown> | null = null;
  constructor(cfg: Config) {
    const svc = cfg.AZURE_STORAGE_CONNECTION_STRING
      ? BlobServiceClient.fromConnectionString(cfg.AZURE_STORAGE_CONNECTION_STRING)
      : new BlobServiceClient(cfg.AZURE_STORAGE_ACCOUNT_URL!,
          cfg.AZURE_CLIENT_ID ? new ManagedIdentityCredential({ clientId: cfg.AZURE_CLIENT_ID }) : new DefaultAzureCredential());
    this.container = svc.getContainerClient(cfg.AZURE_STORAGE_CONTAINER);
    // With a connection string (dev) create the container on first use; in production the infrastructure creates it.
    if (cfg.AZURE_STORAGE_CONNECTION_STRING) this.ready = null; else this.ready = Promise.resolve();
  }
  private async ensure() {
    if (!this.ready) this.ready = this.container.createIfNotExists();
    await this.ready;
  }
  async put(key: string, body: Uint8Array, contentType: string) {
    await this.ensure();
    await this.container.getBlockBlobClient(key).uploadData(body, { blobHTTPHeaders: { blobContentType: contentType } });
  }
  async get(key: string) {
    await this.ensure();
    try {
      const buf = await this.container.getBlockBlobClient(key).downloadToBuffer();
      const props = await this.container.getBlockBlobClient(key).getProperties();
      return { body: new Uint8Array(buf), contentType: props.contentType ?? "application/octet-stream" };
    } catch (e) {
      if ((e as { statusCode?: number }).statusCode === 404) return null;
      throw e;
    }
  }
}

export function createStorage(cfg: Config): Storage {
  if (cfg.STORAGE_DRIVER === "s3") return new S3Storage(cfg);
  if (cfg.STORAGE_DRIVER === "azure") return new AzureBlobStorage(cfg);
  return new FsStorage(cfg.STORAGE_FS_ROOT);
}

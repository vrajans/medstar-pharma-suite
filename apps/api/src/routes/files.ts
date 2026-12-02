import { z } from "zod";
import { sign, verifySigned } from "../auth/crypto.js";
import { ApiError, badRequest, forbidden, notFound } from "../lib/errors.js";
import { Registry, id, type Deps } from "../lib/route.js";
import { BUCKETS, validPath, type Bucket } from "../storage/index.js";

const bucket = z.enum(["prescriptions", "documents"]);
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Checks the first bytes match the declared type, so a script can't be uploaded as "image/png". */
function sniff(b: Uint8Array, type: string): boolean {
  const at = (i: number, ...v: number[]) => v.every((x, k) => b[i + k] === x);
  switch (type) {
    case "image/jpeg": return at(0, 0xff, 0xd8, 0xff);
    case "image/png": return at(0, 0x89, 0x50, 0x4e, 0x47);
    case "application/pdf": return at(0, 0x25, 0x50, 0x44, 0x46);
    case "image/webp": return at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50);
    case "image/heic": return at(4, 0x66, 0x74, 0x79, 0x70); // ISO-BMFF "ftyp"
    default: return false;
  }
}

/** A link to the API's download endpoint, valid for `seconds`. Works with every storage driver. */
export function fileLink(deps: Deps, b: Bucket, path: string, seconds: number) {
  const token = sign(deps.cfg.APP_SECRET, { b, p: path, e: Math.floor(Date.now() / 1000) + seconds });
  return { url: `/v1/files/dl/${token}`, expiresIn: seconds };
}

export function fileRoutes(reg: Registry) {
  const T = "Files";

  reg.raw({
    id: "files.upload", method: "PUT", path: "/v1/files/:bucket/:path{.+}", tag: T, auth: "session", body: "raw",
    summary: "Upload a prescription copy or voucher attachment (JPEG, PNG, WebP, HEIC or PDF, up to 10 MB). Path: <org-id>/…",
    input: z.object({ bucket, path: z.string() }),
    handler: async ({ input, user, c, deps }) => {
      if (!validPath(input.path)) throw badRequest("Invalid file path");
      const org = input.path.split("/")[0]!;
      if (!GUID.test(org)) throw badRequest("The path must start with the organisation id");
      const rule = BUCKETS[input.bucket];
      const type = (c.req.header("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
      if (!(rule.mime as readonly string[]).includes(type)) throw new ApiError(415, "UNSUPPORTED_TYPE", "Upload a JPEG, PNG, WebP, HEIC or PDF file");
      const declared = Number(c.req.header("content-length") ?? 0);
      if (declared > rule.maxBytes) throw new ApiError(413, "TOO_LARGE", "The file is larger than 10 MB");
      const bytes = new Uint8Array(await c.req.arrayBuffer());
      if (bytes.length === 0) throw badRequest("The file is empty");
      if (bytes.length > rule.maxBytes) throw new ApiError(413, "TOO_LARGE", "The file is larger than 10 MB");
      if (!sniff(bytes, type)) throw new ApiError(415, "UNSUPPORTED_TYPE", "The file content does not match its type");
      const ok = await deps.db.as(user, (q) => q.one<{ ok: boolean }>(
        input.bucket === "prescriptions"
          ? `select public.is_member($1::uuid) as ok`
          : `select public.has_role($1::uuid, array['owner','admin','accountant']::public.member_role[]) as ok`, [org]));
      if (!ok?.ok) throw forbidden("You cannot upload files for this pharmacy");
      await deps.storage.put(`${input.bucket}/${input.path}`, bytes, type);
      return { bucket: input.bucket, path: input.path, bytes: bytes.length };
    },
  });

  reg.raw({
    id: "files.link", method: "POST", path: "/v1/files/link", tag: T, auth: "session",
    summary: "Short-lived link to a voucher attachment. Prescriptions open through POST /v1/prescriptions/{id}/view, which is audited.",
    input: z.object({ bucket: z.literal("documents"), path: z.string() }),
    handler: async ({ input, user, deps }) => {
      if (!validPath(input.path) || !GUID.test(input.path.split("/")[0]!)) throw badRequest("Invalid file path");
      const ok = await deps.db.as(user, (q) => q.one<{ ok: boolean }>(`select public.is_member($1::uuid) as ok`, [input.path.split("/")[0]]));
      if (!ok?.ok) throw forbidden();
      return fileLink(deps, input.bucket, input.path, 120);
    },
  });

  reg.db({
    id: "prescriptions.view", method: "POST", path: "/v1/prescriptions/:id/view", tag: "Compliance", auth: "user",
    summary: "Open a prescription image: records the view in the audit log and returns a 5-minute link.",
    input: z.object({ id }),
    handler: async ({ input, q, deps }) => {
      const path = await q.rpc<string | null>("log_rx_view", { p_prescription: input.id });
      if (!path) throw notFound("No image is stored for this prescription");
      return fileLink(deps, "prescriptions", path, 300);
    },
  });

  reg.raw({
    id: "files.download", method: "GET", path: "/v1/files/dl/:token", tag: T, auth: "none",
    summary: "Download through a signed link.",
    input: z.object({ token: z.string().max(2000) }),
    handler: async ({ input, deps }) => {
      const t = verifySigned<{ b: Bucket; p: string; e: number }>(deps.cfg.APP_SECRET, input.token);
      if (!t || !(t.b in BUCKETS) || !validPath(t.p)) throw forbidden("Invalid link");
      if (t.e < Date.now() / 1000) throw new ApiError(410, "LINK_EXPIRED", "This link has expired. Open the file again.");
      const f = await deps.storage.get(`${t.b}/${t.p}`);
      if (!f) throw notFound("File not found");
      return new Response(f.body, {
        headers: {
          "content-type": f.contentType, "content-length": String(f.body.length), "cache-control": "private, no-store",
          "content-disposition": `inline; filename="${t.p.split("/").pop()}"`, "x-content-type-options": "nosniff",
          "content-security-policy": "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
        },
      });
    },
  });
}

import "server-only";
import { cookies, headers } from "next/headers";
import { ApiClient } from "./api";
import { requireApiUrl } from "./env";

/** Server-side API client for Server Components and route handlers: forwards the signed-in user's session cookie. */
export async function serverApi(): Promise<ApiClient> {
  const jar = await cookies();
  const h = await headers();
  const cookie = jar.getAll().filter((c) => c.name.includes("ms_session")).map((c) => `${c.name}=${c.value}`).join("; ");
  const fwd = h.get("x-forwarded-for") ?? h.get("x-real-ip") ?? "";
  return new ApiClient(requireApiUrl(), () => ({
    ...(cookie ? { cookie } : {}),
    ...(fwd ? { "x-forwarded-for": fwd } : {}),
    ...(h.get("user-agent") ? { "user-agent": h.get("user-agent")! } : {}),
  }));
}

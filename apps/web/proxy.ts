import { NextResponse, type NextRequest } from "next/server";

const PUBLIC_PATHS = ["/login", "/invite", "/api/health", "/api/v1", "/privacy"];
const SESSION_COOKIES = ["__Host-ms_session", "ms_session"];

/**
 * Sends visitors without a session cookie to /login. The API validates the session on every call;
 * an expired cookie is caught there and the page redirects to /login as well.
 */
export function proxy(request: NextRequest) {
  if (!process.env.API_URL && !process.env.MEDSTAR_API_URL && process.env.NODE_ENV !== "production") return NextResponse.next(); // demo mode
  const path = request.nextUrl.pathname;
  if (PUBLIC_PATHS.some((p) => path === p || path.startsWith(p + "/"))) return NextResponse.next();
  if (SESSION_COOKIES.some((c) => request.cookies.get(c)?.value)) return NextResponse.next();
  const login = request.nextUrl.clone();
  login.pathname = "/login";
  login.search = path === "/" ? "" : `?next=${encodeURIComponent(path + request.nextUrl.search)}`;
  return NextResponse.redirect(login);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|sw\\.js|manifest\\.webmanifest|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|mp3|webmanifest)$).*)"],
};

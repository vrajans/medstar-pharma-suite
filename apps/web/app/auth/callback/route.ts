import { NextResponse, type NextRequest } from "next/server";

/** Old Supabase email links land here; sign-in now uses 6-digit codes, so send them to the sign-in page. */
export function GET(request: NextRequest) {
  return NextResponse.redirect(new URL("/login", request.nextUrl.origin));
}

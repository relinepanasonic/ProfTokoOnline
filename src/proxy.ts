import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

// Next.js 16: the old `middleware.ts` convention is renamed to `proxy.ts`.
// Refreshes the Supabase session on every request and guards protected routes.
export async function proxy(request: NextRequest) {
  let response = NextResponse.next({ request });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value)
          );
          response = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            response.cookies.set(name, value, options)
          );
        },
      },
    }
  );

  const {
    data: { user },
  } = await supabase.auth.getUser();

  const path = request.nextUrl.pathname;
  const isAuthPage = path === "/login" || path === "/register";
  // /join/[token] (invite-link signup) and /register (public self-serve
  // signup) + their APIs must stay reachable while signed out — otherwise
  // they bounce straight to /login before the form ever renders.
  // manifest.webmanifest and sw.js MUST be reachable while signed out — the
  // login page itself needs them for Android's "Install app" prompt to work.
  // A redirect response here breaks service-worker registration outright
  // (rejected by spec) and makes the manifest fetch return HTML instead of
  // JSON, silently failing installability.
  // /api/erp/* is a server-to-server feed (accounting.profesoronline.id) —
  // it never carries a Supabase session cookie, only its own
  // Authorization: Bearer ERP_API_KEY, checked inside the route itself.
  // Redirecting it here would 307 every call before that check ever runs.
  // /api/reports/weekly is the same kind of feed (Make.com -> WhatsApp), keyed by REPORT_API_KEY.
  const isPublic = isAuthPage || path.startsWith("/join/") || path === "/api/join"
    || path === "/api/register"
    || path === "/reset-password" // e-mail link from "Forgot password": opens signed-out, then a recovery session starts
    || path.startsWith("/api/erp/")
    || path === "/api/reports/weekly"
    || path === "/manifest.webmanifest" || path === "/sw.js";

  if (!user && !isPublic) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    return NextResponse.redirect(url);
  }
  if (user && isAuthPage) {
    const url = request.nextUrl.clone();
    url.pathname = "/";
    return NextResponse.redirect(url);
  }

  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|manifest.webmanifest|sw.js|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)"],
};

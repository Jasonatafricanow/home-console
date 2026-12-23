import { NextResponse, type NextRequest } from "next/server";
import { BASE_PATH } from "@/lib/base-path";
import {
  getAuthRetryAfterMs,
  recordAuthFailure,
  retryAfterSeconds,
} from "@/lib/auth-throttle";
import {
  isAllowedAuthorityHost,
  isApiRequestAllowed,
  isApiRequestHostAllowed,
  safeForwardedProto,
} from "@/lib/request-security";
import {
  isGatewayTokenEnabled,
  isValidWebSessionToken,
  isValidBasicAuthorization,
  isValidGatewayToken,
  PI_WEB_GATEWAY_HEADER,
  isWebPasswordEnabled,
  PI_WEB_SESSION_COOKIE,
} from "@/lib/web-auth";

function tooManyAttempts(retryAfterMs: number): NextResponse {
  return new NextResponse("Too many failed attempts", {
    status: 429,
    headers: {
      "Cache-Control": "no-store",
      "Retry-After": String(retryAfterSeconds(retryAfterMs)),
    },
  });
}

// Under the fnOS gateway prefix (BASE_PATH) the path seen here still carries it; decide on the path without it,
// and put it back on redirects.
function appPath(request: NextRequest): string {
  const path = request.nextUrl.pathname;
  if (BASE_PATH && (path === BASE_PATH || path.startsWith(`${BASE_PATH}/`))) return path.slice(BASE_PATH.length) || "/";
  return path;
}

function at(request: NextRequest, pathname: string) {
  const url = request.nextUrl.clone();
  url.pathname = pathname; // nextUrl carries basePath itself
  url.search = "";
  // Behind the gateway the browser is on https (fnOS :8001) while this hop is http: redirect where it really is.
  const proto = safeForwardedProto(request.headers.get("x-forwarded-proto")?.split(",", 1)[0]);
  const host = request.headers.get("x-forwarded-host")?.split(",", 1)[0]?.trim();
  if (BASE_PATH && proto) url.protocol = `${proto}:`;
  if (BASE_PATH && host && isAllowedAuthorityHost(host)) url.host = host;
  return url;
}

export function isLoopbackBindHostname(hostname: string | undefined = process.env.HOSTNAME): boolean {
  const raw = hostname?.trim().toLowerCase();
  if (!raw) return true;
  const unbracketed = raw.startsWith("[") && raw.endsWith("]") ? raw.slice(1, -1) : raw;
  return unbracketed === "localhost"
    || unbracketed === "::1"
    || unbracketed === "0:0:0:0:0:0:0:1"
    || /^127(?:\.\d{1,3}){3}$/.test(unbracketed);
}

export function proxy(request: NextRequest) {
  const pathname = appPath(request);
  const isApiRequest = pathname === "/api"
    || pathname.startsWith("/api/");
  const isTrustedRequest = isApiRequest
    ? isApiRequestAllowed(request)
    : isApiRequestHostAllowed(request);

  if (!isTrustedRequest) {
    if (!isApiRequest) {
      return new NextResponse("Untrusted request", { status: 403 });
    }
    return NextResponse.json({ error: "Untrusted API request" }, { status: 403 });
  }

  const password = process.env.PI_WEB_PASSWORD;
  const passwordEnabled = isWebPasswordEnabled(password);
  const gatewayOnly = !passwordEnabled && isGatewayTokenEnabled();
  if (!passwordEnabled && !gatewayOnly) {
    if (!isLoopbackBindHostname(process.env.HOSTNAME)) {
      const headers = { "Cache-Control": "no-store" };
      if (isApiRequest) {
        return NextResponse.json(
          { error: "Authentication must be configured for non-loopback bind" },
          { status: 503, headers },
        );
      }
      return new NextResponse("Authentication must be configured for non-loopback bind", { status: 503, headers });
    }
    if (pathname === "/login") {
      return NextResponse.redirect(at(request, "/"));
    }
    return NextResponse.next();
  }

  let authenticated = isValidGatewayToken(request.headers.get(PI_WEB_GATEWAY_HEADER))
    || (passwordEnabled && isValidWebSessionToken(request.cookies.get(PI_WEB_SESSION_COOKIE)?.value, password));
  const authorization = isApiRequest && passwordEnabled ? request.headers.get("authorization") : null;
  if (!authenticated && passwordEnabled && authorization && /^Basic\s/i.test(authorization)) {
    // Every Basic header is a password guess, so it shares the login form's
    // throttle; otherwise any API path (or GET /api/web-auth) answers guesses
    // at full speed. While blocked even the right password is refused, or the
    // answer would leak. A success does not reset the counter: Basic clients
    // authenticate on every request, and each reset would hand an interleaved
    // guesser a fresh short block.
    const retryAfterMs = getAuthRetryAfterMs();
    if (retryAfterMs > 0) return tooManyAttempts(retryAfterMs);
    authenticated = isValidBasicAuthorization(authorization, password);
    if (!authenticated) recordAuthFailure();
  }
  if (pathname === "/login") {
    if (gatewayOnly) {
      return authenticated
        ? NextResponse.redirect(at(request, "/"))
        : new NextResponse("Gateway authentication required", { status: 401, headers: { "Cache-Control": "no-store" } });
    }
    return authenticated
      ? NextResponse.redirect(at(request, "/"))
      : NextResponse.next();
  }
  if (pathname === "/api/web-auth") return NextResponse.next();

  if (!authenticated) {
    if (gatewayOnly) {
      return new NextResponse("Gateway authentication required", {
        status: 401,
        headers: { "Cache-Control": "no-store" },
      });
    }
    if (!isApiRequest) {
      const loginUrl = at(request, "/login");
      if (pathname !== "/" || request.nextUrl.search) {
        loginUrl.searchParams.set("next", `${pathname}${request.nextUrl.search}`);
      }
      return NextResponse.redirect(loginUrl);
    }
    return new NextResponse("Authentication required", {
      status: 401,
      headers: {
        "Cache-Control": "no-store",
        "WWW-Authenticate": 'Basic realm="Home Console", charset="UTF-8"',
      },
    });
  }

  return NextResponse.next();
}

export const config = { matcher: ["/", "/login", "/manage", "/chat", "/api/:path*"] };

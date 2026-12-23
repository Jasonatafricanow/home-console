/**
 * The path prefix pi-web is served under, e.g. "/app/piweb" behind the fnOS app gateway (the gateway checks the
 * NAS login before it forwards anything). Empty when served at the root. Fixed at build time (PI_WEB_BASE_PATH).
 */
export const BASE_PATH = (process.env.NEXT_PUBLIC_BASE_PATH ?? "").replace(/\/+$/, "");

/** "/api/x" -> "/app/piweb/api/x"; leaves full URLs, "?query" links and already-prefixed paths alone. */
export function withBase(path: string): string {
  if (!BASE_PATH || !path.startsWith("/") || path.startsWith("//")) return path;
  if (path === BASE_PATH || path.startsWith(`${BASE_PATH}/`) || path.startsWith(`${BASE_PATH}?`)) return path;
  return BASE_PATH + path;
}

/** The inverse for Next's router, which adds the prefix itself: "/app/piweb/chat" -> "/chat". */
export function withoutBase(path: string): string {
  if (!BASE_PATH) return path;
  if (path === BASE_PATH) return "/";
  return path.startsWith(`${BASE_PATH}/`) ? path.slice(BASE_PATH.length) : path;
}

/**
 * Runs first in <head>: the app's own fetch / EventSource / XHR calls are written against "/api/...", so under a
 * prefix they are sent through withBase. Next's own requests already carry the prefix and pass unchanged.
 */
export function basePathInitScript(base: string): string {
  if (!base) return "";
  return `(function(b){
var f=function(u){return typeof u==="string"&&u.charAt(0)==="/"&&u.charAt(1)!=="/"&&u!==b&&u.indexOf(b+"/")!==0&&u.indexOf(b+"?")!==0?b+u:u};
var F=window.fetch;window.fetch=function(i,o){
if(typeof i==="string")i=f(i);
else if(i instanceof URL&&i.origin===location.origin){var p=f(i.pathname);if(p!==i.pathname)i=new URL(p+i.search+i.hash,location.origin)}
return F.call(this,i,o)};
var E=window.EventSource;if(E){window.EventSource=class extends E{constructor(u,c){super(typeof u==="string"?f(u):u,c)}}}
var X=XMLHttpRequest.prototype.open;XMLHttpRequest.prototype.open=function(){if(typeof arguments[1]==="string")arguments[1]=f(arguments[1]);return X.apply(this,arguments)};
})(${JSON.stringify(base)});`;
}

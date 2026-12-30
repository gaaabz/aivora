export type RouteAccess = "closed" | "device" | "any" | "ticket" | "public"

export type RouteMethod = "GET" | "POST" | "PUT"

type RouteRule = Readonly<Partial<Record<RouteMethod, RouteAccess>>>

export const ASSETS_PATH = "/assets/"

export const ROUTE_ACCESS: Readonly<Record<string, RouteRule>> = {
  "/healthz": { GET: "device" },
  "/tools/call": { POST: "closed" },
  "/audit": { GET: "closed" },
  "/session/prompt": { POST: "device" },
  "/session/interrupt": { POST: "device" },
  "/session/force-stop": { POST: "device" },
  "/session/queue/promote": { POST: "device" },
  "/session/queue/edit": { POST: "device" },
  "/session/queue/cancel": { POST: "device" },
  "/session/queue/resume": { POST: "device" },
  "/session/requests/respond": { POST: "device" },
  "/session/archive": { POST: "device" },
  "/session/delete": { POST: "device" },
  "/session/events": { GET: "device" },
  "/session/attachments": { GET: "device" },
  "/providers": { GET: "device" },
  "/providers/refresh": { POST: "closed" },
  "/providers/settings": { GET: "closed", PUT: "closed" },
  "/providers/secrets": { PUT: "closed" },
  "/providers/setup": { GET: "closed", POST: "closed" },
  "/clients": { GET: "device", PUT: "device" },
  "/client-folders": { POST: "closed" },
  "/lotes": { GET: "device", POST: "device" },
  "/library": { GET: "device", POST: "device" },
  "/library/files": { GET: "device", POST: "device" },
  "/library/photo": { POST: "device" },
  "/mentions/files": { GET: "device" },
  "/mentions/commands": { GET: "device" },
  "/brand": { GET: "device", POST: "device" },
  "/brand/posts": { POST: "closed" },
  "/brand/fonts": { GET: "device", POST: "device" },
  "/tasks": { GET: "device", POST: "device" },
  "/routines": { GET: "device", POST: "device" },
  "/publications": { GET: "device", POST: "device" },
  "/video": { GET: "device", POST: "closed" },
  "/dictation": { POST: "device" },
  "/memory": { GET: "device", POST: "closed" },
  "/memory/entries": { POST: "device" },
  "/memory/obsidian": { PUT: "closed" },
  "/remote": { GET: "closed", POST: "closed" },
  "/remote/pair": { POST: "public" },
  "/remote/session": { GET: "any" },
  "/vincular": { GET: "public" },
  "/": { GET: "public" },
  "/assets/": { GET: "public" },
  "/manifest.webmanifest": { GET: "public" },
  "/sw.js": { GET: "public" },
  "/icon-192.png": { GET: "public" },
  "/icon-512.png": { GET: "public" },
  "/icon-maskable-512.png": { GET: "public" },
  "/apple-touch-icon.png": { GET: "public" },
  "/media": { GET: "ticket" },
  "/media/ticket": { POST: "device" },
}

function routeOf(path: string): string {
  return path.startsWith(ASSETS_PATH) ? ASSETS_PATH : path
}

export function isKnownRoute(path: string): boolean {
  return Object.hasOwn(ROUTE_ACCESS, routeOf(path))
}

export function routeAccess(path: string, method: string | undefined): RouteAccess {
  const rule = isKnownRoute(path) ? ROUTE_ACCESS[routeOf(path)] : undefined
  if (rule === undefined || method === undefined || !Object.hasOwn(rule, method)) return "closed"
  return rule[method as RouteMethod] ?? "closed"
}

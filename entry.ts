import { existsSync } from "fs";
import { Database } from "bun:sqlite";
import { build_options, env, handler_default } from "./build/handler.js";
import "./build/mime.conf.js";

const { serve } = globalThis.Bun;
const hostname = env("HOST", "0.0.0.0");
const port = parseInt(env("PORT", 3000));
const { httpserver, websocket } = handler_default(build_options.assets ?? true);

const DB_PATH = process.env.DB_PATH || "/data/visitors.sqlite";
let tenantLastActive = Date.now();
let knownTenantsCache: Set<string> = new Set();
let customDomainToSlugCache: Map<string, string> = new Map();
let knownTenantsLoadedAt = 0;

function refreshTenantRoutingCache(force: boolean = false) {
  const now = Date.now();
  if (!force && now - knownTenantsLoadedAt < 5000) return;
  if (!existsSync(DB_PATH)) return;
  try {
    const db = new Database(DB_PATH, { readonly: true });
    try {
      const rows = db
        .query("SELECT slug, custom_domain FROM tenants WHERE slug IS NOT NULL")
        .all() as { slug: string; custom_domain: string | null }[];
      const slugs = new Set<string>();
      const domains = new Map<string, string>();
      for (const r of rows) {
        const slug = String(r.slug).trim().toLowerCase();
        if (!slug) continue;
        slugs.add(slug);
        if (r.custom_domain) {
          const clean = String(r.custom_domain)
            .trim()
            .toLowerCase()
            .replace(/^https?:\/\//, "")
            .replace(/\/+$/, "");
          if (clean) {
            domains.set(clean, slug);
            if (clean.startsWith("www.")) {
              domains.set(clean.slice(4), slug);
            } else {
              domains.set(`www.${clean}`, slug);
            }
          }
        }
      }
      knownTenantsCache = slugs;
      customDomainToSlugCache = domains;
      knownTenantsLoadedAt = now;
    } finally {
      db.close();
    }
  } catch (err: any) {
    console.warn("[Entry] Failed to query known tenants:", err?.message);
  }
}

/**
 * Checks whether a subdomain slug belongs to a real Ether Studio tenant in SQLite.
 * Only used for wildcard *.ether.paris routing inside ether-website; cluster-level
 * non-tenant subdomains with their own Ingress rules never hit this code path.
 */
function isKnownTenantSlug(slug: string): boolean {
  const normalized = slug.trim().toLowerCase();
  if (!normalized) return false;
  refreshTenantRoutingCache(!knownTenantsCache.has(normalized));
  return knownTenantsCache.has(normalized);
}

/**
 * Resolves a custom domain (e.g. rosee-minerale.fr, www.rosee-minerale.fr) to its tenant slug.
 */
function resolveTenantByCustomDomain(host: string): string | null {
  const normalized = host.trim().toLowerCase();
  if (!normalized) return null;
  refreshTenantRoutingCache(!customDomainToSlugCache.has(normalized));
  return customDomainToSlugCache.get(normalized) || null;
}

function buildWakeupResponse(isPreview: boolean): Response {
  const title = isPreview
    ? "Mise à jour en cours..."
    : "Démarrage du site en cours...";
  const heading = isPreview
    ? "Mise à jour en cours"
    : "Démarrage du site en cours";
  const subtitle = isPreview
    ? "Application des modifications et reconnexion automatique..."
    : "Le site sort de veille et sera prêt dans quelques secondes...";
  const retryMs = isPreview ? 1000 : 2000;
  const retrySec = isPreview ? 1 : 2;

  const html = `<!DOCTYPE html>
<html lang="fr">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="refresh" content="${retrySec}">
  <title>${title}</title>
  <style>
    :root {
      --bg: #0b0a10;
      --card-bg: rgba(22, 21, 32, 0.85);
      --border: rgba(255, 255, 255, 0.08);
      --text: #f3f4f6;
      --subtext: #9ca3af;
      --accent: #8b5cf6;
    }
    @media (prefers-color-scheme: light) {
      :root {
        --bg: #f9fafb;
        --card-bg: rgba(255, 255, 255, 0.9);
        --border: rgba(0, 0, 0, 0.08);
        --text: #111827;
        --subtext: #6b7280;
        --accent: #6d28d9;
      }
    }
    body {
      margin: 0;
      padding: 16px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: var(--bg);
      color: var(--text);
      display: flex;
      align-items: center;
      justify-content: center;
      height: 100vh;
      box-sizing: border-box;
    }
    .card {
      text-align: center;
      padding: 24px 28px;
      background: var(--card-bg);
      border: 1px solid var(--border);
      border-radius: 14px;
      box-shadow: 0 4px 24px rgba(0,0,0,0.12);
      backdrop-filter: blur(12px);
      max-width: 340px;
      width: 100%;
    }
    .spinner {
      width: 22px;
      height: 22px;
      margin: 0 auto 14px auto;
      border: 2.5px solid rgba(139, 92, 246, 0.2);
      border-top-color: var(--accent);
      border-radius: 50%;
      animation: spin 0.8s cubic-bezier(0.4, 0, 0.2, 1) infinite;
    }
    h3 {
      margin: 0 0 6px 0;
      font-size: 14px;
      font-weight: 600;
      letter-spacing: -0.01em;
    }
    p {
      margin: 0;
      font-size: 12px;
      color: var(--subtext);
      line-height: 1.4;
    }
    @keyframes spin { to { transform: rotate(360deg); } }
  </style>
</head>
<body>
  <div class="card">
    <div class="spinner"></div>
    <h3>${heading}</h3>
    <p>${subtitle}</p>
  </div>
  <script>
    setTimeout(function() {
      try { window.location.reload(); } catch(e) {}
    }, ${retryMs});
  </script>
</body>
</html>`;

  return new Response(html, {
    status: 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store, no-cache, must-revalidate, max-age=0",
      pragma: "no-cache",
      "x-ether-status": "waking",
    },
  });
}

const RESERVED_SLUGS = new Set([
  "api",
  "admin",
  "studio",
  "git",
  "mail",
  "smtp",
  "www",
  "app",
  "dev",
  "staging",
  "auth",
  "login",
  "dashboard",
  "logout",
]);

const runnerUrl =
  process.env.RUNNER_API_URL ||
  (process.env.NODE_ENV === "production"
    ? "http://agent-runner.ether.svc.cluster.local:8080"
    : "http://localhost:8085");

async function proxyToRunner(
  slug: string,
  req: Request,
  rawHost: string,
  isPreview: boolean = false,
): Promise<Response | null> {
  const url = new URL(req.url);
  const prefix = isPreview ? `/dev/${slug}` : `/prod/${slug}`;
  const targetUrl = `${runnerUrl}${prefix}${url.pathname}${url.search}`;

  const forwardHeaders = new Headers(req.headers);
  forwardHeaders.set("x-forwarded-host", rawHost);
  forwardHeaders.set("accept-encoding", "identity");
  const reqBody =
    req.method !== "GET" && req.method !== "HEAD"
      ? await req.blob()
      : undefined;

  let res: Response | null = null;
  const maxAttempts = isPreview ? 3 : 1;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      res = await fetch(targetUrl, {
        method: req.method,
        headers: forwardHeaders,
        body: reqBody,
        signal: AbortSignal.timeout(15000),
      });

      if (res.ok || (res.status >= 300 && res.status < 500)) {
        break;
      }
    } catch (err: any) {
      if (attempt === maxAttempts) {
        console.warn(
          `[Proxy attempt ${attempt} failed for ${slug}]:`,
          err.message,
        );
      }
    }
    if (attempt < maxAttempts) {
      await new Promise((r) => setTimeout(r, 250));
    }
  }

  if (res && (res.ok || (res.status >= 300 && res.status < 500))) {
    const resHeaders = new Headers(res.headers);
    resHeaders.delete("content-encoding");
    resHeaders.delete("content-length");
    if (isPreview) {
      resHeaders.delete("x-frame-options");
      resHeaders.delete("content-security-policy");
    }
    const contentType = resHeaders.get("content-type") || "";
    if (contentType.includes("text/html")) {
      resHeaders.set("Cache-Control", "no-cache, no-store, must-revalidate");
      if (isPreview) {
        const html = await res.text();
        const guardScript = `<script>
(function(){
  try{
    var k='__ether_r_ts',c='__ether_r_cnt';
    var now=Date.now();
    var last=parseInt(sessionStorage.getItem(k)||'0',10);
    var count=parseInt(sessionStorage.getItem(c)||'0',10);
    if(now-last<4000){
      count++;
      sessionStorage.setItem(c,String(count));
      if(count>=3){
        console.warn('[Ether] Rapid reload loop suppressed');
        var noop=function(){};
        try{window.location.reload=noop;}catch(_){}
      }
    }else{
      sessionStorage.setItem(c,'0');
    }
    sessionStorage.setItem(k,String(now));
  }catch(_){}
})();
</script>`;
        const modifiedHtml = html.includes("<head>")
          ? html.replace("<head>", `<head>${guardScript}`)
          : `${guardScript}${html}`;
        return new Response(modifiedHtml, {
          status: res.status,
          statusText: res.statusText,
          headers: resHeaders,
        });
      }
    }
    return new Response(res.body, {
      status: res.status,
      statusText: res.statusText,
      headers: resHeaders,
    });
  }

  // If server is compiling, installing dependencies, or waking from sleep, serve a friendly
  // auto-refreshing wait screen for HTML requests instead of falling through to a starter page.
  const wantsHtml =
    req.method === "GET" &&
    (req.headers.get("accept")?.includes("text/html") || url.pathname === "/");
  if (wantsHtml) {
    return buildWakeupResponse(isPreview);
  }

  return new Response("Site en cours de démarrage, veuillez réessayer.", {
    status: 503,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "retry-after": "2",
      "cache-control": "no-store",
    },
  });
}

function isScannerProbe(pathname: string): boolean {
  const p = pathname.toLowerCase();
  if (
    p.startsWith("/wp-") ||
    p.startsWith("/xmlrpc") ||
    p.startsWith("/.env") ||
    p.startsWith("/.git") ||
    p.startsWith("/php") ||
    p.startsWith("/actuator") ||
    p.startsWith("/setup.cgi") ||
    p.startsWith("/solr") ||
    p.startsWith("/autodiscover") ||
    p.startsWith("/config.")
  ) {
    return true;
  }
  const exts = [
    ".php",
    ".asp",
    ".aspx",
    ".jsp",
    ".cgi",
    ".env",
    ".git",
    ".bak",
    ".old",
  ];
  for (let i = 0; i < exts.length; i++) {
    if (p.endsWith(exts[i])) return true;
  }
  return false;
}

async function handleTenantProdRequest(
  slug: string,
  req: Request,
  rawHost: string,
): Promise<Response | null> {
  const url = new URL(req.url);

  // 1. Instant 404 for vulnerability scanners
  if (isScannerProbe(url.pathname)) {
    return new Response("Not Found", { status: 404 });
  }

  const userAgent = req.headers.get("user-agent") || "";
  const isCrawler =
    /Googlebot|bingbot|yandex|Baiduspider|DuckDuckBot/i.test(userAgent);
  const targetPodUrl = `http://web-prod.tenant-${slug}.svc.cluster.local:3000`;

  // Quick check if the tenant pod is awake
  let isAwake = false;
  try {
    const probe = await fetch(`${targetPodUrl}/api/_health`, {
      signal: AbortSignal.timeout(200),
    });
    if (probe.ok) isAwake = true;
  } catch {}

  // 2. Search crawler policy: if asleep, serve pre-rendered static HTML directly from runner snapshot in 5ms
  if (isCrawler && !isAwake) {
    try {
      const snapRes = await fetch(`${runnerUrl}/snapshot/${slug}`, {
        signal: AbortSignal.timeout(1000),
      });
      if (snapRes.ok) {
        return new Response(snapRes.body, {
          status: 200,
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Cache-Control": "public, max-age=3600",
            "X-Served-By": "Ether-Static-Crawler-Cache",
          },
        });
      }
    } catch {}
  }

  // 3. If asleep and visitor is human: wake up the pod in background (~800ms) while holding connection
  if (!isAwake) {
    try {
      console.log(
        `[wake-on-request] Scaling up pod for tenant '${slug}'...`,
      );
      const scaleProc = Bun.spawn(
        [
          "kubectl",
          "scale",
          "deployment/web-prod",
          "--replicas=1",
          "-n",
          `tenant-${slug}`,
        ],
        { stdout: "pipe", stderr: "pipe" },
      );
      await scaleProc.exited;

      for (let attempt = 0; attempt < 80; attempt++) {
        try {
          const check = await fetch(`${targetPodUrl}/api/_health`, {
            signal: AbortSignal.timeout(250),
          });
          if (check.ok) {
            isAwake = true;
            break;
          }
        } catch {}
        await new Promise((r) => setTimeout(r, 100));
      }
    } catch (err: any) {
      console.warn(
        `[wake-on-request] Failed to scale up tenant ${slug}:`,
        err.message,
      );
    }
  }

  // 4. Proxy to the live tenant pod if awake
  if (isAwake) {
    const forwardHeaders = new Headers(req.headers);
    forwardHeaders.set(
      "host",
      `web-prod.tenant-${slug}.svc.cluster.local:3000`,
    );
    forwardHeaders.set("x-forwarded-host", rawHost);
    forwardHeaders.set("accept-encoding", "identity");

    const reqBody =
      req.method !== "GET" && req.method !== "HEAD"
        ? await req.blob()
        : undefined;

    try {
      const podRes = await fetch(
        `${targetPodUrl}${url.pathname}${url.search}`,
        {
          method: req.method,
          headers: forwardHeaders,
          body: reqBody,
        },
      );

      const resHeaders = new Headers(podRes.headers);
      resHeaders.delete("content-encoding");
      resHeaders.delete("content-length");

      return new Response(podRes.body, {
        status: podRes.status,
        statusText: podRes.statusText,
        headers: resHeaders,
      });
    } catch (err: any) {
      console.warn(
        `[Proxy to tenant pod failed for ${slug}]:`,
        err.message,
      );
    }
  }

  // 5. Fallback to runner if tenant pod is not yet provisioned
  return proxyToRunner(slug, req, rawHost, false);
}

const serverOptions: any = {
  baseURI: env("ORIGIN", undefined),
  hostname,
  port,
  development: env("SERVERDEV", build_options.development ?? false),
  error(error: any) {
    console.error(error);
    return new Response("Uh oh!!", { status: 500 });
  },
  async fetch(req: Request, srv: any) {
    const rawHost =
      req.headers.get("x-forwarded-host") || req.headers.get("host") || "";
    const host = rawHost.split(":")[0].toLowerCase();
    const url = new URL(req.url);

    // 1. If running in a tenant namespace with TENANT_SLUG defined (e.g. web-prod)
    const envSlug = process.env.TENANT_SLUG;
    if (envSlug) {
      if (url.pathname === "/api/_health") {
        return Response.json({
          ok: true,
          slug: envSlug,
          lastActive: tenantLastActive,
        });
      }
      tenantLastActive = Date.now();
      try {
        const proxied = await proxyToRunner(envSlug, req, rawHost, false);
        if (proxied) return proxied;
      } catch (err: any) {
        console.warn(
          `[Proxy to runner failed for tenant ${envSlug}]:`,
          err.message,
        );
      }
      return buildWakeupResponse(false);
    }

    // 2. Check if host is a preview subdomain (e.g. preview-tester.ether.paris)
    if (host.startsWith("preview-") && host.endsWith(".ether.paris")) {
      const candidate = host.slice(8).replace(".ether.paris", "");
      if (candidate.length > 0 && !RESERVED_SLUGS.has(candidate)) {
        if (!isKnownTenantSlug(candidate)) {
          return new Response("Not Found", { status: 404 });
        }
        if (req.headers.get("upgrade")?.toLowerCase() === "websocket") {
          const protocol =
            req.headers.get("sec-websocket-protocol") || "vite-hmr";
          const targetWsUrl = `${runnerUrl.replace(/^http/, "ws")}/dev/${candidate}${url.pathname}${url.search}`;
          const upgraded = srv.upgrade(req, {
            data: { targetWsUrl, protocol, tenantSlug: candidate },
            headers: protocol
              ? { "Sec-WebSocket-Protocol": protocol }
              : undefined,
          });
          if (upgraded) return undefined;
        }

        try {
          const proxied = await proxyToRunner(candidate, req, rawHost, true);
          if (proxied) return proxied;
        } catch (err: any) {
          console.warn(`[Preview proxy failed for ${candidate}]:`, err.message);
        }
      }
    }

    // 3. Check if host is a published tenant (e.g. tester.ether.paris)
    if (
      host.endsWith(".ether.paris") &&
      !host.startsWith("preview-") &&
      host !== "ether.paris" &&
      host !== "www.ether.paris" &&
      host !== "studio.ether.paris"
    ) {
      const candidate = host.replace(".ether.paris", "");
      if (candidate.length > 0 && !RESERVED_SLUGS.has(candidate)) {
        if (!isKnownTenantSlug(candidate)) {
          return new Response("Not Found", { status: 404 });
        }
        try {
          const proxied = await handleTenantProdRequest(
            candidate,
            req,
            rawHost,
          );
          if (proxied) return proxied;
        } catch (err: any) {
          console.warn(`[Tenant proxy failed for ${candidate}]:`, err.message);
        }
      }
    }

    // 4. Check if host is a custom tenant domain (e.g. rosee-minerale.fr, sabbaghmedical.com)
    if (
      host &&
      host !== "ether.paris" &&
      host !== "www.ether.paris" &&
      host !== "studio.ether.paris" &&
      !host.endsWith(".ether.paris") &&
      host !== "localhost" &&
      host !== "127.0.0.1"
    ) {
      const customSlug = resolveTenantByCustomDomain(host);
      if (customSlug) {
        try {
          const proxied = await handleTenantProdRequest(
            customSlug,
            req,
            rawHost,
          );
          if (proxied) return proxied;
        } catch (err: any) {
          console.warn(
            `[Custom domain proxy failed for ${host} -> ${customSlug}]:`,
            err.message,
          );
        }
        return buildWakeupResponse(false);
      }
    }

    // Fallback: standard SvelteKit application
    return httpserver(req, srv);
  },
  websocket: {
    open(ws: any) {
      if (ws.data?.targetWsUrl) {
        const protocol = ws.data.protocol || "vite-hmr";
        const queue: any[] = [];
        ws.data.queue = queue;
        try {
          const targetWs = new WebSocket(ws.data.targetWsUrl, protocol);
          ws.data.targetWs = targetWs;

          targetWs.onopen = () => {
            while (queue.length > 0) {
              const msg = queue.shift();
              try {
                targetWs.send(msg);
              } catch {}
            }
          };

          targetWs.onmessage = (event: any) => {
            try {
              ws.send(event.data);
            } catch {}
          };

          targetWs.onclose = (event: any) => {
            try {
              ws.close(event.code, event.reason);
            } catch {}
          };

          targetWs.onerror = (err: any) => {
            console.warn(
              `[Entry WS Proxy] Error for ${ws.data?.tenantSlug}:`,
              err.message,
            );
          };
        } catch (err: any) {
          console.error(
            `[Entry WS Proxy] Failed to connect to ${ws.data.targetWsUrl}:`,
            err.message,
          );
          try {
            ws.close(1011, "Backend dev server unreachable");
          } catch {}
        }
      } else if (websocket?.open) {
        websocket.open(ws);
      }
    },
    message(ws: any, message: any) {
      if (ws.data?.targetWs && ws.data.targetWs.readyState === WebSocket.OPEN) {
        try {
          ws.data.targetWs.send(message);
        } catch {}
      } else if (ws.data?.queue) {
        ws.data.queue.push(message);
      } else if (websocket?.message) {
        websocket.message(ws, message);
      }
    },
    close(ws: any, code: number, reason: string) {
      if (ws.data?.targetWs) {
        try {
          ws.data.targetWs.close(code, reason);
        } catch {}
      } else if (websocket?.close) {
        websocket.close(ws, code, reason);
      }
    },
  },
};

console.info(`Listening on ${hostname + ":" + port} (Websocket)`);
serve(serverOptions);

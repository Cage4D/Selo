// Hosted provider proxy. The browser calls /api/provider/<blockfrost path>; vercel.json rewrites that to
// /api/provider?path=<blockfrost path>&<original query>. The Demeter key is added here and never leaves the server.
export const config = { runtime: "edge" };

const ALLOWED = /^(addresses|assets|txs|blocks|epochs|scripts|network|genesis|health|tx\/submit|utils\/txs\/evaluate)(\/|$)/;
const MAX_BODY = 32 * 1024;

export default async function handler(req: Request): Promise<Response> {
  const keys = [process.env.PROVIDER_API_KEY, process.env.PROVIDER_API_KEY_BACKUP].filter(Boolean) as string[];
  // Blockfrost itself takes `project_id`; Demeter's Blockfrost ports take `dmtr-api-key` (same rule as vite.config.ts).
  const upstream = (process.env.PROVIDER_URL || (keys[0]?.startsWith("preprod") ? "https://cardano-preprod.blockfrost.io/api/v0" : "")).replace(/\/$/, "");
  const authHeader = /blockfrost\.io/.test(upstream) ? "project_id" : "dmtr-api-key";
  if (!upstream || keys.length === 0) return json(503, "Provider proxy is not configured.");

  const url = new URL(req.url);
  const path = (url.searchParams.get("path") ?? "").replace(/^\/+/, "");
  url.searchParams.delete("path");
  if (!ALLOWED.test(path) || path.includes("..")) return json(403, `Path not allowed: ${path}`);
  if (req.method !== "GET" && req.method !== "POST") return json(405, "Method not allowed.");

  let body: ArrayBuffer | undefined;
  if (req.method === "POST") {
    body = await req.arrayBuffer();
    if (body.byteLength > MAX_BODY) return json(413, "Request body too large.");
  }

  const target = `${upstream}/${path}${url.searchParams.size ? `?${url.searchParams}` : ""}`;
  let res: Response | undefined;
  for (const key of keys) {
    res = await fetch(target, {
      method: req.method,
      headers: { [authHeader]: key, "content-type": req.headers.get("content-type") ?? "application/json" },
      body,
    });
    // Fall through to the backup key only when the primary is out of quota or rate limited.
    if (res.status !== 402 && res.status !== 429) break;
  }

  const headers = new Headers({ "content-type": res!.headers.get("content-type") ?? "application/json" });
  // Short shared cache for reads so many visitors polling the same vaults cost one upstream call.
  headers.set("cache-control", req.method === "GET" && res!.ok ? "public, s-maxage=5" : "no-store");
  return new Response(res!.body, { status: res!.status, headers });
}

function json(status: number, message: string): Response {
  return new Response(JSON.stringify({ status_code: status, message }), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

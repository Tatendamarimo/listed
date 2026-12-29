import type { Answer, Lookup } from "../types";
import { unquote } from "../parse";

export type QueryType = "TXT" | "MX" | "CNAME" | "A" | "AAAA" | "NS" | "SOA";
const CODE: Record<QueryType, number> = { A: 1, NS: 2, CNAME: 5, SOA: 6, MX: 15, TXT: 16, AAAA: 28 };

// Fixed endpoints: user input only ever reaches the query string.
export const RESOLVERS = {
  cloudflare: "https://cloudflare-dns.com/dns-query",
  google: "https://dns.google/resolve",
} as const;

interface DohRecord { name: string; type: number; TTL: number; data: string }
interface DohBody { Status: number; Answer?: DohRecord[]; Authority?: DohRecord[] }

const TIMEOUT_MS = 4000;

async function query(resolver: keyof typeof RESOLVERS, name: string, type: QueryType): Promise<DohBody> {
  const url = `${RESOLVERS[resolver]}?name=${encodeURIComponent(name)}&type=${type}`;
  let last: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, { headers: { accept: "application/dns-json" }, signal: AbortSignal.timeout(TIMEOUT_MS), cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = (await res.json()) as DohBody;
      // 0 = NOERROR, 3 = NXDOMAIN. Anything else (usually SERVFAIL) is not evidence of absence.
      if (body.Status !== 0 && body.Status !== 3) throw new Error(body.Status === 2 ? "SERVFAIL" : `DNS status ${body.Status}`);
      return body;
    } catch (err) { last = err; }
  }
  throw last;
}

export function toAnswer(type: QueryType, data: string, ttl: number): Answer {
  if (type === "MX") {
    const [priority, host = ""] = data.split(/\s+/);
    return { value: host, priority: Number(priority), ttl };
  }
  return { value: type === "TXT" ? unquote(data) : data, ttl };
}

export async function lookup(resolver: keyof typeof RESOLVERS, name: string, type: QueryType): Promise<Lookup> {
  try {
    const body = await query(resolver, name, type);
    const answers = (body.Answer ?? []).filter((r) => r.type === CODE[type]).map((r) => toAnswer(type, r.data, r.TTL));
    const negativeTtl = body.Authority?.find((r) => r.type === CODE.SOA)?.TTL;
    return { ok: true, answers, ...(negativeTtl === undefined ? {} : { negativeTtl }) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "lookup failed" };
  }
}

/** The zone that holds a name: the owner of the SOA returned for it. */
export async function findZone(name: string): Promise<string | null> {
  for (const resolver of ["cloudflare", "google"] as const) {
    try {
      const body = await query(resolver, name, "SOA");
      const soa = [...(body.Answer ?? []), ...(body.Authority ?? [])].find((r) => r.type === CODE.SOA);
      if (soa) return soa.name.toLowerCase().replace(/\.$/, "");
    } catch { /* try the next resolver */ }
  }
  return null;
}

import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { type DnsClient, checkDomain } from "@/lib/check";
import { findZone, lookup } from "@/lib/dns/doh";
import { askNameserver, isPublicIPv4 } from "@/lib/dns/nameserver";
import { isHostname, normalizeDomain } from "@/lib/names";
import { MAX_RECORDS } from "@/lib/parse";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY = 64 * 1024;
const Body = z.object({
  domain: z.string().max(300),
  records: z.array(z.object({
    type: z.enum(["TXT", "MX", "CNAME"]),
    name: z.string().max(253).refine((n) => n === "@" || isHostname(n), "invalid name"),
    value: z.string().min(1).max(4096),
    priority: z.number().int().min(0).max(65535).optional(),
  })).min(1).max(MAX_RECORDS),
});

const client: DnsClient = { zone: findZone, public: lookup, nameserver: askNameserver, isPublicAddress: isPublicIPv4 };

export async function POST(req: Request): Promise<NextResponse> {
  const requestId = randomUUID();
  const started = performance.now();
  const fail = (status: number, error: string) =>
    NextResponse.json({ error, requestId }, { status, headers: { "x-request-id": requestId } });

  const text = await req.text();
  if (text.length > MAX_BODY) return fail(413, "That is too much text for one check.");
  let json: unknown;
  try { json = JSON.parse(text); } catch { return fail(400, "The request was not valid JSON."); }
  const body = Body.safeParse(json);
  if (!body.success) return fail(400, "One of the records is not valid. Check the pasted text.");
  const domain = normalizeDomain(body.data.domain);
  if (!domain) return fail(400, "Enter the domain you added in Resend, such as example.com.");

  try {
    const report = await checkDomain(domain, body.data.records, client);
    // Outcomes only. Domains and record values stay out of the logs.
    console.log(JSON.stringify({
      event: "check", requestId, ms: Math.round(performance.now() - started), provider: report.provider?.name ?? null,
      results: report.results.map((r) => ({ type: r.expected.type, status: r.status, code: r.diagnosis.code })),
    }));
    return NextResponse.json(report, { headers: { "x-request-id": requestId, "cache-control": "no-store" } });
  } catch (err) {
    console.error(JSON.stringify({ event: "check_failed", requestId, error: err instanceof Error ? err.message : String(err) }));
    return fail(500, "The check failed on our side. Try again.");
  }
}

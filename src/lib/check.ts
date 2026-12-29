import type { Answer, CheckReport, Diagnosis, ExpectedRecord, Lookup, RecordResult, SourceId, SourceView, Status } from "./types";
import { type Context, type Probes, explainAbsent, judge } from "./diagnose";
import { hostInZone, registrableDomain, toFqdn } from "./names";
import { identifyProvider } from "./providers";
import { formatDuration } from "./format";
import type { QueryType } from "./dns/doh";

/** Everything that touches the network, so the logic below can be tested without it. */
export interface DnsClient {
  zone(name: string): Promise<string | null>;
  public(resolver: "cloudflare" | "google", name: string, type: QueryType): Promise<Lookup>;
  nameserver(ips: string[], name: string, type: QueryType): Promise<Lookup>;
  isPublicAddress(ip: string): boolean;
}

export async function checkDomain(domain: string, records: ExpectedRecord[], dns: DnsClient): Promise<CheckReport> {
  const zone = (await dns.zone(domain)) ?? registrableDomain(domain);
  // A nonexistent domain returns its TLD's SOA. Never treat the TLD as the zone.
  const safeZone = domain === zone || (domain.endsWith(`.${zone}`) && zone.includes(".") && zone.length >= registrableDomain(domain).length)
    ? zone : registrableDomain(domain);
  const ns = await dns.public("cloudflare", safeZone, "NS");
  const nameservers = ns.ok ? ns.answers.map((a) => a.value.toLowerCase().replace(/\.$/, "")).sort() : [];
  const ips = (await Promise.all(nameservers.slice(0, 3).map((h) => dns.public("cloudflare", h, "A"))))
    .flatMap((l) => (l.ok ? l.answers.slice(0, 1).map((a) => a.value) : [])).filter(dns.isPublicAddress);
  const provider = identifyProvider(nameservers);

  const results = await Promise.all(records.map((expected) => {
    const fqdn = toFqdn(expected.name, domain);
    return checkRecord(expected, { domain, zone: safeZone, fqdn, provider: provider?.name ?? "your DNS provider" }, ips, dns);
  }));
  return { domain, zone: safeZone, nameservers, ...(provider ? { provider } : {}), checkedAt: new Date().toISOString(), results };
}

async function checkRecord(expected: ExpectedRecord, ctx: Context, ips: string[], dns: DnsClient): Promise<RecordResult> {
  const { type } = expected;
  const [nameserver, cloudflare, google] = await Promise.all([
    ips.length ? dns.nameserver(ips, ctx.fqdn, type) : Promise.resolve<Lookup>({ ok: false, error: "no address" }),
    dns.public("cloudflare", ctx.fqdn, type),
    dns.public("google", ctx.fqdn, type),
  ]);
  const lookups: Record<SourceId, Lookup> = { nameserver, cloudflare, google };
  const sources = (Object.keys(lookups) as SourceId[]).map((id) => view(id, lookups[id], expected, ctx));
  const finish = (status: Status, diagnosis: Diagnosis): RecordResult =>
    ({ expected, fqdn: ctx.fqdn, host: hostInZone(ctx.fqdn, ctx.zone), status, diagnosis, sources });

  const reachable = sources.filter((s) => s.state !== "unavailable");
  if (!reachable.length) {
    return finish("unknown", {
      code: "lookup_failed", title: "Could not look this up",
      detail: "Neither your nameservers nor the public resolvers gave a usable answer, so this says nothing about the record.",
      steps: ["Check again in a minute.", "If it keeps failing, look for a DNSSEC or nameserver problem at your registrar."],
    });
  }

  // The nameserver holds the truth. Public resolvers only stand in when it cannot be asked.
  const truthIds: SourceId[] = nameserver.ok ? ["nameserver"] : ["cloudflare", "google"];
  const matching = truthIds.find((id) => sources.find((s) => s.source === id)?.state === "match");
  if (matching) {
    const behind = reachable.filter((s) => s.state !== "match");
    const verdict = judge(expected, answersOf(lookups[matching]), ctx)!;
    if (!behind.length) return finish("pass", verdict.diagnosis);
    const wait = Math.max(...behind.map((s) => s.ttl ?? 0));
    const names = behind.map((s) => (s.source === "google" ? "Google" : "Cloudflare")).join(" and ");
    return finish("waiting", {
      code: "propagating", title: "Correct, but not visible everywhere yet",
      detail: nameserver.ok
        ? `Your nameserver has the right value. ${names} still ${behind.length > 1 ? "have" : "has"} an older answer cached.`
        : `One public resolver has the right value. ${names} still has an older answer cached.`,
      steps: ["Leave the record as it is.",
        wait > 0 ? `Check again in ${formatDuration(wait)}, when the cached answer expires. Then restart verification in Resend.`
          : "Check again in a few minutes, then restart verification in Resend."],
    });
  }

  const truth = truthIds.map((id) => lookups[id]).find((l) => l.ok && l.answers.length) ?? { ok: true as const, answers: [] };
  let diagnosis = judge(expected, answersOf(truth), ctx)?.diagnosis;
  diagnosis ??= explainAbsent(expected, await probe(expected, ctx, nameserver.ok ? ips : [], dns), ctx);

  const cached = Math.max(0, ...sources.filter((s) => s.source !== "nameserver").map((s) => s.ttl ?? 0));
  if (cached > 60) {
    diagnosis = { ...diagnosis, steps: [...diagnosis.steps, `After you save, public resolvers can keep the old answer for up to ${formatDuration(cached)}.`] };
  }
  return finish("fix", diagnosis);
}

const answersOf = (l: Lookup): Answer[] => (l.ok ? l.answers : []);

function view(source: SourceId, l: Lookup, e: ExpectedRecord, ctx: Context): SourceView {
  if (!l.ok) return { source, state: "unavailable", values: [] };
  const verdict = judge(e, l.answers, ctx);
  const ttl = l.answers.length ? Math.min(...l.answers.map((a) => a.ttl)) : l.negativeTtl;
  return {
    source, state: verdict ? (verdict.match ? "match" : "different") : "missing",
    ...(ttl === undefined ? {} : { ttl }),
    values: l.answers.slice(0, 10).map((a) => (a.priority === undefined ? a.value : `${a.priority} ${a.value}`).slice(0, 2048)),
  };
}

async function probe(e: ExpectedRecord, ctx: Context, ips: string[], dns: DnsClient): Promise<Probes> {
  const ask = async (name: string, type: QueryType): Promise<Answer[]> =>
    answersOf(ips.length ? await dns.nameserver(ips, name, type) : await dns.public("cloudflare", name, type));
  const doubledName = `${ctx.fqdn}.${ctx.zone}`;
  // For updates.example.com, "send" typed on its own lands at send.example.com.
  const bare = ctx.fqdn.endsWith(`.${ctx.domain}`) ? ctx.fqdn.slice(0, -(ctx.domain.length + 1)) : "";
  const higher = ctx.domain !== ctx.zone && bare ? `${bare}.${ctx.zone}` : null;

  const [doubled, high, root, cnameAtName, a, aaaa, txt, mx] = await Promise.all([
    doubledName.length <= 253 ? ask(doubledName, e.type) : [],
    higher ? ask(higher, e.type) : [],
    ctx.fqdn !== ctx.domain ? ask(ctx.domain, e.type) : [],
    e.type !== "CNAME" ? ask(ctx.fqdn, "CNAME") : [],
    ...(["A", "AAAA", "TXT", "MX"] as const).map((t) => (e.type === "CNAME" ? ask(ctx.fqdn, t) : Promise.resolve<Answer[]>([]))),
  ]);
  const otherTypes = Object.entries({ A: a, AAAA: aaaa, TXT: txt, MX: mx }).flatMap(([t, found]) => (found?.length ? [t] : []));
  return { doubled, root, cnameAtName, otherTypes, ...(higher ? { wrongLevel: { fqdn: higher, answers: high } } : {}) };
}


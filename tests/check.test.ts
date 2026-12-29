import { describe, expect, it } from "vitest";
import { type DnsClient, checkDomain } from "@/lib/check";
import type { Answer, ExpectedRecord, Lookup } from "@/lib/types";
import { toMarkdown } from "@/lib/format";

const KEY = `p=${"MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQ".repeat(5)}IDAQAB`;
const SPF: ExpectedRecord = { type: "TXT", name: "send", value: "v=spf1 include:amazonses.com ~all" };
const MX: ExpectedRecord = { type: "MX", name: "send", value: "feedback-smtp.us-east-1.amazonses.com", priority: 10 };
const DKIM: ExpectedRecord = { type: "TXT", name: "resend._domainkey", value: KEY };
const CNAME: ExpectedRecord = { type: "CNAME", name: "send", value: "send.forge.rmta.net" };

type Zone = Record<string, string[]>;
const parse = (type: string, v: string, ttl: number): Answer => {
  const m = type === "MX" ? v.match(/^(\d+) (.+)$/) : null;
  return m ? { priority: Number(m[1]), value: m[2]!, ttl } : { value: v, ttl };
};
/** Keys are "TYPE name". `cached` overrides what public resolvers see. */
function fake(zone: Zone, opts: { cached?: Zone; google?: Zone; authDown?: boolean; publicDown?: boolean; zoneName?: string } = {}): DnsClient {
  const from = (z: Zone, name: string, type: string, ttl: number): Lookup =>
    ({ ok: true, answers: (z[`${type} ${name}`] ?? []).map((v) => parse(type, v, ttl)), negativeTtl: 900 });
  return {
    zone: async () => opts.zoneName ?? "example.com",
    isPublicAddress: () => true,
    nameserver: async (_ips, name, type) => (opts.authDown ? { ok: false, error: "timed out" } : from(zone, name, type, 3600)),
    public: async (resolver, name, type) => {
      if (type === "NS") return { ok: true, answers: [{ value: "ada.ns.cloudflare.com.", ttl: 1 }] };
      if (name.endsWith("cloudflare.com")) return { ok: true, answers: [{ value: "1.1.1.1", ttl: 1 }] };
      if (opts.publicDown) return { ok: false, error: "SERVFAIL" };
      return from((resolver === "google" ? opts.google : undefined) ?? opts.cached ?? zone, name, type, 300);
    },
  };
}
async function run(e: ExpectedRecord, zone: Zone, opts?: Parameters<typeof fake>[1], domain = "example.com") {
  const r = (await checkDomain(domain, [e], fake(zone, opts))).results[0]!;
  return { ...r, code: r.diagnosis.code };
}

describe("records that pass", () => {
  it.each<[string, ExpectedRecord, Zone, string]>([
    ["exact SPF", SPF, { "TXT send.example.com": [SPF.value] }, "ok"],
    ["SPF beside an unrelated TXT", SPF, { "TXT send.example.com": ["site-verification=1", SPF.value] }, "ok"],
    ["MX, ignoring case and trailing dot", MX, { "MX send.example.com": ["10 Feedback-SMTP.us-east-1.amazonses.com."] }, "ok"],
    ["DKIM with extra tags", DKIM, { "TXT resend._domainkey.example.com": [`v=DKIM1; k=rsa; ${KEY}`] }, "ok"],
    ["CNAME", CNAME, { "CNAME send.example.com": ["send.forge.rmta.net."] }, "ok"],
    ["a different but valid DMARC", { type: "TXT", name: "_dmarc", value: "v=DMARC1; p=none;" }, { "TXT _dmarc.example.com": ["v=DMARC1; p=reject"] }, "ok_dmarc_differs"],
    ["MX with a lower-ranked backup", MX, { "MX send.example.com": [`10 ${MX.value}`, "20 mx.other.com"] }, "ok_extra_mx"],
  ])("%s", async (_n, e, zone, code) => expect(await run(e, zone)).toMatchObject({ status: "pass", code }));
});

describe("records that need a fix", () => {
  it.each<[string, ExpectedRecord, Zone, string]>([
    ["nothing published", SPF, {}, "missing"],
    ["domain typed twice", SPF, { "TXT send.example.com.example.com": [SPF.value] }, "doubled_domain"],
    ["placed on the root", MX, { "MX example.com": [`10 ${MX.value}`] }, "at_root"],
    ["CNAME blocks a TXT", SPF, { "CNAME send.example.com": ["x.host.com."] }, "cname_blocks_record"],
    ["proxied CNAME", CNAME, { "A send.example.com": ["104.16.0.1"] }, "cname_proxied"],
    ["old MX and TXT block the CNAME", CNAME, { "MX send.example.com": [`10 ${MX.value}`], "TXT send.example.com": [SPF.value] }, "cname_conflict"],
    ["CNAME elsewhere", CNAME, { "CNAME send.example.com": ["x.host.com."] }, "value_differs"],
    ["domain appended to CNAME", CNAME, { "CNAME send.example.com": ["send.forge.rmta.net.example.com."] }, "domain_appended_to_value"],
    ["domain appended to MX", MX, { "MX send.example.com": [`10 ${MX.value}.example.com.`] }, "domain_appended_to_value"],
    ["wrong region", MX, { "MX send.example.com": ["10 feedback-smtp.eu-west-1.amazonses.com."] }, "region_mismatch"],
    ["two regions", MX, { "MX send.example.com": [`10 ${MX.value}`, "10 feedback-smtp.eu-west-1.amazonses.com."] }, "multiple_regions"],
    ["wrong priority", MX, { "MX send.example.com": [`20 ${MX.value}`] }, "mx_priority"],
    ["competing mail server", MX, { "MX send.example.com": [`10 ${MX.value}`, "1 aspmx.l.google.com."] }, "mx_competing"],
    ["two SPF records", SPF, { "TXT send.example.com": [SPF.value, "v=spf1 include:_spf.google.com ~all"] }, "spf_multiple"],
    ["SPF without SES", SPF, { "TXT send.example.com": ["v=spf1 include:_spf.google.com ~all"] }, "spf_missing_include"],
    ["SPF with -all", SPF, { "TXT send.example.com": ["v=spf1 include:amazonses.com -all"] }, "spf_differs"],
    ["quotes stored as text", SPF, { "TXT send.example.com": [`"${SPF.value}"`] }, "literal_quotes"],
    ["cut-off key", DKIM, { "TXT resend._domainkey.example.com": [KEY.slice(0, 120)] }, "dkim_truncated"],
    ["key with a space", DKIM, { "TXT resend._domainkey.example.com": [`${KEY.slice(0, 60)} ${KEY.slice(60)}`] }, "dkim_spaces"],
    ["SPF in the DKIM record", DKIM, { "TXT resend._domainkey.example.com": [SPF.value] }, "dkim_has_spf"],
    ["another key", DKIM, { "TXT resend._domainkey.example.com": ["p=AAAAB3NzaC1yc2EAAAADAQABAAABAQ"] }, "dkim_differs"],
    ["two keys", DKIM, { "TXT resend._domainkey.example.com": [KEY, "p=AAAAB3NzaC1yc2E"] }, "dkim_multiple"],
  ])("%s", async (_n, e, zone, code) => {
    const r = await run(e, zone);
    expect(r).toMatchObject({ status: "fix", code });
    expect(r.diagnosis.steps.length).toBeGreaterThan(0);
  });
  it("spots a record added one level too high for a subdomain", async () => {
    const r = await run(SPF, { "TXT send.example.com": [SPF.value] }, {}, "updates.example.com");
    expect(r).toMatchObject({ code: "wrong_level", host: "send.updates" });
  });
  it("names the provider and the exact text for the name field", async () => {
    expect((await run(SPF, {}, {}, "updates.example.com")).diagnosis.steps[0]).toMatch(/In Cloudflare.*Type send\.updates/);
  });
});

describe("caches and failures", () => {
  const good = { "TXT send.example.com": [SPF.value] };
  it("waits when the nameserver is right and a resolver is behind", async () => {
    const r = await run(SPF, good, { google: {} });
    expect(r).toMatchObject({ status: "waiting", code: "propagating" });
    expect(r.diagnosis.steps[1]).toMatch(/15 minutes/);
  });
  it("trusts the nameserver over a stale correct cache", async () => {
    expect(await run(SPF, {}, { cached: good })).toMatchObject({ status: "fix", code: "missing" });
  });
  it("falls back to public resolvers when the nameserver is unreachable", async () => {
    expect((await run(SPF, good, { authDown: true })).status).toBe("pass");
    expect((await run(SPF, good, { authDown: true, google: {} })).status).toBe("waiting");
    expect((await run(SPF, {}, { authDown: true })).code).toBe("missing");
  });
  it("never reports a failed lookup as a missing record", async () => {
    expect(await run(SPF, good, { authDown: true, publicDown: true })).toMatchObject({ status: "unknown", code: "lookup_failed" });
  });
  it("does not mistake a TLD for the zone of an unregistered domain", async () => {
    expect((await checkDomain("example.com", [SPF], fake({}, { zoneName: "com" }))).zone).toBe("example.com");
  });
  it("produces a report that can be pasted into a ticket", async () => {
    expect(toMarkdown(await checkDomain("example.com", [MX], fake({})))).toContain("## Needs a fix: MX send.example.com");
  });
});

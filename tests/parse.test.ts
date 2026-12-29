import { describe, expect, it } from "vitest";
import { parseRecords } from "@/lib/parse";
import { normalizeDomain, toFqdn } from "@/lib/names";

const KEY = "p=MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDDQwODZs5a8LsLOM0cdArf";
const MX = { type: "MX", name: "send", value: "feedback-smtp.us-east-1.amazonses.com", priority: 10 };
const SPF = { type: "TXT", name: "send", value: "v=spf1 include:amazonses.com ~all" };
const DKIM = { type: "TXT", name: "resend._domainkey", value: KEY };

describe("parseRecords", () => {
  it("reads the API response, including the domain", () => {
    const r = parseRecords(JSON.stringify({ name: "example.com", records: [
      { record: "SPF", name: "send", type: "MX", ttl: "Auto", status: "not_started", value: MX.value, priority: 10 },
      { record: "SPF", name: "send", type: "TXT", ttl: "Auto", value: '"v=spf1 include:amazonses.com ~all"' },
      { record: "DKIM", name: "resend._domainkey", type: "TXT", value: KEY },
      { record: "SPF", name: "mail", type: "CNAME", value: "send.forge.rmta.net" },
    ] }));
    expect(r).toEqual({ domain: "example.com", issues: [], records: [MX, SPF, DKIM, { type: "CNAME", name: "mail", value: "send.forge.rmta.net" }] });
  });
  it("unwraps a webhook payload", () => {
    expect(parseRecords(JSON.stringify({ type: "domain.updated", data: { name: "a.com", records: [DKIM] } })).records).toEqual([DKIM]);
  });
  it("reads tab-separated rows with a header in any order", () => {
    const text = `Name\tType\tContent\tTTL\tPriority\tStatus\nsend\tMX\t${MX.value}\tAuto\t10\tNot Started\nsend\tTXT\t${SPF.value}\tAuto\t\tPending`;
    expect(parseRecords(text).records).toEqual([MX, SPF]);
  });
  it("reads tab-separated rows without a header", () => {
    expect(parseRecords(`MX\tsend\t${MX.value}\tAuto\t10\tnot_started\nTXT\tresend._domainkey\t${KEY}\tAuto`).records).toEqual([MX, DKIM]);
  });
  it.each([
    ["type first", ["Type", "Name", "Value", "TTL", "Priority"], ["MX", "send", MX.value, "Auto", "10", "TXT", "send", SPF.value, "Auto"]],
    ["name first", ["Name", "Type", "Value", "TTL", "Priority"], ["send", "MX", MX.value, "Auto", "10", "send", "TXT", SPF.value, "Auto"]],
    ["no header, with headings", [], ["DKIM and SPF", "MX", "send", MX.value, "Auto", "10", "SPF", "TXT", "send", SPF.value]],
  ])("reads one cell per line: %s", (_n, head, cells) => {
    expect(parseRecords([...head, ...cells].join("\n")).records).toEqual([MX, SPF]);
  });
  it("reads single-spaced lines", () => {
    expect(parseRecords(`MX send ${MX.value} 10\nMX send 10 ${MX.value}\nTXT send ${SPF.value} Auto`).records).toEqual([MX, SPF]);
  });
  it("reads zone files, joining quoted chunks", () => {
    const zone = `; resend\nsend.example.com. 300 IN MX 10 ${MX.value}.\nresend._domainkey 300 IN TXT "${KEY.slice(0, 20)}" "${KEY.slice(20)}"`;
    expect(parseRecords(zone).records).toEqual([{ ...MX, name: "send.example.com" }, DKIM]);
  });
  it("reads markdown tables", () => {
    expect(parseRecords(`| Type | Name | Value |\n|---|---|---|\n| TXT | \`send\` | \`${SPF.value}\` |`).records).toEqual([SPF]);
  });
  it("refuses a shortened value instead of reporting a false mismatch", () => {
    const r = parseRecords("TXT\tresend._domainkey\tp=MIGfMA0GC[...]IDAQAB");
    expect(r.records).toEqual([]);
    expect(r.issues[0]).toMatch(/shortened/);
  });
  it("explains input it cannot use", () => {
    expect(parseRecords("hello world").issues).toHaveLength(1);
    expect(parseRecords("{}").issues[0]).toMatch(/records/);
    expect(parseRecords("{\"records\":[null,3]}").issues).toHaveLength(1);
    expect(parseRecords("  ")).toEqual({ records: [], issues: [] });
  });
});

describe("names", () => {
  it.each([
    ["send", "example.com", "send.example.com"],
    ["send", "updates.example.com", "send.updates.example.com"],
    ["send.updates", "updates.example.com", "send.updates.example.com"],
    ["send", "send.com", "send.send.com"],
    ["send.example.co.uk.", "example.co.uk", "send.example.co.uk"],
    ["@", "example.com", "example.com"],
  ])("%s on %s is %s", (name, domain, out) => expect(toFqdn(name, domain)).toBe(out));
  it("cleans up typed domains and rejects the rest", () => {
    expect(normalizeDomain(" https://Example.com/path ")).toBe("example.com");
    expect(normalizeDomain("me@updates.example.com")).toBe("updates.example.com");
    for (const bad of ["", "com", "localhost", "10.0.0.1", "exa mple.com", "foo.internal"]) expect(normalizeDomain(bad)).toBeNull();
  });
});

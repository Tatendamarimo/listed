import { parse } from "tldts";

const LABEL = /^(?!-)[a-z0-9_-]{1,63}(?<!-)$/;

export function cleanHost(input: string): string {
  return input.trim().toLowerCase().replace(/\.+$/, "");
}

export function isHostname(input: string): boolean {
  const host = cleanHost(input);
  return host.length > 0 && host.length <= 253 && host.split(".").every((l) => LABEL.test(l));
}

/** Accepts what people actually type: URLs, email addresses, trailing dots. */
export function normalizeDomain(input: string): string | null {
  const host = cleanHost(
    input.trim().replace(/^[a-z]+:\/\//i, "").replace(/^.*@/, "").replace(/[/?#:].*$/, ""),
  );
  const info = parse(host);
  if (!info.domain || info.isIp || !(info.isIcann || info.isPrivate) || !isHostname(host)) return null;
  return host;
}

export function registrableDomain(domain: string): string {
  return parse(domain).domain ?? domain;
}

/**
 * Resend shows names relative to the registrable domain ("send.updates" for
 * updates.example.com), while its API can return bare or fully qualified names.
 */
export function toFqdn(name: string, domain: string): string {
  const host = cleanHost(name);
  if (host === "" || host === "@") return domain;
  if (host === domain || host.endsWith(`.${domain}`)) return host;
  const root = registrableDomain(domain);
  if (host === root || host.endsWith(`.${root}`)) return host;
  const sub = domain === root ? "" : domain.slice(0, -(root.length + 1));
  if (sub && (host === sub || host.endsWith(`.${sub}`))) return `${host}.${root}`;
  return `${host}.${domain}`;
}

/** The part a DNS provider expects in its Name field. */
export function hostInZone(fqdn: string, zone: string): string {
  if (fqdn === zone) return "@";
  return fqdn.endsWith(`.${zone}`) ? fqdn.slice(0, -(zone.length + 1)) : fqdn;
}

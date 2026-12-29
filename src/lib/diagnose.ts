import type { Answer, Diagnosis, DiagnosisCode, ExpectedRecord } from "./types";
import { cleanHost, hostInZone } from "./names";

export interface Context {
  domain: string;
  zone: string;
  fqdn: string;
  /** Where records are edited, e.g. "Cloudflare" or "your DNS provider". */
  provider: string;
}

/** Extra lookups made only when the record is absent, to explain where it went. */
export interface Probes {
  doubled?: Answer[];
  wrongLevel?: { fqdn: string; answers: Answer[] };
  root?: Answer[];
  cnameAtName?: Answer[];
  /** Types other than CNAME that exist at a name which should hold a CNAME. */
  otherTypes?: string[];
}

export type Verdict = { match: boolean; diagnosis: Diagnosis };

const SES_FEEDBACK = /^feedback-smtp\.([a-z0-9-]+)\.amazonses\.com$/;
const squash = (s: string) => s.trim().replace(/\s+/g, " ");
const isSpf = (s: string) => /^"?v=spf1(\s|$)/i.test(s.trim());

export function tag(value: string, name: string): string | undefined {
  for (const part of value.split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim().toLowerCase() === name) return part.slice(i + 1).trim();
  }
  return undefined;
}

export function kindOf(e: ExpectedRecord): "spf" | "dkim" | "dmarc" | "mx" | "cname" | "txt" {
  if (e.type === "MX") return "mx";
  if (e.type === "CNAME") return "cname";
  if (isSpf(e.value)) return "spf";
  if (/^v=dmarc1/i.test(e.value)) return "dmarc";
  if (/_domainkey/i.test(e.name) || tag(e.value, "p")) return "dkim";
  return "txt";
}

const say = (code: DiagnosisCode, title: string, detail: string, steps: string[], found?: string): Diagnosis =>
  ({ code, title, detail, steps, ...(found === undefined ? {} : { found }) });
const good = (d?: Diagnosis): Verdict =>
  ({ match: true, diagnosis: d ?? say("ok", "Published correctly", "The public value matches the one from Resend.", []) });
const bad = (d: Diagnosis): Verdict => ({ match: false, diagnosis: d });

/** Judges the answers at the expected name. Returns null when there are none. */
export function judge(e: ExpectedRecord, answers: Answer[], ctx: Context): Verdict | null {
  if (!answers.length) return null;
  const at = hostInZone(ctx.fqdn, ctx.zone);
  const replace = `In ${ctx.provider}, edit the ${e.type} record named ${at} and replace its value with the one from Resend.`;
  const kind = kindOf(e);

  if (kind === "mx" || kind === "cname") return judgeHost(e, answers, ctx, at, replace);

  const quoted = answers.find((a) => /^["“].*["”]$/.test(a.value.trim()));
  const values = answers.map((a) => a.value);
  if (quoted && squash(quoted.value.trim().slice(1, -1)) === squash(e.value)) {
    return bad(say("literal_quotes", "The quotation marks became part of the value",
      "The provider adds its own quotes, so the ones you pasted are now stored as text.",
      [`In ${ctx.provider}, edit the TXT record named ${at} and delete the quotation marks at both ends.`], quoted.value));
  }

  if (kind === "spf") {
    const spf = values.filter(isSpf);
    if (spf.length > 1) {
      return bad(say("spf_multiple", `${spf.length} SPF records share this name`,
        "A name may have only one SPF record. With more than one, receiving servers treat SPF as a permanent error.",
        [`In ${ctx.provider}, keep the SPF record from Resend at ${at} and delete the others.`,
         "If another service also needs this name, combine every include: into a single record instead."],
        spf.find((v) => squash(v) !== squash(e.value)) ?? spf[1]));
    }
    if (!spf.length) return null;
    if (squash(spf[0]!).toLowerCase() === squash(e.value).toLowerCase()) return good();
    const wanted = e.value.match(/include:\S+/gi) ?? [];
    const absent = wanted.filter((w) => !spf[0]!.toLowerCase().includes(w.toLowerCase()));
    if (absent.length) {
      return bad(say("spf_missing_include", `SPF is missing ${absent.join(" ")}`,
        "An SPF record exists here, but it does not authorize the servers Resend sends from.",
        [`In ${ctx.provider}, edit the TXT record named ${at} and add ${absent.join(" ")} before the final "all" term.`,
         "Do not add a second SPF record at this name."], spf[0]));
    }
    return bad(say("spf_differs", "SPF is not the exact value from Resend",
      "It authorizes the right servers, but Resend asks for an exact match and may not verify it.", [replace], spf[0]));
  }

  if (kind === "dmarc") {
    const dmarc = values.filter((v) => /^v=dmarc1/i.test(v));
    if (!dmarc.length) return null;
    if (dmarc.length > 1 || !/^(none|quarantine|reject)$/i.test(tag(dmarc[0]!, "p") ?? "")) {
      return bad(say("dmarc_invalid", dmarc.length > 1 ? "More than one DMARC record" : "The DMARC policy is not valid",
        dmarc.length > 1 ? "Receivers ignore DMARC when a domain publishes more than one record."
          : "DMARC needs p=none, p=quarantine or p=reject.",
        [dmarc.length > 1 ? `In ${ctx.provider}, delete all but one TXT record named ${at}.` : replace], dmarc[0]));
    }
    if (squash(dmarc[0]!) === squash(e.value)) return good();
    return good(say("ok_dmarc_differs", "You already have a valid DMARC policy",
      `It differs from the suggestion you pasted, which is fine. The published policy is p=${tag(dmarc[0]!, "p")}.`, [], dmarc[0]));
  }

  if (kind === "dkim") return judgeDkim(e, values, ctx, at, replace);

  return values.some((v) => squash(v) === squash(e.value)) ? good()
    : bad(say("value_differs", "The value is different", "A TXT record exists at this name, but not with the value you pasted.", [replace], values[0]));
}

function judgeDkim(e: ExpectedRecord, values: string[], ctx: Context, at: string, replace: string): Verdict {
  const key = (v: string) => (tag(v, "p") ?? v).replace(/["\s]/g, "");
  const want = key(e.value);
  const exact = values.find((v) => tag(v, "p") === want);
  if (exact && values.length > 1) {
    return bad(say("dkim_multiple", "Extra TXT records share the DKIM name",
      "Your key is here, but receivers may read one of the other records instead, so signatures can fail at random.",
      [`In ${ctx.provider}, delete every TXT record named ${at} except the one from Resend.`], values.find((v) => v !== exact)));
  }
  if (exact) return good();
  const found = values.find((v) => tag(v, "p") !== undefined) ?? values[0]!;
  const have = key(found);
  if (have === want) {
    return bad(say("dkim_spaces", "The key has spaces or quotes inside it",
      "Every character of the key is there, but a stray space or quotation mark was saved with it.", [replace], found));
  }
  if (isSpf(found)) {
    return bad(say("dkim_has_spf", "An SPF value is stored where the DKIM key belongs",
      "The two TXT records were probably swapped or pasted into the wrong rows.",
      [`In ${ctx.provider}, edit the TXT record named ${at} and paste the value that starts with p=.`], found));
  }
  if (have.length > 20 && want.startsWith(have)) {
    return bad(say("dkim_truncated", `The key is cut off after ${have.length} of ${want.length} characters`,
      "The start is right and the end is missing. Some provider forms cut long values without warning.",
      ["Copy the value again with the copy button in Resend.", replace,
       "If the field has a length limit, split the value into quoted parts of up to 255 characters."], found));
  }
  return bad(say("dkim_differs", "This is a different DKIM key",
    "A key is published, but not the one you pasted. It is often left over from a domain that was removed and added again.", [replace], found));
}

function judgeHost(e: ExpectedRecord, answers: Answer[], ctx: Context, at: string, replace: string): Verdict {
  const want = cleanHost(e.value);
  const show = (a: Answer) => (a.priority === undefined ? cleanHost(a.value) : `${a.priority} ${cleanHost(a.value)}`);
  const hit = answers.find((a) => cleanHost(a.value) === want);
  const others = answers.filter((a) => a !== hit);
  const region = want.match(SES_FEEDBACK)?.[1];
  const otherRegions = region ? others.flatMap((a) => cleanHost(a.value).match(SES_FEEDBACK)?.[1] ?? []) : [];

  if (hit) {
    if (otherRegions.length) {
      return bad(say("multiple_regions", "MX records point to more than one region",
        `${region} is right for this domain. ${otherRegions.join(" and ")} should not be here, and Resend rejects the mix.`,
        [`In ${ctx.provider}, delete the MX record at ${at} for ${otherRegions.join(" and ")}.`], show(others[0]!)));
    }
    if (e.priority !== undefined && hit.priority !== e.priority) {
      return bad(say("mx_priority", `Priority is ${hit.priority}, not ${e.priority}`, "The mail server is right. Only the priority differs.",
        [`In ${ctx.provider}, set the priority of the MX record named ${at} to ${e.priority}.`], show(hit)));
    }
    if (e.type === "MX" && others.length) {
      const ahead = others.filter((a) => (a.priority ?? 0) <= (hit.priority ?? 0));
      const list = others.map((a) => cleanHost(a.value)).join(", ");
      if (ahead.length) {
        return bad(say("mx_competing", "Another mail server is ahead of this one",
          `Mail goes to the lowest priority number first, and ${cleanHost(ahead[0]!.value)} has ${ahead[0]!.priority}.`,
          [`If ${ctx.fqdn} is where you receive normal email, do not delete those records. Use a separate subdomain in Resend instead.`,
           `If nothing else uses them, delete the other MX records at ${at} in ${ctx.provider}.`], show(ahead[0]!)));
      }
      return good(say("ok_extra_mx", "Published correctly", `Other mail servers are also listed here, behind this one: ${list}.`, []));
    }
    return good();
  }

  const appended = answers.find((a) => [ctx.zone, ctx.domain].some((z) => cleanHost(a.value) === `${want}.${z}`));
  if (appended) {
    return bad(say("domain_appended_to_value", "Your domain was added to the end of the value",
      "The provider treated the value as relative and appended your domain to it.",
      [`In ${ctx.provider}, edit the ${e.type} record named ${at} and end the value with a dot: ${want}.`], show(appended)));
  }
  if (region && otherRegions.length) {
    return bad(say("region_mismatch", `This points to ${otherRegions[0]}, but the domain is in ${region}`,
      "The record is in the right place with the wrong AWS region.",
      [`In ${ctx.provider}, change the MX value at ${at} to ${want}.`], show(others[0]!)));
  }
  return bad(say("value_differs", e.type === "MX" ? "A different mail server is listed" : "The CNAME points somewhere else",
    `${ctx.fqdn} is in use, but it does not point to ${want}.`,
    [`Check whether another service uses ${ctx.fqdn}. If so, set a different Return-Path subdomain in Resend and use the new records.`,
     `If not, change the value to ${want} in ${ctx.provider}.`], show(answers[0]!)));
}

export function addSteps(e: ExpectedRecord, ctx: Context): string[] {
  const at = hostInZone(ctx.fqdn, ctx.zone);
  return [
    `In ${ctx.provider}, add a ${e.type} record. Type ${at} in the name field, without ${ctx.zone} after it.`,
    `Paste the value from Resend${e.priority === undefined ? "" : ` and set the priority to ${e.priority}`}.`,
    ...(e.type === "CNAME" ? ["If the provider can proxy traffic, turn the proxy off for this record (DNS only)."] : []),
  ];
}

/** Explains an absent record, using the probes to tell "never added" from "added in the wrong place". */
export function explainAbsent(e: ExpectedRecord, p: Probes, ctx: Context): Diagnosis {
  const at = hostInZone(ctx.fqdn, ctx.zone);
  const isIt = (answers?: Answer[]) => !!answers?.length && !!judge(e, answers, ctx)?.match;

  if (p.doubled?.length && isIt(p.doubled)) {
    return say("doubled_domain", "Your domain is in the name twice",
      `The record is published at ${ctx.fqdn}.${ctx.zone}, because the provider adds ${ctx.zone} by itself.`,
      [`In ${ctx.provider}, edit the record and change its name to ${at}.`]);
  }
  if (p.wrongLevel && isIt(p.wrongLevel.answers)) {
    return say("wrong_level", "The record is one level too high",
      `It is published at ${p.wrongLevel.fqdn}, but your sending domain is ${ctx.domain}.`,
      [`In ${ctx.provider}, change the record's name to ${at}.`]);
  }
  if (isIt(p.root)) {
    return say("at_root", `The record is on ${ctx.domain} itself`,
      `Resend looks for it at ${ctx.fqdn}.`,
      [`In ${ctx.provider}, change the record's name to ${at}.`,
       ...(e.type === "MX" ? ["Do this soon. On the main domain, this record can redirect your normal incoming mail."] : [])]);
  }
  if (e.type === "CNAME" && p.otherTypes?.length) {
    if (p.otherTypes.every((t) => t === "A" || t === "AAAA")) {
      return say("cname_proxied", "Only an address is visible, not the CNAME",
        "Either the CNAME is proxied, which hides it, or an address record is using this name.",
        [`In ${ctx.provider}, find ${at}. If it is a CNAME, turn the proxy off (on Cloudflare, the cloud icon should be gray).`,
         "If it is an A or AAAA record, delete it if unused, then add the CNAME."]);
    }
    return say("cname_conflict", `${p.otherTypes.join(" and ")} records are in the way`,
      "A CNAME cannot share its name with any other record type.",
      [`If nothing uses them, delete the ${p.otherTypes.join(" and ")} records at ${at} in ${ctx.provider}, then add the CNAME.`,
       "If something does, set a different Return-Path subdomain in Resend and add the records it gives you."]);
  }
  if (e.type !== "CNAME" && p.cnameAtName?.length) {
    return say("cname_blocks_record", "A CNAME is using this name",
      `${ctx.fqdn} points to ${cleanHost(p.cnameAtName[0]!.value)}, so no ${e.type} record can exist beside it.`,
      [`If nothing uses the CNAME, delete it in ${ctx.provider}.`, ...addSteps(e, ctx)]);
  }
  return say("missing", "Not published", `No ${e.type} record from Resend exists at ${ctx.fqdn}.`, addSteps(e, ctx));
}

import type { ExpectedRecord, RecordType } from "./types";
import { cleanHost, isHostname, normalizeDomain } from "./names";

export interface ParseResult {
  records: ExpectedRecord[];
  /** Present when the paste itself names the domain (API responses do). */
  domain?: string;
  issues: string[];
}

export const MAX_RECORDS = 20;
export const MAX_INPUT = 50_000;

const TYPES = new Set(["TXT", "MX", "CNAME"]);
const STATUS = /^(not[ _]started|verified|pending|failed|failure|temporary[ _]failure|partially[ _]\w+|success|missing)$/i;
const HEADING = /^(dkim|spf|dmarc|tracking|receiving|sending|records?|dns records|domain verification|enable (sending|receiving)|(dkim|spf|dmarc)( and (dkim|spf|dmarc))?|.*\((optional|recommended|required)\)|optional|recommended|required|copy|add)$/i;
const HEADER: Record<string, Field> = {
  type: "type", "record type": "type", name: "name", host: "name", "host / name": "name", hostname: "name",
  value: "value", content: "value", data: "value", "points to": "value",
  priority: "priority", ttl: "ttl", status: "ignore", record: "ignore",
};
type Field = "type" | "name" | "value" | "priority" | "ttl" | "ignore";

const isType = (s: string): boolean => TYPES.has(s.trim().toUpperCase());
const isTtl = (s: string): boolean => /^(auto|\d+\s*(s|sec|min|m|h|hr|hours?|minutes?|seconds?))$/i.test(s);
const isNumber = (s: string): boolean => /^\d+$/.test(s);

/** Joins BIND-style quoted chunks and drops the quotes providers wrap around TXT values. */
export function unquote(value: string): string {
  const v = value.trim();
  const chunks = v.match(/"((?:[^"\\]|\\.)*)"/g);
  if (chunks && v.replace(/"((?:[^"\\]|\\.)*)"/g, "").trim() === "") {
    return chunks.map((c) => c.slice(1, -1).replace(/\\(.)/g, "$1")).join("");
  }
  return v;
}

function build(type: string, name: string | undefined, rawValue: string | undefined, priority: number | undefined, issues: string[]): ExpectedRecord | null {
  const t = type.trim().toUpperCase() as RecordType;
  if (name === undefined || !rawValue?.trim()) {
    issues.push(`Found a ${t} record without a ${name === undefined ? "name" : "value"}. Copy the whole row from Resend.`);
    return null;
  }
  let value = unquote(rawValue);
  if (t === "MX") {
    const withPriority = value.match(/^(\d+)\s+(\S+)$/);
    if (withPriority) {
      priority ??= Number(withPriority[1]);
      value = withPriority[2]!;
    }
  }
  if (/…|\.\.\.|\[\.+\]/.test(value)) {
    issues.push(`The value for ${name} (${t}) is shortened with an ellipsis. Use the copy button beside it in Resend to get all of it.`);
    return null;
  }
  const host = cleanHost(name);
  if (host !== "" && host !== "@" && !isHostname(host)) {
    issues.push(`"${name.slice(0, 60)}" is not a valid record name.`);
    return null;
  }
  if (t !== "TXT") {
    value = cleanHost(value);
    if (!isHostname(value)) {
      issues.push(`The ${t} value for ${name} should be a hostname, but reads "${value.slice(0, 60)}".`);
      return null;
    }
  }
  return { type: t, name: host || "@", value, ...(t === "MX" && priority !== undefined ? { priority } : {}) };
}

function fromJson(text: string): ParseResult | null {
  if (!/^[[{]/.test(text)) return null;
  let json: unknown;
  try { json = JSON.parse(text); } catch { return null; }
  const issues: string[] = [];
  const outer = json as Record<string, unknown>;
  const body = (Array.isArray(json) ? { records: json } : (outer.data ?? outer)) as Record<string, unknown>;
  const list = Array.isArray(body.records) ? body.records : null;
  if (!list) return { records: [], issues: ["This JSON has no \"records\" list. Paste the response from Resend's domain endpoint."] };
  const records = list.flatMap((item) => {
    const r = item as Record<string, unknown> | null;
    if (typeof r?.type !== "string") return [];
    if (!isType(r.type)) { issues.push(`Skipped a ${r.type.slice(0, 10)} record. Only MX, TXT and CNAME are checked.`); return []; }
    const priority = r.priority === undefined || r.priority === null || r.priority === "" ? NaN : Number(r.priority);
    const rec = build(r.type, typeof r.name === "string" ? r.name : undefined, typeof r.value === "string" ? r.value : undefined,
      Number.isInteger(priority) ? priority : undefined, issues);
    return rec ? [rec] : [];
  });
  const domain = typeof body.name === "string" ? normalizeDomain(body.name) ?? undefined : undefined;
  return { records, domain, issues };
}

/** Sorts loose cells into fields. Order in Resend is always name before value. */
function fromCells(cells: string[], issues: string[]): ExpectedRecord | null {
  const typeAt = cells.findIndex(isType);
  const type = cells[typeAt]!;
  const rest = cells.filter((c, i) => i !== typeAt && c !== "" && !STATUS.test(c) && !isTtl(c));
  const numbers = rest.filter(isNumber).map(Number);
  // A TTL without a unit is indistinguishable from a priority except by size.
  const priority = numbers.find((n) => n <= 100);
  const [name, value] = rest.filter((c) => !isNumber(c) && !HEADING.test(c));
  return build(type, name, value, priority, issues);
}

function splitLine(line: string): string[] {
  if (line.includes("|")) return line.replace(/^\s*\||\|\s*$/g, "").split("|").map((c) => c.trim().replace(/^`|`$/g, ""));
  if (line.includes("\t")) return line.split("\t").map((c) => c.trim());
  return line.trim().split(/\s{2,}/);
}

/** `name [ttl] [IN] TYPE data`, or `TYPE name data` separated by single spaces. */
function fromSpaced(line: string, issues: string[]): ExpectedRecord | null | undefined {
  const zone = line.match(/^(\S+)\s+(?:(\d+)\s+)?(?:IN\s+)?(TXT|MX|CNAME)\s+(.+)$/i);
  if (zone && !isType(zone[1]!)) return build(zone[3]!, zone[1], trimTail(zone[4]!, zone[3]!), undefined, issues);
  const typed = line.match(/^(TXT|MX|CNAME)\s+(\S+)\s+(.+)$/i);
  if (typed) {
    const tail = trimTail(typed[3]!, typed[1]!);
    const mx = isMx(typed[1]!) ? tail.match(/^(\S+)\s+(?:auto\s+)?(\d+)$/i) : null;
    return mx && !isNumber(mx[1]!) ? build("MX", typed[2], mx[1], Number(mx[2]), issues) : build(typed[1]!, typed[2], tail, undefined, issues);
  }
  return undefined;
}
const isMx = (t: string): boolean => t.toUpperCase() === "MX";

function trimTail(value: string, type: string): string {
  let v = value.trim().replace(/\s+(not[ _]started|verified|pending|failed)$/i, "").replace(/\s+auto$/i, "");
  if (isMx(type)) v = v.replace(/\s+auto\s+(\d+)$/i, " $1");
  return v;
}

function fromText(text: string): ParseResult {
  const issues: string[] = [];
  const records: ExpectedRecord[] = [];
  const lines = text.split(/\r?\n/).filter((l) => l.trim() && !/^\s*[;#$]/.test(l) && !/^[\s|:-]+$/.test(l));
  let header: Field[] | null = null;
  const loose: string[] = [];

  for (const line of lines) {
    const cells = splitLine(line);
    const fields = cells.map((c) => HEADER[c.toLowerCase()]);
    if (cells.length > 1 && fields.filter(Boolean).length >= 2 && fields.includes("type")) {
      header = fields.map((f) => f ?? "ignore");
      continue;
    }
    if (cells.length > 2 && cells.some(isType)) {
      let rec: ExpectedRecord | null;
      if (header && header.length === cells.length && isType(cells[header.indexOf("type")] ?? "")) {
        const get = (f: Field) => { const i = header!.indexOf(f); return i < 0 ? undefined : cells[i]; };
        const p = get("priority");
        rec = build(get("type")!, get("name"), get("value"), p && isNumber(p) ? Number(p) : undefined, issues);
      } else rec = fromCells(cells, issues);
      if (rec) records.push(rec);
      continue;
    }
    const spaced = fromSpaced(line.trim(), issues);
    if (spaced !== undefined) { if (spaced) records.push(spaced); continue; }
    loose.push(...cells);
  }

  // Copying a rendered table often puts every cell on its own line.
  const cells = loose.filter((c) => !HEADER[c.toLowerCase()] && !HEADING.test(c));
  const typeAt = cells.flatMap((c, i) => (isType(c) ? [i] : []));
  if (typeAt.length) {
    const headerWords = loose.map((c) => HEADER[c.toLowerCase()]).filter(Boolean);
    const nameAt = headerWords.indexOf("name");
    const nameFirst = nameAt >= 0 ? nameAt < headerWords.indexOf("type") : typeAt[0] === 1;
    const shift = nameFirst ? 1 : 0;
    typeAt.forEach((at, i) => {
      const next = typeAt[i + 1];
      const rec = fromCells(cells.slice(Math.max(0, at - shift), next === undefined ? undefined : next - shift), issues);
      if (rec) records.push(rec);
    });
  }
  return { records, issues };
}

export function parseRecords(input: string): ParseResult {
  const text = input.trim();
  if (!text) return { records: [], issues: [] };
  if (text.length > MAX_INPUT) return { records: [], issues: ["That is more text than a domain's records should need. Paste only the records."] };
  const result = fromJson(text) ?? fromText(text);
  const seen = new Set<string>();
  result.records = result.records.filter((r) => {
    const key = JSON.stringify(r);
    return seen.has(key) ? false : (seen.add(key), true);
  });
  if (result.records.length > MAX_RECORDS) {
    result.records = result.records.slice(0, MAX_RECORDS);
    result.issues.push(`Only the first ${MAX_RECORDS} records are checked.`);
  }
  if (!result.records.length && !result.issues.length) {
    result.issues.push("No MX, TXT or CNAME records found in this text. Put one per line: type, name, value.");
  }
  return result;
}

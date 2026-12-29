import type { CheckReport, SourceId } from "./types";

export function formatDuration(seconds: number): string {
  const unit = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  if (seconds < 60) return unit(Math.max(0, Math.round(seconds)), "second");
  if (seconds < 5400) return unit(Math.ceil(seconds / 60), "minute");
  if (seconds < 172800) return unit(Math.ceil(seconds / 3600), "hour");
  return unit(Math.ceil(seconds / 86400), "day");
}

export const SOURCE_NAME: Record<SourceId, string> = { nameserver: "Your nameserver", cloudflare: "Cloudflare", google: "Google" };
export const STATUS_NAME = { pass: "Correct", waiting: "Waiting", fix: "Needs a fix", unknown: "Not checked" } as const;

export interface DiffPart { text: string; changed: boolean }

/** Marks the span between the shared start and shared end, folding long shared runs. */
export function diffAgainst(text: string, other: string, keep = 28): DiffPart[] {
  const max = Math.min(text.length, other.length);
  let start = 0;
  while (start < max && text[start] === other[start]) start++;
  let end = 0;
  while (end < max - start && text[text.length - 1 - end] === other[other.length - 1 - end]) end++;
  // Grow to whole words ("eu-west-1", not "eu-we"). Keys have no separators, so the reach is bounded.
  const breaks = /[.\s:;=]/;
  const before = text.slice(Math.max(0, start - 16), start).split("").reverse().findIndex((c) => breaks.test(c));
  if (before > 0) start -= before;
  const after = text.slice(text.length - end, text.length - end + 16).split("").findIndex((c) => breaks.test(c));
  if (after > 0) end -= after;
  const head = text.slice(0, start), tail = end ? text.slice(-end) : "";
  const fold = (s: string, side: "head" | "tail") => s.length <= keep * 2 ? s
    : side === "head" ? `${s.slice(0, 12)}…${s.slice(-keep)}` : `${s.slice(0, keep)}…${s.slice(-12)}`;
  return [
    { text: fold(head, "head"), changed: false },
    { text: text.slice(start, text.length - end), changed: true },
    { text: fold(tail, "tail"), changed: false },
  ].filter((p) => p.text);
}

/** Plain Markdown for a support ticket or a teammate with DNS access. */
export function toMarkdown(report: CheckReport): string {
  const lines = [`# DNS check for ${report.domain}`, "", `Checked ${report.checkedAt}`,
    `Nameservers: ${report.nameservers.join(", ") || "not found"}${report.provider ? ` (${report.provider.name})` : ""}`];
  for (const r of report.results) {
    lines.push("", `## ${STATUS_NAME[r.status]}: ${r.expected.type} ${r.fqdn}`, "", `${r.diagnosis.title}. ${r.diagnosis.detail}`, "",
      `- Expected: \`${r.expected.priority === undefined ? "" : `${r.expected.priority} `}${r.expected.value}\``);
    for (const s of r.sources) {
      const seen = s.state === "unavailable" ? "no answer" : s.values.map((v) => `\`${v}\``).join(", ") || "no record";
      lines.push(`- ${SOURCE_NAME[s.source]}: ${seen}${s.ttl === undefined ? "" : ` (TTL ${s.ttl}s)`}`);
    }
    if (r.diagnosis.steps.length) lines.push("", ...r.diagnosis.steps.map((s, i) => `${i + 1}. ${s}`));
  }
  return `${lines.join("\n")}\n`;
}

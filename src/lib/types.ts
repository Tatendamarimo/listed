export type RecordType = "TXT" | "MX" | "CNAME";

/** A record as Resend asks for it. `name` may be relative ("send") or fully qualified. */
export interface ExpectedRecord {
  type: RecordType;
  name: string;
  value: string;
  priority?: number;
}

export interface Answer {
  value: string;
  priority?: number;
  /** Seconds. Configured TTL from a nameserver, remaining cache time from a public resolver. */
  ttl: number;
}

export type Lookup =
  | { ok: true; answers: Answer[]; /** How long a "no such record" answer is cached. */ negativeTtl?: number }
  | { ok: false; error: string };

export type SourceId = "nameserver" | "cloudflare" | "google";

export interface SourceView {
  source: SourceId;
  state: "match" | "different" | "missing" | "unavailable";
  ttl?: number;
  values: string[];
}

export type Status = "pass" | "waiting" | "fix" | "unknown";

export type DiagnosisCode =
  | "ok" | "ok_dmarc_differs" | "ok_extra_mx"
  | "propagating" | "lookup_failed"
  | "missing" | "doubled_domain" | "wrong_level" | "at_root"
  | "cname_blocks_record" | "cname_conflict" | "cname_proxied"
  | "domain_appended_to_value" | "region_mismatch" | "multiple_regions"
  | "mx_priority" | "mx_competing"
  | "spf_multiple" | "spf_missing_include" | "spf_differs"
  | "literal_quotes" | "dkim_truncated" | "dkim_spaces" | "dkim_has_spf" | "dkim_multiple" | "dkim_differs"
  | "dmarc_invalid" | "value_differs";

export interface Diagnosis {
  code: DiagnosisCode;
  title: string;
  detail: string;
  steps: string[];
  /** The published value closest to the expected one, for the side-by-side diff. */
  found?: string;
}

export interface RecordResult {
  expected: ExpectedRecord;
  /** Absolute name that was looked up. */
  fqdn: string;
  /** What to type in the provider's "Name" field, relative to the zone. */
  host: string;
  status: Status;
  diagnosis: Diagnosis;
  sources: SourceView[];
}

export interface CheckReport {
  domain: string;
  zone: string;
  nameservers: string[];
  provider?: { name: string; url: string };
  checkedAt: string;
  results: RecordResult[];
}

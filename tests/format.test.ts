import { expect, it } from "vitest";
import { diffAgainst, formatDuration } from "@/lib/format";

const changed = (a: string, b: string) => diffAgainst(a, b).filter((p) => p.changed).map((p) => p.text);

it("marks whole words, on both sides", () => {
  const eu = "10 feedback-smtp.eu-west-1.amazonses.com", us = "10 feedback-smtp.us-east-1.amazonses.com";
  expect(changed(eu, us)).toEqual(["eu-west-1"]);
  expect(changed(us, eu)).toEqual(["us-east-1"]);
});
it("marks only the missing end of a cut-off key", () => {
  const key = `p=${"abcdefghij".repeat(20)}`;
  expect(changed(key, key.slice(0, 102))).toEqual([key.slice(102)]);
  expect(changed(key.slice(0, 102), key)).toEqual([]);
});
it("rounds waits up, never down", () => {
  expect([1, 59, 61, 3600, 7201, 172800].map(formatDuration)).toEqual(["1 second", "59 seconds", "2 minutes", "60 minutes", "3 hours", "2 days"]);
});

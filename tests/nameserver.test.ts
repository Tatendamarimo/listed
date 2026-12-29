import { createSocket, type Socket } from "node:dgram";
import { createServer, type Server } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import packet from "dns-packet";
import { askNameserver, isPublicIPv4 } from "@/lib/dns/nameserver";

let udp: Socket | undefined, tcp: Server | undefined;
afterEach(() => { udp?.close(); tcp?.close(); udp = tcp = undefined; });

const AA = 1 << 10, TC = 1 << 9;
function reply(query: Buffer, flags: number, answers: packet.Answer[] = []): Buffer {
  const q = packet.decode(query);
  return packet.encode({ type: "response", id: q.id, flags, questions: q.questions, answers });
}
async function serve(onQuery: (q: Buffer) => Buffer): Promise<number> {
  udp = createSocket("udp4");
  udp.on("message", (m, from) => udp!.send(onQuery(m), from.port, from.address));
  await new Promise<void>((r) => udp!.bind(0, "127.0.0.1", r));
  return udp.address().port;
}

describe("askNameserver", () => {
  it("joins TXT chunks and returns the configured TTL", async () => {
    const port = await serve((q) => reply(q, AA, [{ type: "TXT", name: "a.example.com", ttl: 3600, data: ["p=abc", "def"] }]));
    expect(await askNameserver(["127.0.0.1"], "a.example.com", "TXT", port)).toEqual({ ok: true, answers: [{ value: "p=abcdef", ttl: 3600 }] });
  });
  it("rejects referrals that are not authoritative", async () => {
    const port = await serve((q) => reply(q, 0));
    expect(await askNameserver(["127.0.0.1"], "a.example.com", "TXT", port)).toEqual({ ok: false, error: "not authoritative" });
  });
  it("retries over TCP when the reply is truncated", async () => {
    const port = await serve((q) => reply(q, AA | TC));
    tcp = createServer((s) => s.on("data", (d) => {
      const out = reply((d as Buffer).subarray(2), AA, [{ type: "MX", name: "a.example.com", ttl: 60, data: { preference: 10, exchange: "mx.example.com" } }]);
      s.write(Buffer.concat([Buffer.from([out.length >> 8, out.length & 255]), out]));
    }));
    await new Promise<void>((r) => tcp!.listen(port, "127.0.0.1", r));
    expect(await askNameserver(["127.0.0.1"], "a.example.com", "MX", port)).toEqual({ ok: true, answers: [{ value: "mx.example.com", priority: 10, ttl: 60 }] });
  });
  it("ignores replies with the wrong id and times out", async () => {
    const port = await serve((q) => { const r = reply(q, AA); r.writeUInt16BE((r.readUInt16BE(0) + 1) & 0xffff, 0); return r; });
    expect(await askNameserver(["127.0.0.1"], "a.example.com", "TXT", port)).toEqual({ ok: false, error: "timed out" });
  });
});

it("only allows public nameserver addresses", () => {
  for (const ip of ["127.0.0.1", "10.1.2.3", "169.254.169.254", "172.17.0.1", "192.168.1.1", "100.64.0.1", "0.0.0.0", "::1", "x"]) expect(isPublicIPv4(ip)).toBe(false);
  for (const ip of ["1.1.1.1", "8.8.8.8", "172.64.0.1"]) expect(isPublicIPv4(ip)).toBe(true);
});

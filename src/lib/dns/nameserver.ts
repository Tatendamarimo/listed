import { createSocket } from "node:dgram";
import { BlockList, connect, isIPv4 } from "node:net";
import { randomInt } from "node:crypto";
import packet from "dns-packet";
import type { Answer, Lookup } from "../types";
import type { QueryType } from "./doh";

const TIMEOUT_MS = 2000;

// A domain owner controls their NS addresses, so they could aim this server at
// its own network. Only public IPv4 addresses are ever contacted.
const blocked = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15],
  ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) blocked.addSubnet(net, bits);

export const isPublicIPv4 = (ip: string): boolean => isIPv4(ip) && !blocked.check(ip);

type Decoded = ReturnType<typeof packet.decode> & { rcode?: string; flag_aa?: boolean; flag_tc?: boolean };

function matches(reply: Decoded, id: number, name: string): boolean {
  return reply.id === id && reply.type === "response" && reply.questions?.[0]?.name.toLowerCase() === name.toLowerCase();
}

function udp(ip: string, port: number, msg: Buffer, id: number, name: string): Promise<Decoded> {
  return new Promise((resolve, reject) => {
    const socket = createSocket("udp4");
    let settled = false;
    const done = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.close();
      fn();
    };
    const timer = setTimeout(() => done(() => reject(new Error("timed out"))), TIMEOUT_MS);
    socket.on("error", (err) => done(() => reject(err)));
    socket.on("message", (data: Buffer) => {
      try {
        const reply = packet.decode(data) as Decoded;
        if (matches(reply, id, name)) done(() => resolve(reply));
      } catch { /* not a valid reply: keep waiting */ }
    });
    // connect() makes the kernel drop packets from any other address.
    socket.connect(port, ip, () => socket.send(msg));
  });
}

function tcp(ip: string, port: number, msg: Buffer, id: number, name: string): Promise<Decoded> {
  return new Promise((resolve, reject) => {
    const framed = Buffer.concat([Buffer.from([msg.length >> 8, msg.length & 255]), msg]);
    const socket = connect({ host: ip, port }, () => socket.write(framed));
    const timer = setTimeout(() => socket.destroy(new Error("timed out")), TIMEOUT_MS);
    let buf = Buffer.alloc(0);
    socket.on("data", (d) => {
      buf = Buffer.concat([buf, d as Buffer]);
      if (buf.length < 2 || buf.length < 2 + buf.readUInt16BE(0)) return;
      try {
        const reply = packet.decode(buf.subarray(2, 2 + buf.readUInt16BE(0))) as Decoded;
        if (!matches(reply, id, name)) throw new Error("unexpected reply");
        resolve(reply);
        socket.destroy();
      } catch (err) { socket.destroy(err as Error); }
    });
    socket.on("error", reject);
    socket.on("close", () => { clearTimeout(timer); reject(new Error("connection closed")); });
  });
}

function toAnswers(reply: Decoded, type: QueryType): Answer[] {
  return (reply.answers ?? []).flatMap((a): Answer[] => {
    if (a.type !== type) return [];
    const ttl = "ttl" in a ? a.ttl ?? 0 : 0;
    if (a.type === "TXT") {
      const parts = Array.isArray(a.data) ? a.data : [a.data];
      return [{ value: parts.map((p) => p.toString()).join(""), ttl }];
    }
    if (a.type === "MX") return [{ value: a.data.exchange, priority: a.data.preference ?? 0, ttl }];
    return typeof a.data === "string" ? [{ value: a.data, ttl }] : [];
  });
}

/** Asks the domain's own nameservers, bypassing every cache. */
export async function askNameserver(ips: string[], name: string, type: QueryType, port = 53): Promise<Lookup> {
  let error = "no reachable nameserver";
  for (const ip of ips.slice(0, 2)) {
    const id = randomInt(0, 65536);
    const msg = packet.encode({
      type: "query", id, flags: 0, questions: [{ type, name }],
      additionals: [{ type: "OPT", name: ".", udpPayloadSize: 1232, flags: 0, options: [] } as never],
    });
    try {
      let reply = await udp(ip, port, msg, id, name);
      if (reply.flag_tc) reply = await tcp(ip, port, msg, id, name);
      if (reply.rcode !== "NOERROR" && reply.rcode !== "NXDOMAIN") throw new Error(reply.rcode ?? "bad reply");
      // Without the AA flag this is a referral, not an answer about this name.
      if (!reply.flag_aa) throw new Error("not authoritative");
      return { ok: true, answers: toAnswers(reply, type) };
    } catch (err) { error = err instanceof Error ? err.message : "failed"; }
  }
  return { ok: false, error };
}

// The only way in and out of the connector container, which sits on a Docker network
// with no route to anywhere else.
//
// - Inbound: a plain TCP relay from the published port to the connector, for nginx.
// - Outbound: an HTTPS proxy (CONNECT only) that lets the connector reach the hosts in
//   GATEWAY_ALLOW_HOSTS on port 443 and nothing else. It resolves names itself and
//   refuses any that resolve to a private, loopback, link-local or shared address, so
//   the allowlist can't be used to reach this host, the LAN or the tailnet. It also reads the
//   name the connector asks for in its TLS hello (SNI) and closes the tunnel unless it is the
//   CONNECT host, so another site on the same IP can't be reached by naming it there. It can't see
//   inside TLS, so a site on the same IP that serves any Host header (domain fronting) is the
//   remaining gap.
import { lookup as dnsLookup } from "node:dns/promises";
import { createServer as createHttpServer, type Server as HttpServer } from "node:http";
import { BlockList, connect, createServer as createTcpServer, isIP, type Server as TcpServer, type Socket } from "node:net";
import { pathToFileURL } from "node:url";

const IDLE_TIMEOUT_MS = 5 * 60_000;
const CONNECT_TIMEOUT_MS = 10_000;
/** Longest TLS record (2^14 bytes plus header); a client hello that needs more is refused. */
const MAX_HELLO_BYTES = 5 + 16_384 + 256;

export interface GatewayOptions {
  /** Exact host names the connector may reach, lower case. */
  allowHosts: string[];
  /** Port the connector may reach on them. */
  allowPort?: number;
  /** host:port of the connector, for the inbound relay. */
  upstream: { host: string; port: number };
  lookup?: (host: string) => Promise<{ address: string; family: number }[]>;
  isPublicAddress?: (address: string) => boolean;
  log?: (entry: Record<string, unknown>) => void;
}

// Separate lists: BlockList matches IPv4 addresses against IPv4-mapped IPv6 rules too.
const nonPublicV4 = new BlockList();
const nonPublicV6 = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10], // shared address space, used by Tailscale
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) {
  nonPublicV4.addSubnet(net, prefix, "ipv4");
}
for (const [net, prefix] of [
  ["::", 128],
  ["::1", 128],
  ["::ffff:0:0", 96], // IPv4-mapped; the dotted form is unwrapped and checked as IPv4 below
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
] as const) {
  nonPublicV6.addSubnet(net, prefix, "ipv6");
}

export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) {
    return !nonPublicV4.check(address, "ipv4");
  }
  if (family === 6) {
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
    if (mapped) {
      return isPublicAddress(mapped[1]);
    }
    return !nonPublicV6.check(address, "ipv6");
  }
  return false;
}

export function createGateway(options: GatewayOptions): { proxy: HttpServer; relay: TcpServer } {
  const allowHosts = new Set(options.allowHosts.map((host) => host.toLowerCase()));
  const allowPort = options.allowPort ?? 443;
  const lookup = options.lookup ?? ((host: string) => dnsLookup(host, { all: true }));
  const isPublic = options.isPublicAddress ?? isPublicAddress;
  const log = options.log ?? (() => {});

  const proxy = createHttpServer((req, res) => {
    // Plain HTTP proxying is never needed: flomo is HTTPS only.
    log({ event: "denied", reason: "not CONNECT", method: req.method });
    res.writeHead(403).end();
  });

  proxy.on("connect", (req, client: Socket, head: Buffer) => {
    // The HTTP server stops handling this socket's errors once it emits "connect". Handle them
    // here at once: a client that resets during the lookup below would otherwise crash the process.
    client.on("error", () => client.destroy());
    const target = parseTarget(req.url ?? "");
    const deny = (reason: string) => {
      log({ event: "denied", target: req.url, reason });
      if (!client.destroyed) client.end("HTTP/1.1 403 Forbidden\r\n\r\n");
    };
    if (!target) return deny("bad target");
    if (target.port !== allowPort) return deny("port not allowed");
    if (isIP(target.host) || !allowHosts.has(target.host)) return deny("host not allowed");

    lookup(target.host).then(
      (addresses) => {
        if (client.destroyed) return;
        if (addresses.length === 0 || !addresses.every((entry) => isPublic(entry.address))) {
          return deny("resolves to a non-public address");
        }
        // Connect to the checked addresses themselves, in order, never to the name again.
        connectAny(
          addresses.map((entry) => entry.address),
          target.port,
        ).then(
          (upstream) => {
            if (client.destroyed) {
              upstream.destroy();
              return;
            }
            upstream.on("error", () => client.destroy());
            upstream.on("close", () => client.destroy());
            client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
            readClientHello(client, head).then(
              ({ bytes, serverName }) => {
                if (serverName !== target.host) {
                  log({ event: "denied", target: req.url, reason: "TLS server name does not match", serverName });
                  client.destroy();
                  upstream.destroy();
                  return;
                }
                upstream.write(bytes);
                join(client, upstream);
                log({ event: "allowed", target: req.url });
              },
              (error: Error) => {
                log({ event: "denied", target: req.url, reason: error.message });
                client.destroy();
                upstream.destroy();
              },
            );
          },
          () => {
            log({ event: "failed", target: req.url, reason: "no address reachable" });
            if (!client.destroyed) client.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
          },
        );
      },
      () => deny("lookup failed"),
    );
  });

  const relay = createTcpServer((client) => {
    pipe(client, connect(options.upstream));
  });

  return { proxy, relay };
}

function parseTarget(value: string): { host: string; port: number } | undefined {
  const match = /^([a-z0-9.-]+):(\d{1,5})$/i.exec(value);
  if (!match) return undefined;
  return { host: match[1].toLowerCase(), port: Number(match[2]) };
}

/** Connects to the first of `addresses` that accepts, trying them in order. */
function connectAny(addresses: string[], port: number): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const attempt = (index: number): void => {
      if (index >= addresses.length) {
        reject(new Error("no address reachable"));
        return;
      }
      const socket = connect({ host: addresses[index], port });
      const fail = () => {
        socket.destroy();
        attempt(index + 1);
      };
      socket.setTimeout(CONNECT_TIMEOUT_MS, fail);
      socket.once("error", fail);
      socket.once("connect", () => {
        socket.setTimeout(0);
        socket.off("error", fail);
        socket.off("timeout", fail);
        resolve(socket);
      });
    };
    attempt(0);
  });
}

/**
 * Reads the client's first TLS record (with any bytes that came with the CONNECT) and returns it
 * unchanged, with the server name it asks for. Rejects anything that isn't a TLS client hello.
 */
function readClientHello(client: Socket, head: Buffer): Promise<{ bytes: Buffer; serverName: string | undefined }> {
  return new Promise((resolve, reject) => {
    let bytes = head;
    const finish = (error?: Error) => {
      client.off("data", onData);
      client.off("close", onClose);
      client.setTimeout(0);
      // Hold further bytes until the tunnel is joined (or closed).
      client.pause();
      if (error) {
        reject(error);
        return;
      }
      resolve({ bytes, serverName: helloServerName(bytes) });
    };
    const check = () => {
      const state = helloState(bytes);
      if (state === "complete") finish();
      else if (state === "invalid") finish(new Error("not a TLS client hello"));
    };
    const onData = (chunk: Buffer) => {
      bytes = Buffer.concat([bytes, chunk]);
      check();
    };
    const onClose = () => finish(new Error("closed before the TLS client hello"));
    client.on("data", onData);
    client.on("close", onClose);
    client.setTimeout(CONNECT_TIMEOUT_MS, () => finish(new Error("no TLS client hello in time")));
    check();
  });
}

/** Whether `bytes` starts with a whole TLS handshake record holding a whole client hello. */
function helloState(bytes: Buffer): "partial" | "complete" | "invalid" {
  if (bytes.length >= 1 && bytes[0] !== 0x16) return "invalid";
  if (bytes.length >= 6 && bytes[5] !== 0x01) return "invalid";
  if (bytes.length < 9) return bytes.length > MAX_HELLO_BYTES ? "invalid" : "partial";
  const recordLength = bytes.readUInt16BE(3);
  const helloLength = bytes.readUIntBE(6, 3);
  // The hello must fit in the first record; clients send it that way.
  if (helloLength + 4 > recordLength || 5 + recordLength > MAX_HELLO_BYTES) return "invalid";
  return bytes.length >= 5 + recordLength ? "complete" : "partial";
}

/** The host_name in a complete client hello's server_name extension, lower case, if any. */
export function helloServerName(bytes: Buffer): string | undefined {
  try {
    const end = 5 + bytes.readUInt16BE(3);
    let at = 5 + 4 + 2 + 32; // handshake header, client version, random
    at += 1 + bytes[at]; // session id
    at += 2 + bytes.readUInt16BE(at); // cipher suites
    at += 1 + bytes[at]; // compression methods
    if (at + 2 > end) return undefined;
    const extensionsEnd = Math.min(end, at + 2 + bytes.readUInt16BE(at));
    at += 2;
    while (at + 4 <= extensionsEnd) {
      const type = bytes.readUInt16BE(at);
      const length = bytes.readUInt16BE(at + 2);
      at += 4;
      if (type === 0x0000) {
        let entry = at + 2; // server_name_list length
        const listEnd = Math.min(at + length, extensionsEnd);
        while (entry + 3 <= listEnd) {
          const nameType = bytes[entry];
          const nameLength = bytes.readUInt16BE(entry + 1);
          entry += 3;
          if (entry + nameLength > listEnd) return undefined;
          if (nameType === 0) return bytes.toString("ascii", entry, entry + nameLength).toLowerCase();
          entry += nameLength;
        }
        return undefined;
      }
      at += length;
    }
  } catch {
    // Out-of-range reads mean a malformed hello.
  }
  return undefined;
}

/** Pipes two connected sockets into each other until either side closes. */
function join(a: Socket, b: Socket): void {
  for (const [one, other] of [
    [a, b],
    [b, a],
  ] as const) {
    one.setTimeout(IDLE_TIMEOUT_MS, () => one.destroy());
    one.on("error", () => other.destroy());
    one.on("close", () => other.destroy());
    one.pipe(other);
  }
}

/** Relays a client to an upstream socket that is still connecting. */
function pipe(a: Socket, b: Socket): void {
  a.setTimeout(IDLE_TIMEOUT_MS, () => a.destroy());
  b.setTimeout(IDLE_TIMEOUT_MS, () => b.destroy());
  a.on("error", () => b.destroy());
  a.on("close", () => b.destroy());
  b.on("error", () => a.destroy());
  b.on("close", () => a.destroy());
  b.on("connect", () => {
    a.pipe(b);
    b.pipe(a);
  });
}

function main(): void {
  const env = process.env;
  const [upstreamHost, upstreamPort] = (env.GATEWAY_UPSTREAM ?? "connector:8787").split(":");
  const { proxy, relay } = createGateway({
    allowHosts: (env.GATEWAY_ALLOW_HOSTS ?? "flomoapp.com").split(",").map((host) => host.trim()).filter(Boolean),
    upstream: { host: upstreamHost, port: Number(upstreamPort) },
    log: (entry) => process.stderr.write(`${JSON.stringify({ level: "info", ...entry })}\n`),
  });
  proxy.listen(Number(env.GATEWAY_PROXY_PORT ?? 3128), "0.0.0.0");
  relay.listen(Number(env.GATEWAY_RELAY_PORT ?? 8787), "0.0.0.0");
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => process.exit(0));
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main();
}

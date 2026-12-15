// The only way in and out of the connector container, which sits on a Docker network
// with no route to anywhere else.
//
// - Inbound: a plain TCP relay from the published port to the connector, for nginx.
// - Outbound: an HTTPS proxy (CONNECT only) that lets the connector reach the hosts in
//   GATEWAY_ALLOW_HOSTS on port 443 and nothing else. It resolves names itself and
//   refuses any that resolve to a private, loopback, link-local or shared address, so
//   the allowlist can't be used to reach this host, the LAN or the tailnet.
import { lookup as dnsLookup } from "node:dns/promises";
import { createServer as createHttpServer, type Server as HttpServer } from "node:http";
import { BlockList, connect, createServer as createTcpServer, isIP, type Server as TcpServer, type Socket } from "node:net";
import { pathToFileURL } from "node:url";

const IDLE_TIMEOUT_MS = 5 * 60_000;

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
        const upstream = connect({ host: addresses[0].address, port: target.port });
        pipe(client, upstream, () => {
          if (head.length > 0) upstream.write(head);
          client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
          log({ event: "allowed", target: req.url });
        });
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

function pipe(a: Socket, b: Socket, onConnect?: () => void): void {
  let connected = false;
  a.setTimeout(IDLE_TIMEOUT_MS, () => a.destroy());
  b.setTimeout(IDLE_TIMEOUT_MS, () => b.destroy());
  a.on("error", () => b.destroy());
  a.on("close", () => b.destroy());
  b.on("connect", () => {
    connected = true;
    onConnect?.();
    a.pipe(b);
    b.pipe(a);
  });
  b.on("error", () => {
    if (!connected && onConnect) {
      a.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
    } else {
      a.destroy();
    }
  });
  b.on("close", () => {
    if (connected || !onConnect) a.destroy();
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

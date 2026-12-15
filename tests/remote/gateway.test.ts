import { once } from "node:events";
import type { Server as HttpServer } from "node:http";
import { connect, createServer, type AddressInfo, type Server, type Socket } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createGateway, isPublicAddress } from "../../src/remote/gateway.js";

let echo: Server;
let proxy: HttpServer;
let relay: Server;
let proxyPort: number;
let relayPort: number;
let echoPort: number;
const resolved: Record<string, string> = {};

beforeEach(async () => {
  echo = createServer((socket) => socket.pipe(socket));
  echo.listen(0, "127.0.0.1");
  await once(echo, "listening");
  echoPort = (echo.address() as AddressInfo).port;

  resolved["flomoapp.com"] = "127.0.0.1";
  resolved["private.flomoapp.com"] = "10.1.2.3";
  ({ proxy, relay } = createGateway({
    allowHosts: ["flomoapp.com", "private.flomoapp.com"],
    allowPort: echoPort,
    upstream: { host: "127.0.0.1", port: echoPort },
    lookup: async (host) => (resolved[host] ? [{ address: resolved[host], family: 4 }] : []),
    // The echo server stands in for flomo on loopback; everything else uses the real check.
    isPublicAddress: (address) => address === "127.0.0.1" || isPublicAddress(address),
  }));
  proxy.listen(0, "127.0.0.1");
  relay.listen(0, "127.0.0.1");
  await Promise.all([once(proxy, "listening"), once(relay, "listening")]);
  proxyPort = (proxy.address() as AddressInfo).port;
  relayPort = (relay.address() as AddressInfo).port;
});

afterEach(() => {
  proxy.close();
  relay.close();
  echo.close();
});

async function send(port: number, data: string): Promise<{ socket: Socket; reply: string }> {
  const socket = connect(port, "127.0.0.1");
  await once(socket, "connect");
  socket.write(data);
  const [chunk] = (await once(socket, "data")) as [Buffer];
  return { socket, reply: chunk.toString() };
}

async function connectVia(target: string): Promise<{ socket: Socket; reply: string }> {
  return send(proxyPort, `CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`);
}

describe("outbound proxy", () => {
  it("tunnels to an allowed host on the allowed port", async () => {
    const { socket, reply } = await connectVia(`flomoapp.com:${echoPort}`);
    expect(reply).toMatch(/^HTTP\/1\.1 200/);
    socket.write("ping");
    const [data] = (await once(socket, "data")) as [Buffer];
    expect(data.toString()).toBe("ping");
    socket.destroy();
  });

  it.each([
    ["a host not on the list", () => `example.com:${echoPort}`],
    ["an allowed host on another port", () => "flomoapp.com:80"],
    ["an IP address", () => `127.0.0.1:${echoPort}`],
    ["a private IP address", () => "10.0.0.1:443"],
    ["an allowed host that resolves to a private address", () => `private.flomoapp.com:${echoPort}`],
  ])("refuses %s", async (_name, target) => {
    const { socket, reply } = await connectVia(target());
    expect(reply).toMatch(/^HTTP\/1\.1 403/);
    socket.destroy();
  });

  it("keeps running when a client resets while its host is being looked up", async () => {
    const slow = createGateway({
      allowHosts: ["flomoapp.com"],
      allowPort: echoPort,
      upstream: { host: "127.0.0.1", port: echoPort },
      lookup: () => new Promise((resolve) => setTimeout(() => resolve([{ address: "127.0.0.1", family: 4 }]), 100)),
      isPublicAddress: (address) => address === "127.0.0.1",
    });
    slow.proxy.listen(0, "127.0.0.1");
    await once(slow.proxy, "listening");
    const port = (slow.proxy.address() as AddressInfo).port;
    try {
      const early = connect(port, "127.0.0.1");
      await once(early, "connect");
      early.write(`CONNECT flomoapp.com:${echoPort} HTTP/1.1\r\nHost: flomoapp.com\r\n\r\n`);
      await new Promise((resolve) => setTimeout(resolve, 20));
      early.resetAndDestroy();
      await new Promise((resolve) => setTimeout(resolve, 150));

      const { socket, reply } = await send(port, `CONNECT flomoapp.com:${echoPort} HTTP/1.1\r\nHost: flomoapp.com\r\n\r\n`);
      expect(reply).toMatch(/^HTTP\/1\.1 200/);
      socket.destroy();
    } finally {
      slow.proxy.close();
      slow.relay.close();
    }
  });

  it("falls back to the next checked address when one refuses, and answers 502 when none connects", async () => {
    // Nothing listens on 127.0.0.2 at the echo port, so that address refuses the connection.
    let addresses = [
      { address: "127.0.0.2", family: 4 },
      { address: "127.0.0.1", family: 4 },
    ];
    const multi = createGateway({
      allowHosts: ["flomoapp.com"],
      allowPort: echoPort,
      upstream: { host: "127.0.0.1", port: echoPort },
      lookup: async () => addresses,
      isPublicAddress: (address) => address.startsWith("127."),
    });
    multi.proxy.listen(0, "127.0.0.1");
    await once(multi.proxy, "listening");
    const port = (multi.proxy.address() as AddressInfo).port;
    try {
      const ok = await send(port, `CONNECT flomoapp.com:${echoPort} HTTP/1.1\r\nHost: flomoapp.com\r\n\r\n`);
      expect(ok.reply).toMatch(/^HTTP\/1\.1 200/);
      ok.socket.write("ping");
      const [chunk] = (await once(ok.socket, "data")) as [Buffer];
      expect(chunk.toString()).toBe("ping");
      ok.socket.destroy();

      addresses = [{ address: "127.0.0.2", family: 4 }];
      const failed = await send(port, `CONNECT flomoapp.com:${echoPort} HTTP/1.1\r\nHost: flomoapp.com\r\n\r\n`);
      expect(failed.reply).toMatch(/^HTTP\/1\.1 502/);
      failed.socket.destroy();
    } finally {
      multi.proxy.close();
      multi.relay.close();
    }
  });

  it("refuses plain HTTP proxy requests", async () => {
    const { socket, reply } = await send(proxyPort, "GET http://flomoapp.com/ HTTP/1.1\r\nHost: flomoapp.com\r\n\r\n");
    expect(reply).toMatch(/^HTTP\/1\.1 403/);
    socket.destroy();
  });
});

describe("inbound relay", () => {
  it("passes bytes through to the connector", async () => {
    const { socket, reply } = await send(relayPort, "hello");
    expect(reply).toBe("hello");
    socket.destroy();
  });
});

describe("isPublicAddress", () => {
  it.each(["10.0.0.1", "172.17.0.1", "192.168.1.1", "100.100.1.1", "127.0.0.1", "169.254.169.254", "::1", "fd00::1", "fe80::1", "::ffff:10.0.0.1"])(
    "treats %s as non-public",
    (address) => expect(isPublicAddress(address)).toBe(false),
  );

  it.each(["1.1.1.1", "8.8.8.8", "2606:4700::1111", "::ffff:1.1.1.1"])("treats %s as public", (address) =>
    expect(isPublicAddress(address)).toBe(true),
  );
});

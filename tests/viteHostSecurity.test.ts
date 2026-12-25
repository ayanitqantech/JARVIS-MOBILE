import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { request } from "node:http";
import test from "node:test";
import { createServer, loadConfigFromFile } from "vite";

function requestWithHost(url: URL, host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        hostname: url.hostname,
        port: Number(url.port),
        path: url.pathname,
        headers: { Host: host },
      },
      (res) => {
        res.resume();
        res.on("end", () => resolve(res.statusCode || 0));
      }
    );
    req.on("error", reject);
    req.end();
  });
}

test("Effective vite.config.ts defaults to loopback, allows explicit env opt-in, and filters allowedHosts", async () => {
  const prevDevHost = process.env.VITE_DEV_HOST;
  const prevAllowed = process.env.VITE_ALLOWED_HOSTS;
  try {
    delete process.env.VITE_DEV_HOST;
    process.env.VITE_ALLOWED_HOSTS = "lan.local, .evil.example, bad..host, *.wildcard.com, dev.internal";
    const defaultLoaded = await loadConfigFromFile(
      { command: "serve", mode: "development" },
      "vite.config.ts"
    );
    assert.ok(defaultLoaded);
    assert.equal(defaultLoaded.config.server?.host, "127.0.0.1");
    assert.deepEqual(defaultLoaded.config.server?.allowedHosts, ["lan.local", "dev.internal"]);

    // Verify actual configured server rejects arbitrary Host headers and accepts localhost.
    const server = await createServer({
      configFile: "vite.config.ts",
      appType: "custom",
      server: { port: 0 },
    });
    try {
      await server.listen();
      const address = server.httpServer?.address();
      assert.ok(address && typeof address === "object");
      assert.equal(address.address, "127.0.0.1");
      const url = new URL(`http://127.0.0.1:${address.port}/`);
      assert.equal(await requestWithHost(url, "attacker.invalid"), 403);
      assert.notEqual(await requestWithHost(url, `localhost:${address.port}`), 403);
    } finally {
      await server.close();
    }

    // Verify explicit LAN opt-in works via VITE_DEV_HOST.
    process.env.VITE_DEV_HOST = "0.0.0.0";
    const lanLoaded = await loadConfigFromFile(
      { command: "serve", mode: "development" },
      "vite.config.ts"
    );
    assert.ok(lanLoaded);
    assert.equal(lanLoaded.config.server?.host, "0.0.0.0");
  } finally {
    if (prevDevHost === undefined) delete process.env.VITE_DEV_HOST;
    else process.env.VITE_DEV_HOST = prevDevHost;
    if (prevAllowed === undefined) delete process.env.VITE_ALLOWED_HOSTS;
    else process.env.VITE_ALLOWED_HOSTS = prevAllowed;
  }
});

test("Express dev host defaults to 127.0.0.1 in development with HOST override", () => {
  const serverSource = readFileSync("server.ts", "utf8");
  assert.match(serverSource, /process\.env\.HOST\?\.trim\(\)/);
  assert.match(
    serverSource,
    /process\.env\.NODE_ENV === "production" \? "0\.0\.0\.0" : "127\.0\.0\.1"/
  );
  assert.match(serverSource, /app\.listen\(port,\s*host,/);
});

import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
});

async function proxy() {
  vi.stubEnv("PROVIDER_API_KEY", "primary-test-key");
  vi.stubEnv("PROVIDER_API_KEY_BACKUP", "backup-test-key");
  vi.stubEnv("PROVIDER_URL", "https://upstream.test/api/v0");
  const upstream = vi.fn(async () => new Response("{}", { status: 200, headers: { "content-type": "application/json" } }));
  vi.stubGlobal("fetch", upstream);
  const { default: handler } = await import("../api/provider");
  return { handler, upstream };
}

describe("provider proxy", () => {
  it("forwards allowlisted reads with the key added server-side", async () => {
    const { handler, upstream } = await proxy();
    const res = await handler(new Request("https://app.test/api/provider?path=addresses/addr_test1abc/utxos&page=2"));
    expect(res.status).toBe(200);
    expect(upstream).toHaveBeenCalledOnce();
    const [target, init] = upstream.mock.calls[0] as unknown as [string, RequestInit];
    expect(target).toBe("https://upstream.test/api/v0/addresses/addr_test1abc/utxos?page=2");
    expect((init.headers as Record<string, string>)["dmtr-api-key"]).toBe("primary-test-key");
  });

  it.each([
    ["path outside the allowlist", "pools"],
    ["plain dot segments", "addresses/../pools"],
    // `%252e` reaches the handler as `%2e` after one decode; fetch() would turn `%2e%2e` back into `..`.
    ["encoded dot segments", "addresses/%252e%252e/pools"],
    ["mixed encoded dots", "addresses/.%252e/pools"],
  ])("refuses %s without calling upstream", async (_name, path) => {
    const { handler, upstream } = await proxy();
    const res = await handler(new Request(`https://app.test/api/provider?path=${path}`));
    expect(res.status).toBe(403);
    expect(await res.text()).not.toContain("test-key");
    expect(upstream).not.toHaveBeenCalled();
  });

  it("refuses an oversized body before reading it", async () => {
    const { handler, upstream } = await proxy();
    const res = await handler(new Request("https://app.test/api/provider?path=tx/submit", {
      method: "POST",
      headers: { "content-length": String(64 * 1024), "content-type": "application/cbor" },
      body: new Uint8Array(16),
    }));
    expect(res.status).toBe(413);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("tries the backup key when the primary fails at the network level", async () => {
    const { handler, upstream } = await proxy();
    upstream.mockRejectedValueOnce(new TypeError("fetch failed"));
    const res = await handler(new Request("https://app.test/api/provider?path=blocks/latest"));
    expect(res.status).toBe(200);
    expect(upstream).toHaveBeenCalledTimes(2);
    const [, init] = upstream.mock.calls[1] as unknown as [string, RequestInit];
    expect((init.headers as Record<string, string>)["dmtr-api-key"]).toBe("backup-test-key");
  });

  it("answers 502 when no key reaches the provider", async () => {
    const { handler, upstream } = await proxy();
    upstream.mockRejectedValue(new TypeError("fetch failed"));
    const res = await handler(new Request("https://app.test/api/provider?path=blocks/latest"));
    expect(res.status).toBe(502);
  });
});

async function selo() {
  vi.stubGlobal("window", { location: { origin: "https://app.test" } });
  return import("../src/lib/selo");
}

describe("offer deadline", () => {
  it("lands on a whole second, inside the 24-hour cap even when the chain lags the clock", async () => {
    const { offerDeadline, TX_WINDOW_MS } = await selo();
    const now = 1_765_570_123_456;
    const day = 86_400_000;
    const until = offerDeadline(day, BigInt(now + 30 * day), now);
    expect(until % 1000n).toBe(0n);
    // The SDK measures the cap from the latest block; this holds while the block is under 10 minutes old.
    expect(until).toBeLessThanOrEqual(BigInt(now - TX_WINDOW_MS + day));
    expect(until).toBeGreaterThan(BigInt(now - TX_WINDOW_MS + day - 1000));
  });

  it("stays before the series expiry", async () => {
    const { offerDeadline } = await selo();
    const now = 1_765_570_123_456;
    const expiry = BigInt(now + 3_600_000 + 789);
    const until = offerDeadline(86_400_000, expiry, now);
    expect(until % 1000n).toBe(0n);
    expect(until).toBeLessThan(expiry - 120_000n + 1n);
  });
});

describe("market filters", () => {
  it("lists only vaults built from known assets and compares premiums exactly", async () => {
    const { ADA, TUSDM, TPROJ } = await selo();
    const { knownAssetsOnly, samePremium } = await import("../src/lib/data");
    const fake = { policyId: "ab".repeat(28), assetNameHex: TUSDM.assetNameHex };
    const row = (collateral: typeof ADA, strike: typeof ADA, premiumAsset: typeof ADA, premiumNum = 20_000n, premiumDen = 1n) =>
      ({ utxo: {}, quote: { series: { collateral, strike }, premiumAsset, premiumNum, premiumDen } }) as never;
    const real = row(ADA, TUSDM, ADA);
    const grant = row(TPROJ, TUSDM, TUSDM);
    expect(knownAssetsOnly([real, grant, row(ADA, fake, ADA), row(fake, TUSDM, ADA), row(ADA, TUSDM, fake)])).toEqual([real, grant]);

    const q = (r: unknown) => (r as { quote: never }).quote;
    expect(samePremium(q(row(ADA, TUSDM, ADA, 1n, 50n)), q(row(ADA, TUSDM, ADA, 2n, 100n)))).toBe(true);
    expect(samePremium(q(real), q(row(ADA, TUSDM, ADA, 200_000n)))).toBe(false);
    expect(samePremium(q(real), q(row(ADA, TUSDM, TUSDM)))).toBe(false);
  });
});

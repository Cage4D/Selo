import { afterEach, expect, it, vi } from "vitest";
import { discoverAllVaults, discoverVaultsAtAddresses } from "Selo-off-chain";
import { POLL_MS, provider } from "../src/lib/selo";
import { balanceQuery, marketKey, marketQuery, preloadMarket, previewQuery, queryClient } from "../src/lib/data";

vi.mock("../src/lib/selo", () => ({
  NETWORK: "preprod",
  POLL_MS: 20_000,
  VAULT_POLICY: "policy",
  STANDING_ADDRESSES: ["standing"],
  manifest: { settings: { policyId: "settings" } },
  provider: { fetchAddressUTxOs: vi.fn() },
  TUSDM: { policyId: "faucet", assetNameHex: "7455534d" },
  TPROJ: { policyId: "faucet", assetNameHex: "7450524f4a" },
  unitOf: (a: { policyId: string; assetNameHex: string }) => (a.policyId === "" ? "lovelace" : a.policyId + a.assetNameHex),
}));
vi.mock("Selo-off-chain", () => ({
  discoverAllVaults: vi.fn(),
  discoverVaultsAtAddresses: vi.fn(),
  summarizeSeries: vi.fn(() => []),
}));

afterEach(() => {
  queryClient.clear();
  vi.clearAllMocks();
  vi.useRealTimers();
});

it("shares in-flight requests across preloading and navigation, keeping the preview separate", async () => {
  const scan = Promise.withResolvers<[]>();
  vi.mocked(discoverAllVaults).mockReturnValueOnce(scan.promise);
  vi.mocked(discoverVaultsAtAddresses).mockResolvedValueOnce([]);
  preloadMarket();
  preloadMarket();
  const page = queryClient.fetchQuery(marketQuery);
  await queryClient.fetchQuery(previewQuery);
  expect(queryClient.getQueryState(previewQuery.queryKey)?.status).toBe("success");
  expect(queryClient.getQueryData(marketQuery.queryKey)).toBeUndefined();
  scan.resolve([]);
  const loaded = await page;
  preloadMarket();
  expect(await queryClient.fetchQuery(marketQuery)).toBe(loaded);
  expect(discoverAllVaults).toHaveBeenCalledTimes(1);
  expect(discoverVaultsAtAddresses).toHaveBeenCalledTimes(1);
});

it("reuses fresh market data, then refetches on expiry or invalidation", async () => {
  vi.useFakeTimers();
  vi.mocked(discoverAllVaults).mockResolvedValue([]);
  const read = () => queryClient.fetchQuery(marketQuery);
  await read();
  vi.advanceTimersByTime(POLL_MS - 1);
  await read();
  expect(discoverAllVaults).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(1);
  await read();
  expect(discoverAllVaults).toHaveBeenCalledTimes(2);
  await queryClient.invalidateQueries({ queryKey: marketKey });
  await read();
  expect(discoverAllVaults).toHaveBeenCalledTimes(3);
});

it("isolates wallet addresses and sums quantities without rounding", async () => {
  const read = vi.mocked(provider.fetchAddressUTxOs);
  read.mockResolvedValueOnce(["9007199254740992", "1"].map((quantity, outputIndex) => ({
    input: { txHash: "test", outputIndex },
    output: { address: "a", amount: [{ unit: "lovelace", quantity }] },
  }))).mockResolvedValueOnce([]);
  const balance = await queryClient.fetchQuery(balanceQuery("a"));
  expect(balance.get("lovelace")).toBe(9007199254740993n);
  expect(await queryClient.fetchQuery(balanceQuery("b"))).toEqual(new Map());
  expect(balanceQuery().enabled).toBe(false);
  expect(read).toHaveBeenCalledTimes(2);
});

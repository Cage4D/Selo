import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { expect, it, vi } from "vitest";
import { Dashboard } from "../src/pages/Markets";
import { Series } from "../src/pages/Series";

const market = vi.hoisted(() => vi.fn());
vi.mock("../src/lib/data", () => ({ useMarket: market }));
vi.mock("../src/lib/ui", () => ({}));
vi.mock("../src/lib/wallet", () => ({ useWallet: () => ({ balance: new Map() }) }));
vi.mock("../src/lib/selo", () => ({ manifest: { evidence: {} } }));
vi.mock("../src/components/TxFlow", () => ({ TxFlow: () => null }));
vi.mock("Selo-off-chain", () => ({}));

function dashboard() {
  return renderToStaticMarkup(<MemoryRouter><Dashboard /></MemoryRouter>);
}

it("reserves space for initial stats and rows while leaving shortcuts available", () => {
  market.mockReturnValue({ loading: true, fetching: true });
  const html = dashboard();
  expect(html).toContain('class="statistics" aria-busy="true"');
  expect(html).toContain('class="series-table" aria-busy="true"');
  expect(html).toContain('role="status">Loading option series');
  expect(html).toContain('href="/write"');
  expect(html).not.toContain("No series");
});

it("keeps a resolved empty result on screen during a background fetch", () => {
  market.mockReturnValue({ loading: false, fetching: true, series: [] });
  const html = dashboard();
  expect(html).not.toContain('class="skeleton"');
  expect(html).toContain("No series returned");
});

it("shows a failed read instead of a permanent placeholder", () => {
  market.mockReturnValue({ loading: false, error: "Offline" });
  const html = dashboard();
  expect(html).toContain('role="alert"');
  expect(html).toContain("Offline");
  expect(html).not.toContain('class="skeleton"');
});

it("waits for a full scan before reporting a missing series", () => {
  market.mockReturnValue({ loading: false, fetching: true, partial: true, series: [], vaults: [] });
  const html = renderToStaticMarkup(<MemoryRouter><Series /></MemoryRouter>);
  expect(html).toContain("Loading series details and offers");
  expect(html).not.toContain("no longer listed");
  expect(html).not.toContain("Connect to buy");
});

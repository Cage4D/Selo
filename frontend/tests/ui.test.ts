import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

it("remembers sidebar size in this tab and keeps filters in memory only", async () => {
  const settings = new Map<string, string>();
  vi.stubGlobal("sessionStorage", {
    getItem: (key: string) => settings.get(key) ?? null,
    setItem: (key: string, value: string) => settings.set(key, value),
  });

  const { useUi } = await import("../src/lib/ui");
  useUi.getState().setKind("Call");
  useUi.getState().setSearch("0.25");
  useUi.getState().toggleSidebar();
  expect(useUi.getState()).toMatchObject({ compact: true, kind: "Call", search: "0.25" });
  expect(settings.size).toBe(1);

  vi.resetModules();
  const reloaded = await import("../src/lib/ui");
  expect(reloaded.useUi.getState()).toMatchObject({ compact: true, kind: "All", search: "" });
});

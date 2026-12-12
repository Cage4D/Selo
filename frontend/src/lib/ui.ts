import { create } from "zustand";

export const optionTypes = ["All", "Call", "Put"] as const;
type OptionType = (typeof optionTypes)[number];

interface UiState {
  compact: boolean;
  toggleSidebar(): void;
  kind: OptionType;
  setKind(kind: OptionType): void;
  search: string;
  setSearch(search: string): void;
}

// Keep the existing tab preference. Filters stay in memory across route changes.
export const useUi = create<UiState>((set) => ({
  compact: sessionStorage.getItem("selo.compact") === "true",
  toggleSidebar: () => set(({ compact }) => {
    sessionStorage.setItem("selo.compact", String(!compact));
    return { compact: !compact };
  }),
  kind: "All",
  setKind: (kind) => set({ kind }),
  search: "",
  setSearch: (search) => set({ search }),
}));

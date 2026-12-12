import { createContext, useContext } from "react";

// Every prompt opens the same wallet chooser. Connecting still requires
// an explicit choice, and never continues into a transaction automatically.
export const OpenWalletDialog = createContext<() => void>(() => {});

export function WalletPrompt({ action }: { action?: string }) {
  const open = useContext(OpenWalletDialog);
  return <button className={action ? "secondary" : ""} onClick={open}>
    {action ? `Connect to ${action.charAt(0).toLowerCase() + action.slice(1)}` : "Connect wallet"}
  </button>;
}

import { createContext, useContext } from "react";
import Wallet01Icon from "@hugeicons/core-free-icons/Wallet01Icon";
import { Icon } from "./Icon";

// Every prompt opens the same wallet chooser. Connecting still requires
// an explicit choice, and never continues into a transaction automatically.
export const OpenWalletDialog = createContext<() => void>(() => {});

export function WalletPrompt({ action }: { action?: string }) {
  const open = useContext(OpenWalletDialog);
  return <button className={action ? "wallet-prompt secondary" : "wallet-prompt"} aria-haspopup="dialog" onClick={open}>
    <Icon icon={Wallet01Icon} size={18} />
    {action ? `Connect to ${action.charAt(0).toLowerCase() + action.slice(1)}` : "Connect wallet"}
  </button>;
}

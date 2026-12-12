import { Icon } from "./Icon";
import ArrowUpRight01Icon from "@hugeicons/core-free-icons/ArrowUpRight01Icon";
import { Link } from "react-router-dom";

export function Brand() {
  return (
    <Link className="brand" to="/" aria-label="Selo home">
      <img src="/selo.svg" width="40" height="34" alt="" />
      Selo
    </Link>
  );
}

export function Arrow() {
  return <Icon icon={ArrowUpRight01Icon} className="arrow" />;
}

export const appLinks = [
  ["/dashboard", "Dashboard"], ["/markets", "Markets"], ["/portfolio", "Portfolio"],
  ["/write", "Write options"], ["/protect", "Protect ADA"],
  ["/faucet", "Faucet"], ["/protocol", "Protocol"], ["/guide", "Setup guide"],
] as const;

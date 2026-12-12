import { useEffect, useRef, type ReactNode } from "react";
import { NavLink, useLocation } from "react-router-dom";
import { useUi } from "../lib/ui";
import { Icon } from "./Icon";
import ArrowUpRight01Icon from "@hugeicons/core-free-icons/ArrowUpRight01Icon";
import BookOpen01Icon from "@hugeicons/core-free-icons/BookOpen01Icon";
import ChartCandleIcon from "@hugeicons/core-free-icons/ChartCandleIcon";
import DropletIcon from "@hugeicons/core-free-icons/DropletIcon";
import Layers01Icon from "@hugeicons/core-free-icons/Layers01Icon";
import DashboardSquare01Icon from "@hugeicons/core-free-icons/DashboardSquare01Icon";
import Menu01Icon from "@hugeicons/core-free-icons/Menu01Icon";
import SidebarLeft01Icon from "@hugeicons/core-free-icons/SidebarLeft01Icon";
import PencilEdit01Icon from "@hugeicons/core-free-icons/PencilEdit01Icon";
import PieChart02Icon from "@hugeicons/core-free-icons/PieChart02Icon";
import SecurityCheckIcon from "@hugeicons/core-free-icons/SecurityCheckIcon";
import Cancel01Icon from "@hugeicons/core-free-icons/Cancel01Icon";
import Github01Icon from "@hugeicons/core-free-icons/Github01Icon";
import { appLinks, Brand } from "./Brand";

const icons = {
  "/dashboard": DashboardSquare01Icon, "/markets": ChartCandleIcon, "/portfolio": PieChart02Icon,
  "/write": PencilEdit01Icon, "/protect": SecurityCheckIcon, "/faucet": DropletIcon, "/protocol": Layers01Icon, "/guide": BookOpen01Icon,
};

function Sidebar({ close, children }: { close?: () => void; children?: ReactNode }) {
  const { pathname } = useLocation();
  return (
    <div className="sidebar">
      <div className="sidebar-head">
        <Brand />
        {close && <button className="icon-button" onClick={close} aria-label="Close menu"><Icon icon={Cancel01Icon} /></button>}
      </div>
      <nav aria-label="Dashboard navigation">
        {appLinks.map(([to, label]) => {
          const group = to === "/write" ? "Trade" : to === "/faucet" ? "Resources" : "";
          return (
            <div key={to}>
              {group && <div className="nav-group">{group}</div>}
              <NavLink to={to} aria-label={label} onClick={close}
                className={({ isActive }) => isActive || (to === "/markets" && pathname.startsWith("/series/")) ? "active" : ""}>
                <Icon icon={icons[to]} /><span>{label}</span>
              </NavLink>
            </div>
          );
        })}
      </nav>
      <a className="repository" href="https://github.com/Cage4D/Selo" target="_blank" rel="noreferrer"
        aria-label="View source on GitHub">
        <Icon icon={Github01Icon} />
        <span>GitHub</span><Icon icon={ArrowUpRight01Icon} />
      </a>
      {children}
    </div>
  );
}

export function Navigation({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const drawer = useRef<HTMLDialogElement>(null);
  const compact = useUi((state) => state.compact);
  const toggleSidebar = useUi((state) => state.toggleSidebar);
  const toggleLabel = compact ? "Expand sidebar" : "Collapse sidebar";
  const label = pathname.startsWith("/series/") ? "Series details" : appLinks.find(([to]) => to === pathname)?.[1] ?? "Selo";

  useEffect(() => {
    const desktop = matchMedia("(min-width: 961px)");
    const close = () => { if (desktop.matches) drawer.current?.close(); };
    desktop.addEventListener("change", close);
    return () => desktop.removeEventListener("change", close);
  }, []);

  return (
    <>
      <aside className={compact ? "compact" : ""}>
        <Sidebar>
          <div className="sidebar-bottom">
            <button className="sidebar-toggle" aria-label={toggleLabel} aria-expanded={!compact} onClick={toggleSidebar}>
              <Icon icon={SidebarLeft01Icon} /><span>{toggleLabel}</span>
            </button>
          </div>
        </Sidebar>
      </aside>
      <dialog className="drawer" ref={drawer} aria-label="Menu"
        onClick={(event) => { if (event.target === drawer.current || (event.target as Element).closest("a")) drawer.current?.close(); }}>
        <Sidebar close={() => drawer.current?.close()} />
      </dialog>
      <header className="app-bar">
        <button className="icon-button drawer-toggle" aria-label="Open menu" aria-haspopup="dialog"
          onClick={() => drawer.current?.showModal()}><Icon icon={Menu01Icon} /></button>
        <h1>{label}</h1>
        <span className="network">Preprod</span>
        {children}
      </header>
    </>
  );
}

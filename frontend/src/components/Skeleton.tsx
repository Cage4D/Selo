import "./skeleton.css";

/** Decorative placeholder. Announce the loading state once per group. */
export function Skeleton({ width = "100%", height = ".85em", round = false }: {
  width?: string; height?: string; round?: boolean;
}) {
  return <span aria-hidden="true" className="skeleton" style={{ width, height, borderRadius: round ? "999px" : undefined }} />;
}

export function LoadingStatus({ children }: { children: string }) {
  return <span className="loading-status" role="status">{children}</span>;
}

import { useLayoutEffect } from "react";

// Mount inside Suspense so the first route is ready before the curtain lifts.
export function Opening() {
  useLayoutEffect(() => {
    const opening = document.getElementById("opening");
    if (!opening) return;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches || location.hash) {
      opening.remove();
      return;
    }

    const events = new AbortController();
    const dismiss = () => {
      events.abort();
      window.clearTimeout(timer);
      opening.classList.add("leaving");
      window.setTimeout(() => opening.remove(), 550);
    };
    const firstPaint = performance.getEntriesByName("first-paint")[0]?.startTime ?? 0;
    const elapsed = performance.now() - firstPaint;
    const timer = window.setTimeout(dismiss, Math.max(0, 2050 - elapsed));
    for (const event of ["pointerdown", "keydown", "wheel", "touchmove"]) {
      window.addEventListener(event, dismiss, { once: true, passive: true, signal: events.signal });
    }
    return () => {
      events.abort();
      window.clearTimeout(timer);
    };
  }, []);
  return null;
}

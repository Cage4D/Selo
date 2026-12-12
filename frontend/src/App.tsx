import { lazy, Suspense, useLayoutEffect } from "react";
import { BrowserRouter, Route, Routes, useLocation } from "react-router-dom";
import { Opening } from "./components/Opening";
import { Landing } from "./pages/Landing";

// Leave the wallet and transaction SDK out of the public page's initial download.
const Workspace = lazy(() => import("./Workspace"));

function Pages() {
  const { pathname } = useLocation();
  useLayoutEffect(() => {
    const anchor = document.getElementById(window.location.hash.slice(1));
    if (anchor) anchor.scrollIntoView({ behavior: "instant" });
    else window.scrollTo({ top: 0, behavior: "instant" });
  }, [pathname]);

  return (
    <Suspense fallback={<p className="app-loading" role="status">Opening Selo…</p>}>
      <Opening />
      <Routes>
        <Route path="/" element={<Landing />} />
        <Route path="*" element={<Workspace />} />
      </Routes>
    </Suspense>
  );
}

export function App() {
  return <BrowserRouter><Pages /></BrowserRouter>;
}

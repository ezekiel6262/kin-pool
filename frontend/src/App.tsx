import { useEffect } from "react";

import { Footer, Header, MobileNav, PausedBanner, ProviderPanel, TxPanel, WalletPicker } from "./components/chrome";
import { Empty } from "./components/ui";
import { ClaimPage } from "./pages/Claim";
import { Create } from "./pages/Create";
import { Dashboard } from "./pages/Dashboard";
import { Explore } from "./pages/Explore";
import { Landing } from "./pages/Landing";
import { PoolPage } from "./pages/Pool";
import { Link, matchRoute, usePath } from "./router";
import { AppStateProvider } from "./state";

const TITLES: Record<string, string> = {
  home: "Kin Pool: insure each other",
  explore: "Explore pools · Kin Pool",
  create: "Start a pool · Kin Pool",
  me: "My dashboard · Kin Pool",
  pool: "Pool · Kin Pool",
  claim: "Claim · Kin Pool",
  notFound: "Not found · Kin Pool",
};

function Routes() {
  const path = usePath();
  const route = matchRoute(path);
  useEffect(() => {
    document.title = TITLES[route.page] ?? "Kin Pool";
  }, [route.page]);
  const active = route.page === "pool" || route.page === "claim" ? "explore" : route.page;
  let page;
  switch (route.page) {
    case "home": page = <Landing />; break;
    case "explore": page = <Explore />; break;
    case "pool": page = <PoolPage key={route.slug} slug={route.slug} />; break;
    case "claim": page = <ClaimPage key={`${route.slug}/${route.claimId}`} slug={route.slug} claimId={route.claimId} />; break;
    case "create": page = <Create />; break;
    case "me": page = <Dashboard />; break;
    default:
      page = (
        <div className="wrap page">
          <Empty title="Page not found">
            <Link to="/" className="btn btn-ghost">Go home</Link>
          </Empty>
        </div>
      );
  }
  return (
    <>
      <Header active={active} />
      <PausedBanner />
      <main id="main">{page}</main>
      <Footer />
      <MobileNav active={active} />
      <TxPanel />
      <WalletPicker />
      <ProviderPanel />
    </>
  );
}

export function App() {
  return (
    <AppStateProvider>
      <Routes />
    </AppStateProvider>
  );
}

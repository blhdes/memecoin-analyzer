import { useEffect, useState } from "react";
import { Route, Switch } from "wouter";
import { api, LoginRequired } from "./api.ts";
import { Layout } from "./components/Layout.tsx";
import { Feed } from "./pages/Feed.tsx";
import { Login } from "./pages/Login.tsx";
import { Ticker } from "./pages/Ticker.tsx";

type Session = "checking" | "in" | "out";

export function App() {
  const [session, setSession] = useState<Session>("checking");

  useEffect(() => {
    api
      .session()
      .then(() => setSession("in"))
      .catch((err: unknown) => {
        if (!(err instanceof LoginRequired)) console.error("[panel] session check failed:", err);
        setSession("out");
      });
    // Any call that finds the session expired sends us back to the login page.
    const onExpired = (): void => setSession("out");
    window.addEventListener("panel:logout", onExpired);
    return () => window.removeEventListener("panel:logout", onExpired);
  }, []);

  if (session === "checking") return null;
  if (session === "out") return <Login onDone={() => setSession("in")} />;

  return (
    <Layout onLogout={() => setSession("out")}>
      <Switch>
        <Route path="/" component={Feed} />
        <Route path="/t/:address">{(params) => <Ticker address={params.address} />}</Route>
        <Route>
          <p className="text-mute">Esta página no existe.</p>
        </Route>
      </Switch>
    </Layout>
  );
}

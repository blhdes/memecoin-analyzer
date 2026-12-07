import { useLocation } from "wouter";
import { Tabs } from "../components/Tabs.tsx";
import { Detail } from "./buys/Detail.tsx";
import { Ensayo } from "./buys/Ensayo.tsx";
import { Manual } from "./buys/Manual.tsx";
import { Official } from "./buys/Official.tsx";
import { Parallel } from "./buys/Parallel.tsx";

// Compras, in five tabs with their own address: the entry rule's buys (the only official
// results), the executor's ensayo of those same buys with real quotes, my manual trades, the
// experimental ways to buy run in parallel, and the test week's detailed data per proposal.

type Tab = "oficial" | "ensayo" | "manuales" | "paralelo" | "detalle";
const TABS: { id: Tab; label: string; path: string }[] = [
  { id: "oficial", label: "Oficial", path: "/compras" },
  { id: "ensayo", label: "Ensayo", path: "/compras/ensayo" },
  { id: "manuales", label: "Manuales", path: "/compras/manuales" },
  { id: "paralelo", label: "En paralelo", path: "/compras/paralelo" },
  { id: "detalle", label: "Detalle", path: "/compras/detalle" },
];

export function Buys({ tab }: { tab: string | undefined }) {
  const [, navigate] = useLocation();
  const current: Tab = tab === "ensayo" || tab === "manuales" || tab === "paralelo" || tab === "detalle" ? tab : "oficial";
  return (
    <div className="flex flex-col gap-(--sec)">
      <header className="flex flex-col gap-1">
        <h1 className="m-0 text-2xl font-semibold">Compras</h1>
        <Tabs<Tab>
          label="Tipo de compras"
          value={current}
          onChange={(id) => navigate(TABS.find((t) => t.id === id)?.path ?? "/compras")}
          options={TABS}
        />
      </header>
      {current === "oficial" && <Official />}
      {current === "ensayo" && <Ensayo />}
      {current === "manuales" && <Manual />}
      {current === "paralelo" && <Parallel />}
      {current === "detalle" && <Detail />}
    </div>
  );
}

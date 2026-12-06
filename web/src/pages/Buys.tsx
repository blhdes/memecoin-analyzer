import { useLocation } from "wouter";
import { Tabs } from "../components/Tabs.tsx";
import { Manual } from "./buys/Manual.tsx";
import { Official } from "./buys/Official.tsx";
import { Parallel } from "./buys/Parallel.tsx";

// Compras, in three tabs with their own address: the entry rule's buys (the only official
// results), my manual trades, and the experimental ways to buy run in parallel.

type Tab = "oficial" | "manuales" | "paralelo";
const TABS: { id: Tab; label: string; path: string }[] = [
  { id: "oficial", label: "Oficial", path: "/compras" },
  { id: "manuales", label: "Manuales", path: "/compras/manuales" },
  { id: "paralelo", label: "En paralelo", path: "/compras/paralelo" },
];

export function Buys({ tab }: { tab: string | undefined }) {
  const [, navigate] = useLocation();
  const current: Tab = tab === "manuales" || tab === "paralelo" ? tab : "oficial";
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
      {current === "manuales" && <Manual />}
      {current === "paralelo" && <Parallel />}
    </div>
  );
}

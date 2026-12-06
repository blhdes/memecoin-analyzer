import { useEffect, useState, type ReactNode } from "react";
import { Link, useLocation } from "wouter";
import { api, type Status } from "../api.ts";
import { ago } from "../format.ts";
import { Search } from "./Search.tsx";

/** Bot health in one line: service running, PumpPortal connected, last migration seen. */
function StatusLine() {
  const [status, setStatus] = useState<Status | null>(null);
  useEffect(() => {
    const load = (): void => {
      api.status().then(setStatus, (err: unknown) => console.error("[panel] status failed:", err));
    };
    load();
    const timer = setInterval(load, 30_000);
    return () => clearInterval(timer);
  }, []);
  if (status === null) return null;

  const running = status.bot === "active";
  const connected = status.pumpportal !== "source_down";
  // Short, so the header fits on one line; the details are on the Estado page.
  const text = !running ? "Bot detenido" : status.paused ? "En pausa" : connected ? "En marcha" : "PumpPortal desconectado";
  const detail = `Última migración ${ago(status.lastMigrationAt)}`;
  const color = running && connected ? (status.paused ? "bg-mute" : "bg-up") : "bg-down";
  return (
    <Link href="/estado" title={detail} className="flex min-h-11 items-center gap-2 text-sm text-mute no-underline hover:text-ink">
      <span aria-hidden="true" className={`size-2 rounded-full ${color}`} />
      {text}
    </Link>
  );
}

const NAV = [
  { href: "/", label: "Feed" },
  { href: "/compras", label: "Compras" },
  { href: "/propuestas", label: "Propuestas" },
  { href: "/guardados", label: "Guardados" },
  { href: "/analisis", label: "Análisis" },
  { href: "/ajustes", label: "Ajustes" },
  { href: "/estado", label: "Estado" },
];

export function Layout({ children, onLogout }: { children: ReactNode; onLogout: () => void }) {
  const [location] = useLocation();
  // A section stays marked on its sub-pages too (Compras → /compras/manuales).
  const isActive = (href: string): boolean => location === href || (href !== "/" && location.startsWith(`${href}/`));
  const logout = (): void => {
    api.logout().then(onLogout, (err: unknown) => console.error("[panel] logout failed:", err));
  };
  return (
    <div className="min-h-screen px-5 py-(--sec) sm:px-10">
      <div className="mx-auto flex max-w-[1200px] flex-col gap-(--sec)">
        <header className="flex flex-wrap items-center gap-x-8 gap-y-3">
          <Link href="/" className="text-lg font-semibold no-underline">
            Memecoin Analyzer
          </Link>
          <nav aria-label="Secciones" className="flex flex-wrap gap-x-5 gap-y-1">
            {NAV.map((n) => (
              <Link key={n.href} href={n.href} className={isActive(n.href) ? "font-medium underline underline-offset-4" : "text-mute no-underline"}>
                {n.label}
              </Link>
            ))}
          </nav>
          <div className="flex flex-[1_1_240px] flex-wrap items-center justify-end gap-5">
            <Search />
            <StatusLine />
            <button type="button" onClick={logout} className="min-h-11 cursor-pointer text-sm text-mute">
              Salir
            </button>
          </div>
        </header>
        <main>{children}</main>
      </div>
    </div>
  );
}

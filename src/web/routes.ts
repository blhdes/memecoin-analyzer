import type { Hono } from "hono";
import { z } from "zod";
import { simFeePct, type Config } from "../config.ts";
import { createAnalysis, FunnelPeriod, WhatIfPeriod } from "./analysis.ts";
import type { Db } from "../db.ts";
import { BlocksFilters, createBlocks } from "./blocks.ts";
import { BuysFilters, createBuys } from "./buys.ts";
import type { openQueries } from "./queries.ts";
import { createSaved, GENERAL, type ListError } from "./saved.ts";
import type { Settings } from "./settings.ts";
import { createStatus } from "./status.ts";

// Delivery 2 of the panel: Compras, Propuestas, Guardados (named lists) and Estado.
// Kept out of server.ts so that file stays about the server itself.

export const Address = z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/, "not a Solana address");
const ListName = z.string().trim().min(1).max(40);
const Note = z.string().trim().max(500);

const LIST_ERRORS: Record<ListError, { status: 400 | 404 | 409; text: string }> = {
  exists: { status: 409, text: "Ya hay una lista con ese nombre." },
  missing: { status: 404, text: "Esa lista ya no existe." },
  general: { status: 400, text: "La lista general no se puede renombrar ni borrar." },
};

export function registerDelivery2(app: Hono, deps: { getConfig: () => Config; db: Db; q: ReturnType<typeof openQueries> }): void {
  const { getConfig, db, q } = deps;
  const config = getConfig(); // only for what can't change from the panel (the database path)
  const buys = createBuys(db.raw, () => simFeePct(getConfig()));
  const blocks = createBlocks(db.raw);
  const saved = createSaved(db.raw);
  const status = createStatus(db.raw, { dbPath: config.database.path, getConfig });
  const listsOf = (address: string): string[] => q.token(address)?.lists ?? [];

  app.get("/api/buys", (c) => c.json(buys.list(BuysFilters.parse(c.req.query()))));
  app.get("/api/blocks", (c) => c.json(blocks.list(BlocksFilters.parse(c.req.query()))));
  app.get("/api/status/full", async (c) => c.json(await status.get()));

  app.get("/api/saved", async (c) => c.json(await saved.all()));
  app.get("/api/lists", (c) => c.json({ lists: saved.lists() }));

  app.post("/api/lists", async (c) => {
    const body = z.object({ name: ListName }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "Escribe un nombre de 1 a 40 letras." }, 400);
    const err = saved.createList(body.data.name);
    if (err !== null) return c.json({ error: LIST_ERRORS[err].text }, LIST_ERRORS[err].status);
    return c.json({ ok: true });
  });

  app.patch("/api/lists/:name", async (c) => {
    const from = ListName.safeParse(c.req.param("name"));
    const body = z.object({ name: ListName }).safeParse(await c.req.json().catch(() => null));
    if (!from.success || !body.success) return c.json({ error: "Escribe un nombre de 1 a 40 letras." }, 400);
    const err = saved.renameList(from.data, body.data.name);
    if (err !== null) return c.json({ error: LIST_ERRORS[err].text }, LIST_ERRORS[err].status);
    return c.json({ ok: true });
  });

  app.delete("/api/lists/:name", (c) => {
    const name = ListName.safeParse(c.req.param("name"));
    if (!name.success) return c.json({ error: "Lista no válida." }, 400);
    const result = saved.deleteList(name.data);
    if (typeof result === "string") return c.json({ error: LIST_ERRORS[result].text }, LIST_ERRORS[result].status);
    console.log(`[web] list "${name.data}" deleted (${result} saved tokens unmarked)`);
    return c.json({ ok: true, removed: result });
  });

  app.post("/api/token/:address/save", async (c) => {
    const address = Address.safeParse(c.req.param("address"));
    if (!address.success || !db.knowsToken(address.data)) return c.json({ error: "unknown" }, 404);
    const body = z.object({ list: ListName.optional() }).safeParse(await c.req.json().catch(() => ({})));
    if (!body.success) return c.json({ error: "Escribe un nombre de 1 a 40 letras." }, 400);
    const list = body.data.list ?? GENERAL;
    // The price right now, so the watchlist can say how it did since; else the last snapshot's.
    const price = (await saved.livePrice(address.data)) ?? null;
    if (db.saveToken(address.data, list, price)) db.logEvent("saved", address.data, { via: "web", list });
    return c.json({ ok: true, lists: listsOf(address.data) });
  });

  app.delete("/api/token/:address/save", (c) => {
    const address = Address.safeParse(c.req.param("address"));
    if (!address.success) return c.json({ error: "address" }, 400);
    const list = ListName.catch(GENERAL).parse(c.req.query("list"));
    if (db.unsaveToken(address.data, list)) db.logEvent("unsaved", address.data, { via: "web", list });
    return c.json({ ok: true, lists: listsOf(address.data) });
  });

  // Edit a saved token: its note, or move it to another list.
  app.patch("/api/token/:address/save", async (c) => {
    const address = Address.safeParse(c.req.param("address"));
    const body = z
      .object({ list: ListName, note: Note.nullable().optional(), moveTo: ListName.optional() })
      .safeParse(await c.req.json().catch(() => null));
    if (!address.success || !body.success) return c.json({ error: "Datos no válidos." }, 400);
    const { list, note, moveTo } = body.data;
    if (note !== undefined && !saved.setNote(address.data, list, note === null || note === "" ? null : note)) {
      return c.json({ error: LIST_ERRORS.missing.text }, 404);
    }
    if (moveTo !== undefined && moveTo !== list) {
      const err = saved.move(address.data, list, moveTo);
      if (err !== null) return c.json({ error: LIST_ERRORS[err].text }, LIST_ERRORS[err].status);
      db.logEvent("saved", address.data, { via: "web", list: moveTo, from: list });
    }
    return c.json({ ok: true, lists: listsOf(address.data) });
  });
}

const ChangeSchema = z.object({
  changes: z.array(z.object({ path: z.string().min(1).max(80), value: z.union([z.number(), z.string(), z.array(z.string())]) })).min(1).max(100),
  restart: z.boolean(),
});

export function registerDelivery3(app: Hono, deps: { settings: Settings; db: Db }): void {
  const { settings, db } = deps;
  const analysis = createAnalysis(db.raw, db, settings.get);

  app.get("/api/funnel/hours", (c) => c.json(analysis.funnel(FunnelPeriod.parse(c.req.query("period")))));
  app.get("/api/comparisons", (c) => c.json(analysis.comparisons()));
  app.get("/api/whatif", (c) => c.json(analysis.whatIf(WhatIfPeriod.parse(c.req.query("period")))));

  app.get("/api/settings", (c) => c.json({ values: settings.get(), fields: settings.fields() }));
  app.put("/api/settings", async (c) => {
    const body = ChangeSchema.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "Cambios no válidos." }, 400);
    const result = await settings.save(body.data.changes, body.data.restart);
    if (!result.ok) return c.json({ error: result.error }, 400);
    return c.json(result);
  });
}

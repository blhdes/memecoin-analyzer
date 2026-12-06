import type { Hono } from "hono";
import type { Db } from "../db.ts";
import { MIN_QUALITY, MIN_STARS_MODEL, MIN_STARS_SOLID, type Learning } from "../learning/train.ts";
import { mayHaveImage } from "./images.ts";
import { Address } from "./routes.ts";

// Stars ⭐ and what the daily learner made of them (Análisis → "Lo que buscas", the ticker page's
// affinity, and the suggested weights that Ajustes can load). Never official: the suggested
// weights only change the bot if I apply them myself in Ajustes.

const DAY = 24 * 3_600_000;

/** What the ticker page shows: the star, and the affinity with the latest model (if there is one). */
export function tokenLearning(learning: Learning, address: string) {
  const { report } = learning.latest();
  const a = learning.affinity(address);
  return {
    starredAt: learning.stars.isStarred(address),
    affinity: {
      value: a?.value ?? null,
      drivers: a?.drivers ?? [],
      stars: report?.stars ?? 0,
      quality: report?.quality ?? null,
      trainedAt: report?.ranAt ?? null,
      minStars: MIN_STARS_MODEL,
      solidStars: MIN_STARS_SOLID,
    },
  };
}

export function registerLearning(app: Hono, deps: { db: Db; learning: Learning }): void {
  const { db, learning } = deps;
  const symbolOf = db.raw.prepare("SELECT symbol, name, status, image_url, metadata_uri FROM tokens WHERE address = ?");

  const card = (address: string) => {
    const t = symbolOf.get(address);
    return {
      address,
      symbol: t?.symbol == null ? null : String(t.symbol),
      name: t?.name == null ? null : String(t.name),
      status: t?.status == null ? "unknown" : String(t.status),
      image: mayHaveImage({ image_url: t?.image_url == null ? null : String(t.image_url), metadata_uri: t?.metadata_uri == null ? null : String(t.metadata_uri) }),
      affinity: learning.affinity(address)?.value ?? null,
    };
  };

  app.post("/api/token/:address/star", (c) => {
    const address = Address.safeParse(c.req.param("address"));
    if (!address.success || !db.knowsToken(address.data)) return c.json({ error: "No conozco este token." }, 404);
    if (learning.stars.star(address.data)) {
      db.logEvent("starred", address.data, { symbol: symbolOf.get(address.data)?.symbol ?? null });
      console.log(`[web] starred ${address.data}`);
    }
    return c.json({ ok: true, starredAt: learning.stars.isStarred(address.data) });
  });

  app.delete("/api/token/:address/star", (c) => {
    const address = Address.safeParse(c.req.param("address"));
    if (!address.success) return c.json({ error: "address" }, 400);
    if (learning.stars.unstar(address.data)) {
      db.logEvent("unstarred", address.data, { symbol: symbolOf.get(address.data)?.symbol ?? null });
      console.log(`[web] unstarred ${address.data}`);
    }
    return c.json({ ok: true, starredAt: null });
  });

  app.get("/api/learning", (c) => {
    const { report } = learning.latest();
    const starred = learning.stars.starred().map((s) => ({ ...card(s.address), starredAt: s.starredAt }));
    // Today's pipeline candidates that look most like the stars (stars themselves excluded).
    const top = learning.stars
      .others(new Date(Date.now() - DAY))
      .map(card)
      .filter((t) => t.affinity !== null)
      .sort((a, b) => (b.affinity ?? 0) - (a.affinity ?? 0))
      .slice(0, 8);
    return c.json({ report, starred, top, minStars: MIN_STARS_MODEL, solidStars: MIN_STARS_SOLID, minQuality: MIN_QUALITY });
  });

  // "Reentrenar ahora": the same training the bot runs every morning.
  app.post("/api/learning/run", (c) => {
    try {
      return c.json({ ok: true, report: learning.run("panel") });
    } catch (err) {
      console.error("[web] training on the stars failed:", err);
      return c.json({ error: "El entrenamiento falló: mira los registros del portal." }, 500);
    }
  });
}

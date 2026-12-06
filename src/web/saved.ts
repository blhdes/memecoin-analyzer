import type { DatabaseSync } from "node:sqlite";
import { fetchMarkets } from "../sources/dexscreener.ts";
import { mayHaveImage } from "./images.ts";

// The "Guardados" page: my watchlist in named lists. Tokens are never deleted from the database:
// saving only marks them. The bot stops taking prices 48 h after a buy, so saved tokens get their
// current price straight from DexScreener (one call for up to 30 tokens, cached for a minute).

export const GENERAL = "general";
const LIVE_TTL_MS = 60_000;

export type SavedList = { name: string; createdAt: string; count: number };
export type SavedItem = {
  address: string;
  symbol: string | null;
  name: string | null;
  image: boolean;
  status: string;
  list: string;
  savedAt: string;
  savedPrice: number | null;
  note: string | null;
  score: number | null;
  price: number | null;
  priceAt: string | null;
  live: boolean; // price from DexScreener just now (false = our last snapshot)
  liquidity: number | null;
  marketCap: number | null;
  changePct: number | null; // since it was saved
};

export type ListError = "exists" | "missing" | "general";

type Live = { at: number; price: number | undefined; liquidity: number; marketCap: number | undefined };

const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
const str = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));

export function createSaved(db: DatabaseSync) {
  const live = new Map<string, Live>();

  /** Current prices for these tokens, at most a minute old. A failed call keeps the old values. */
  async function refreshLive(addresses: string[]): Promise<void> {
    const stale = addresses.filter((a) => Date.now() - (live.get(a)?.at ?? 0) > LIVE_TTL_MS);
    if (stale.length === 0) return;
    try {
      const markets = await fetchMarkets(stale);
      const at = Date.now();
      for (const [address, m] of markets) live.set(address, { at, price: m.priceUsd, liquidity: m.liquidityUsd, marketCap: m.marketCapUsd });
    } catch (err) {
      console.error(`[web] live prices for ${stale.length} saved tokens failed, showing the last snapshots:`, err);
    }
  }

  const listRows = db.prepare(
    `SELECT l.name, l.created_at, COUNT(st.token_address) AS n FROM saved_lists l
     LEFT JOIN saved_tokens st ON st.list_name = l.name
     GROUP BY l.name ORDER BY l.name = 'general' DESC, l.created_at`,
  );
  const itemRows = db.prepare(
    `SELECT st.token_address, st.list_name, st.saved_at, st.saved_price_usd, st.note,
            t.symbol, t.name, t.status, t.image_url, t.metadata_uri,
            (SELECT score FROM analyses a WHERE a.token_address = t.address AND a.score IS NOT NULL ORDER BY a.id DESC LIMIT 1) AS score,
            s.price_usd, s.taken_at, s.liquidity_usd, s.market_cap_usd
     FROM saved_tokens st
     JOIN tokens t ON t.address = st.token_address
     LEFT JOIN price_snapshots s ON s.token_address = t.address
       AND s.taken_at = (SELECT MAX(taken_at) FROM price_snapshots WHERE token_address = t.address)
     ORDER BY st.saved_at DESC`,
  );
  const listExists = db.prepare("SELECT 1 FROM saved_lists WHERE name = ?");
  const insertList = db.prepare("INSERT OR IGNORE INTO saved_lists (name, created_at) VALUES (?, ?)");

  const tx = <T>(work: () => T): T => {
    db.exec("BEGIN");
    try {
      const out = work();
      db.exec("COMMIT");
      return out;
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  };

  return {
    /** Live price for one token (for the price saved with it), or undefined if DexScreener fails. */
    async livePrice(address: string): Promise<number | undefined> {
      await refreshLive([address]);
      return live.get(address)?.price;
    },

    lists(): SavedList[] {
      return listRows.all().map((r) => ({ name: String(r.name), createdAt: String(r.created_at), count: Number(r.n) }));
    },

    async all(): Promise<{ lists: SavedList[]; items: SavedItem[] }> {
      const rows = itemRows.all();
      await refreshLive([...new Set(rows.map((r) => String(r.token_address)))]);
      const items = rows.map((r): SavedItem => {
        const address = String(r.token_address);
        const l = live.get(address);
        const price = l?.price ?? num(r.price_usd);
        const savedPrice = num(r.saved_price_usd);
        return {
          address,
          symbol: str(r.symbol),
          name: str(r.name),
          image: mayHaveImage({ image_url: str(r.image_url), metadata_uri: str(r.metadata_uri) }),
          status: String(r.status),
          list: String(r.list_name),
          savedAt: String(r.saved_at),
          savedPrice,
          note: str(r.note),
          score: num(r.score),
          price,
          priceAt: l?.price !== undefined ? new Date(l.at).toISOString() : str(r.taken_at),
          live: l?.price !== undefined,
          liquidity: l?.liquidity ?? num(r.liquidity_usd),
          marketCap: l?.marketCap ?? num(r.market_cap_usd),
          changePct: price === null || savedPrice === null || savedPrice <= 0 ? null : (price / savedPrice - 1) * 100,
        };
      });
      return { lists: this.lists(), items };
    },

    createList(name: string): ListError | null {
      if (listExists.get(name) !== undefined) return "exists";
      insertList.run(name, new Date().toISOString());
      return null;
    },

    renameList(from: string, to: string): ListError | null {
      if (from === GENERAL) return "general";
      if (listExists.get(from) === undefined) return "missing";
      if (listExists.get(to) !== undefined) return "exists";
      tx(() => {
        db.prepare("UPDATE saved_lists SET name = ? WHERE name = ?").run(to, from);
        db.prepare("UPDATE saved_tokens SET list_name = ? WHERE list_name = ?").run(to, from);
      });
      return null;
    },

    /** Deletes the list and its marks (the tokens stay in the database). Returns how many it held. */
    deleteList(name: string): ListError | number {
      if (name === GENERAL) return "general";
      if (listExists.get(name) === undefined) return "missing";
      return tx(() => {
        const removed = Number(db.prepare("DELETE FROM saved_tokens WHERE list_name = ?").run(name).changes);
        db.prepare("DELETE FROM saved_lists WHERE name = ?").run(name);
        return removed;
      });
    },

    setNote(address: string, list: string, note: string | null): boolean {
      return Number(db.prepare("UPDATE saved_tokens SET note = ? WHERE token_address = ? AND list_name = ?").run(note, address, list).changes) > 0;
    },

    /** Moves a saved token to another list, keeping when it was saved, its price and its note. */
    move(address: string, from: string, to: string): ListError | null {
      if (listExists.get(to) === undefined) return "missing";
      return tx(() => {
        const already = db.prepare("SELECT 1 FROM saved_tokens WHERE token_address = ? AND list_name = ?").get(address, to);
        const changed = already !== undefined
          ? db.prepare("DELETE FROM saved_tokens WHERE token_address = ? AND list_name = ?").run(address, from).changes
          : db.prepare("UPDATE saved_tokens SET list_name = ? WHERE token_address = ? AND list_name = ?").run(to, address, from).changes;
        return Number(changed) > 0 ? null : "missing";
      });
    },
  };
}

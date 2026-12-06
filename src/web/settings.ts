import { execFile } from "node:child_process";
import { copyFileSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { isScalar, isSeq, parse, parseDocument } from "yaml";
import { z } from "zod";
import { ConfigSchema, loadConfig, type Config } from "../config.ts";

// "Ajustes": edit config.yaml from the panel. The form is built from the same Zod schema the bot
// validates with (same limits), the YAML keeps its comments (only the changed values are touched),
// the previous file is kept in data/config-history/, and the bot is restarted to read it (it only
// reads its config at startup). The web panel itself reloads it right away.

const CONFIG_PATH = "config.yaml";
const HISTORY_KEEP = 100;

/** Fields that only change with care on the tower itself (paths, the model, the language). */
export const LOCKED = new Set(["language", "timezone", "llm.host", "llm.model", "database.path"]);

export type Field = {
  path: string; // "proposals.min_score"
  type: "number" | "integer" | "string" | "time" | "enum-list";
  min: number | null;
  max: number | null;
  options: string[] | null; // enum-list choices
  locked: boolean;
};

export type Change = { path: string; value: unknown };

type JsonSchema = {
  type?: string;
  properties?: Record<string, JsonSchema>;
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  pattern?: string;
  items?: JsonSchema;
  enum?: string[];
};

function fieldsOf(schema: JsonSchema, prefix: string[] = []): Field[] {
  const out: Field[] = [];
  for (const [key, s] of Object.entries(schema.properties ?? {})) {
    const path = [...prefix, key];
    if (s.type === "object") {
      out.push(...fieldsOf(s, path));
      continue;
    }
    const joined = path.join(".");
    const type: Field["type"] =
      s.type === "array" ? "enum-list" : s.type === "integer" ? "integer" : s.type === "number" ? "number" : s.pattern !== undefined ? "time" : "string";
    out.push({
      path: joined,
      type,
      min: s.minimum ?? s.exclusiveMinimum ?? null,
      max: s.maximum ?? null,
      options: s.items?.enum ?? null,
      locked: LOCKED.has(joined),
    });
  }
  return out;
}

const getIn = (obj: unknown, path: string[]): unknown =>
  path.reduce<unknown>((o, k) => (o !== null && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined), obj);

function setIn(obj: Record<string, unknown>, path: string[], value: unknown): void {
  let o: Record<string, unknown> = obj;
  for (const k of path.slice(0, -1)) {
    const next = o[k];
    if (next === null || typeof next !== "object") throw new Error(`config path ${path.join(".")} does not exist`);
    o = next as Record<string, unknown>;
  }
  const last = path.at(-1);
  if (last === undefined) throw new Error("empty config path");
  o[last] = value;
}

function restartBot(): Promise<boolean> {
  return new Promise((resolve) => {
    execFile("systemctl", ["--user", "restart", "memecoin"], { timeout: 20_000 }, (err) => {
      if (err !== null) {
        console.error("[web] settings: restarting the bot failed:", err);
        resolve(false);
        return;
      }
      resolve(true);
    });
  });
}

export function createSettings(dbPath: string) {
  let config: Config = loadConfig(CONFIG_PATH);
  const fields = fieldsOf(z.toJSONSchema(ConfigSchema) as JsonSchema);
  const known = new Map(fields.map((f) => [f.path, f]));
  const historyDir = join(dirname(dbPath), "config-history");

  /** Keeps the newest HISTORY_KEEP copies. */
  function prune(): void {
    const files = readdirSync(historyDir).filter((f) => f.startsWith("config-")).sort();
    for (const f of files.slice(0, Math.max(0, files.length - HISTORY_KEEP))) unlinkSync(join(historyDir, f));
  }

  return {
    get: (): Config => config,
    fields: (): Field[] => fields,

    /** Validates and writes the changes. Returns the Spanish reason when refused. */
    async save(
      changes: Change[],
      restart: boolean,
    ): Promise<{ ok: true; changed: { path: string; from: unknown; to: unknown }[]; restarted: boolean } | { ok: false; error: string }> {
      const text = readFileSync(CONFIG_PATH, "utf8");
      const current = parse(text) as Record<string, unknown>;
      const next = structuredClone(current);
      const changed: { path: string; from: unknown; to: unknown }[] = [];
      for (const c of changes) {
        const field = known.get(c.path);
        if (field === undefined) return { ok: false, error: `No existe el ajuste ${c.path}.` };
        if (field.locked) return { ok: false, error: `${c.path} solo se cambia en la torre.` };
        const path = c.path.split(".");
        const from = getIn(current, path);
        if (JSON.stringify(from) === JSON.stringify(c.value)) continue;
        setIn(next, path, c.value);
        changed.push({ path: c.path, from, to: c.value });
      }
      if (changed.length === 0) return { ok: false, error: "No hay cambios que guardar." };
      const valid = ConfigSchema.safeParse(next);
      if (!valid.success) return { ok: false, error: `Valores no válidos:\n${z.prettifyError(valid.error)}` };

      // Replace only the text of each changed value (by its position in the file), so every
      // comment, the alignment and the layout of the file stay exactly as they were.
      const doc = parseDocument(text);
      const edits: { from: number; to: number; text: string }[] = [];
      for (const c of changed) {
        const node = doc.getIn(c.path.split("."), true);
        const range = node !== null && typeof node === "object" && "range" in node ? node.range : undefined;
        if (!Array.isArray(range)) return { ok: false, error: `No encuentro ${c.path} en config.yaml.` };
        let written: string;
        if (isScalar(node)) {
          written = node.type === "QUOTE_DOUBLE" ? JSON.stringify(c.to) : node.type === "QUOTE_SINGLE" ? `'${String(c.to)}'` : String(c.to);
        } else if (isSeq(node) && node.flow === true && Array.isArray(c.to)) {
          written = `[${c.to.map(String).join(", ")}]`;
        } else {
          return { ok: false, error: `${c.path} tiene un formato que el panel no sabe editar.` };
        }
        edits.push({ from: Number(range[0]), to: Number(range[1]), text: written });
      }
      let out = text;
      for (const e of edits.sort((a, b) => b.from - a.from)) out = out.slice(0, e.from) + e.text + out.slice(e.to);
      // The edited text must read back as exactly the intended values, or nothing is written.
      const reread: unknown = parse(out);
      if (JSON.stringify(reread) !== JSON.stringify(next) || !ConfigSchema.safeParse(reread).success) {
        console.error("[web] settings: the edited YAML did not read back as intended, nothing written");
        return { ok: false, error: "El archivo resultante no era el esperado; no se ha guardado nada." };
      }

      mkdirSync(historyDir, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      copyFileSync(CONFIG_PATH, join(historyDir, `config-${stamp}.yaml`));
      prune();
      const tmp = `${CONFIG_PATH}.tmp`;
      writeFileSync(tmp, out, "utf8");
      renameSync(tmp, CONFIG_PATH); // atomic: the bot never reads a half-written file
      config = loadConfig(CONFIG_PATH);
      console.log(`[web] config.yaml saved (${changed.map((c) => c.path).join(", ")}); previous copy in config-history/`);

      const restarted = restart ? await restartBot() : false;
      return { ok: true, changed, restarted };
    },
  };
}

export type Settings = ReturnType<typeof createSettings>;

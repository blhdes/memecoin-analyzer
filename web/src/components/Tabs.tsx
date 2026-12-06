import { int } from "../format.ts";

// The panel's filter row: plain words, the chosen one underlined (same look as the feed's filters).

export type TabOption<T extends string> = { id: T; label: string; count?: number };

export function Tabs<T extends string>({ label, options, value, onChange }: { label: string; options: TabOption<T>[]; value: T; onChange: (v: T) => void }) {
  return (
    <div role="tablist" aria-label={label} className="flex flex-wrap gap-x-4 gap-y-0 text-sm">
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          role="tab"
          aria-selected={value === o.id}
          onClick={() => onChange(o.id)}
          className={`min-h-11 cursor-pointer ${value === o.id ? "underline underline-offset-4" : "text-mute"}`}
        >
          {o.label}
          {o.count !== undefined && <span className="num ml-1.5 text-mute">{int(o.count)}</span>}
        </button>
      ))}
    </div>
  );
}

/** A small select for sorting, styled like the rest of the filter row. */
export function SortSelect<T extends string>({ value, options, onChange }: { value: T; options: TabOption<T>[]; onChange: (v: T) => void }) {
  return (
    <label className="flex min-h-11 items-center gap-2 text-sm text-mute">
      Orden
      <select
        value={value}
        onChange={(e) => {
          const picked = options.find((o) => o.id === e.target.value);
          if (picked !== undefined) onChange(picked.id);
        }}
        className="min-h-9 cursor-pointer rounded-(--radius) bg-surface px-2.5 text-ink"
      >
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}

/** Text color for a signed percentage. */
export const signTone = (n: number | null | undefined): string =>
  n === null || n === undefined || !Number.isFinite(n) ? "text-mute" : n > 0 ? "text-up" : n < 0 ? "text-down" : "";

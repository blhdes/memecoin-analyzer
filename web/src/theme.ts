// The panel's look, from the design workshop ("Taller del portal" artifact). Paste the workshop's
// line values here; everything else (Tailwind classes, the chart) reads these CSS variables.

export type Look = "papel" | "terminal" | "mercado";
export type ThemeChoice = {
  look: Look;
  mode: "light" | "dark" | "auto"; // auto = follow the device
  accent: string;
  fontSans: "Inter" | "IBM Plex Sans" | "Space Grotesk";
  fontMono: "JetBrains Mono" | "IBM Plex Mono" | "misma letra";
  textBase: number; // px
  density: "compacta" | "normal" | "amplia";
  radius: number; // px
  updown: "verde-rojo" | "azul-naranja";
};

// Chosen in the workshop on 2026-12-06:
// look=mercado mode=dark --color-accent=#ee2fc5 --font-sans="Space Grotesk" --font-mono="IBM Plex Mono"
// --text-base=15px density=normal --radius=8px updown=verde-rojo
// Changing a font here also needs its @fontsource import in styles.css.
export const THEME: ThemeChoice = {
  look: "mercado",
  mode: "dark",
  accent: "#ee2fc5",
  fontSans: "Space Grotesk",
  fontMono: "IBM Plex Mono",
  textBase: 15,
  density: "normal",
  radius: 8,
  updown: "verde-rojo",
};

type Palette = { bg: string; ink: string; mute: string; surface: string; grid: string };
const PALETTES: Record<Look, { light: Palette; dark: Palette }> = {
  papel: {
    light: { bg: "#FFFFFF", ink: "#000000", mute: "#666666", surface: "#F3F3F3", grid: "#E6E6E6" },
    dark: { bg: "#000000", ink: "#FFFFFF", mute: "#A3A3A3", surface: "#161616", grid: "#262626" },
  },
  terminal: {
    light: { bg: "#FFFFFF", ink: "#121614", mute: "#5E6A62", surface: "#EEF2EF", grid: "#E1E7E2" },
    dark: { bg: "#0B0D0C", ink: "#D9E2DB", mute: "#8E9A91", surface: "#151A17", grid: "#1E2521" },
  },
  mercado: {
    light: { bg: "#FFFFFF", ink: "#0E1621", mute: "#596577", surface: "#EEF2F7", grid: "#DDE3EB" },
    dark: { bg: "#0F141A", ink: "#E7EBF0", mute: "#93A0AF", surface: "#18212B", grid: "#243040" },
  },
};
const UPDOWN = {
  "verde-rojo": { light: { up: "#0F7A43", down: "#C2261C" }, dark: { up: "#4CC98A", down: "#FF6B5E" } },
  "azul-naranja": { light: { up: "#1F5FD6", down: "#B35400" }, dark: { up: "#6AA0FF", down: "#FF9A3D" } },
};
const SANS = {
  Inter: "'Inter Variable', Inter, system-ui, sans-serif",
  "IBM Plex Sans": "'IBM Plex Sans', system-ui, sans-serif",
  "Space Grotesk": "'Space Grotesk Variable', 'Space Grotesk', system-ui, sans-serif",
};
const MONO = {
  "JetBrains Mono": "'JetBrains Mono Variable', ui-monospace, monospace",
  "IBM Plex Mono": "'IBM Plex Mono', ui-monospace, monospace",
};
const DENSITY = { compacta: { gap: 6, pad: 8, sec: 24 }, normal: { gap: 10, pad: 12, sec: 32 }, amplia: { gap: 16, pad: 16, sec: 44 } };

export type Colors = Palette & { accent: string; up: string; down: string };

export function themeColors(dark: boolean, t: ThemeChoice = THEME): Colors {
  const mode = dark ? "dark" : "light";
  return { ...PALETTES[t.look][mode], ...UPDOWN[t.updown][mode], accent: t.accent };
}

export function isDark(t: ThemeChoice = THEME): boolean {
  if (t.mode !== "auto") return t.mode === "dark";
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

/** Writes the theme into CSS variables on <html>; Tailwind's colors and spacing point at them. */
export function applyTheme(t: ThemeChoice = THEME): void {
  const c = themeColors(isDark(t), t);
  const d = DENSITY[t.density];
  const mono = t.fontMono === "misma letra" ? SANS[t.fontSans] : MONO[t.fontMono];
  const sans = t.look === "terminal" ? (t.fontMono === "misma letra" ? MONO["JetBrains Mono"] : mono) : SANS[t.fontSans];
  const panels = t.look === "mercado";
  const vars: Record<string, string> = {
    "--bg": c.bg,
    "--ink": c.ink,
    "--mute": c.mute,
    "--surface": c.surface,
    "--grid": c.grid,
    "--accent": c.accent,
    "--up": c.up,
    "--down": c.down,
    "--font-ui": sans,
    "--font-num": t.look === "terminal" ? sans : mono,
    "--size": `${t.textBase}px`,
    "--gap": `${d.gap}px`,
    "--pad": `${d.pad}px`,
    "--sec": `${d.sec}px`,
    "--panel": panels ? c.surface : "transparent",
    "--panel-pad": panels ? `${d.pad + 6}px` : "0px",
    "--radius": `${t.radius}px`,
    "--label-case": t.look === "terminal" ? "none" : "uppercase",
    "--label-spacing": t.look === "papel" ? "0.16em" : t.look === "mercado" ? "0.06em" : "0",
  };
  const root = document.documentElement;
  for (const [k, v] of Object.entries(vars)) root.style.setProperty(k, v);
  root.style.colorScheme = isDark(t) ? "dark" : "light";
}

/** Terminal look writes labels as [label]; the others style them in CSS. */
export const tag = (s: string): string => (THEME.look === "terminal" ? `[${s}]` : s);

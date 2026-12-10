import { useEffect, useState } from "react";
import type { OpenUiTone } from "../../../common/openui/spec";

export interface ChartTheme {
  mode: "light" | "dark";
  text: string;
  muted: string;
  faint: string;
  bg: string;
  surface: string;
  surface2: string;
  border: string;
  borderStrong: string;
  accent: string;
  accentSoft: string;
  ok: string;
  warn: string;
  err: string;
  fontUi: string;
  fontMono: string;
  palette: string[];
}

function readVar(styles: CSSStyleDeclaration | null, name: string, fallback = ""): string {
  if (!styles) return fallback;
  const value = styles.getPropertyValue(name).trim();
  return value || fallback;
}

export function readChartTheme(): ChartTheme {
  const root = typeof document !== "undefined" ? document.documentElement : null;
  const styles = root && typeof getComputedStyle === "function" ? getComputedStyle(root) : null;
  const attrTheme = root?.getAttribute("data-theme");
  const mode: "light" | "dark" =
    attrTheme === "dark"
      ? "dark"
      : attrTheme === "light"
        ? "light"
        : typeof window !== "undefined" && window.matchMedia?.("(prefers-color-scheme: dark)")?.matches
          ? "dark"
          : "light";

  const text = readVar(styles, "--text", "CanvasText");
  const muted = readVar(styles, "--muted", "GrayText");
  const faint = readVar(styles, "--faint", muted);
  const bg = readVar(styles, "--bg", "transparent");
  const surface = readVar(styles, "--surface", "Canvas");
  const surface2 = readVar(styles, "--surface-2", surface);
  const border = readVar(styles, "--border", muted);
  const borderStrong = readVar(styles, "--border-strong", border);
  const accent = readVar(styles, "--accent", "Highlight");
  const accentSoft = readVar(styles, "--accent-soft", surface2);
  const ok = readVar(styles, "--ok", accent);
  const warn = readVar(styles, "--warn", accent);
  const err = readVar(styles, "--err", accent);
  const fontUi = readVar(styles, "--font-ui", "sans-serif");
  const fontMono = readVar(styles, "--font-mono", "monospace");

  const palette = [
    accent,
    ok,
    warn,
    err,
    readVar(styles, "--label-purple", accent),
    readVar(styles, "--label-blue", accent),
    readVar(styles, "--label-green", ok),
    readVar(styles, "--label-orange", warn),
    readVar(styles, "--label-gray", muted),
  ].filter((color, index, list) => Boolean(color) && list.indexOf(color) === index);

  return {
    mode,
    text,
    muted,
    faint,
    bg,
    surface,
    surface2,
    border,
    borderStrong,
    accent,
    accentSoft,
    ok,
    warn,
    err,
    fontUi,
    fontMono,
    palette: palette.length > 0 ? palette : [text],
  };
}

export function toneColor(theme: ChartTheme, tone?: OpenUiTone): string {
  switch (tone) {
    case "accent":
      return theme.accent;
    case "ok":
      return theme.ok;
    case "warn":
      return theme.warn;
    case "err":
      return theme.err;
    case "neutral":
    default:
      return theme.muted;
  }
}

function sameChartTheme(a: ChartTheme, b: ChartTheme): boolean {
  return (
    a.mode === b.mode &&
    a.text === b.text &&
    a.muted === b.muted &&
    a.faint === b.faint &&
    a.bg === b.bg &&
    a.surface === b.surface &&
    a.surface2 === b.surface2 &&
    a.border === b.border &&
    a.borderStrong === b.borderStrong &&
    a.accent === b.accent &&
    a.accentSoft === b.accentSoft &&
    a.ok === b.ok &&
    a.warn === b.warn &&
    a.err === b.err &&
    a.fontUi === b.fontUi &&
    a.fontMono === b.fontMono &&
    a.palette.length === b.palette.length &&
    a.palette.every((color, index) => color === b.palette[index])
  );
}

export function useChartTheme(): ChartTheme {
  const [theme, setTheme] = useState<ChartTheme>(() => readChartTheme());

  useEffect(() => {
    if (typeof document === "undefined") return;
    const sync = () => {
      const next = readChartTheme();
      setTheme((prev) => (sameChartTheme(prev, next) ? prev : next));
    };
    sync();

    const observer =
      typeof MutationObserver !== "undefined"
        ? new MutationObserver(() => sync())
        : null;
    observer?.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme", "style", "class"],
    });

    const media = typeof window !== "undefined" ? window.matchMedia?.("(prefers-color-scheme: dark)") : undefined;
    media?.addEventListener?.("change", sync);

    return () => {
      observer?.disconnect();
      media?.removeEventListener?.("change", sync);
    };
  }, []);

  return theme;
}

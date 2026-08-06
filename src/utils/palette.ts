// Single source of truth for node color palette and presets.
// Values are CSS custom property references defined in styles.css —
// change a color there and it propagates everywhere automatically.

// Extracts a human-readable name from a CSS-variable token. Used for
// accessible labels on color swatches that have no visible text.
//   "var(--color-blue)" → "Blue"
export function colorLabel(token: string): string {
  const name = token.match(/--color-([a-z]+)/i)?.[1]
  if (!name) return token
  return (name[0] ?? "").toUpperCase() + name.slice(1).toLowerCase()
}

export const COLOR_PALETTE = [
  "var(--color-white)",
  "var(--color-gray)",
  "var(--color-black)",
  "var(--color-rose)",
  "var(--color-red)",
  "var(--color-orange)",
  "var(--color-yellow)",
  "var(--color-green)",
  "var(--color-blue)",
  "var(--color-purple)",
]

// Presets are pairs of a text and a background colour, most of them
// `var(--preset-*)` tokens that are deliberately NOT swatches in the palette
// above — they only make sense together.
export const PRESETS: {
  label: string
  color: string
  backgroundColor: string
}[] = [
  {
    label: "Green Light",
    color: "var(--preset-green-light-fg)",
    backgroundColor: "var(--preset-green-light-bg)",
  },
  {
    label: "Yellow Light",
    color: "var(--preset-yellow-light-fg)",
    backgroundColor: "var(--preset-yellow-light-bg)",
  },
  {
    label: "Red Light",
    color: "var(--preset-red-light-fg)",
    backgroundColor: "var(--preset-red-light-bg)",
  },
  {
    label: "Success",
    color: "var(--color-white)",
    backgroundColor: "var(--color-green)",
  },
  {
    label: "Warning",
    color: "var(--preset-dark)",
    backgroundColor: "var(--color-yellow)",
  },
  {
    label: "Danger!",
    color: "var(--color-white)",
    backgroundColor: "var(--color-rose)",
  },
  {
    label: "Soothing",
    color: "var(--preset-soothing-fg)",
    backgroundColor: "var(--preset-soothing-bg)",
  },
  {
    label: "Royals",
    color: "var(--color-white)",
    backgroundColor: "var(--color-purple)",
  },
  {
    label: "Solar",
    color: "var(--preset-dark)",
    backgroundColor: "var(--color-orange)",
  },
  {
    label: "Invert",
    color: "var(--color-white)",
    backgroundColor: "var(--color-black)",
  },
  {
    label: "Console",
    color: "var(--color-green)",
    backgroundColor: "var(--preset-dark)",
  },
  {
    label: "Rusty",
    color: "var(--color-orange)",
    backgroundColor: "var(--preset-rusty-bg)",
  },
]

// Every colour token that may legally be stored on a node — as a NodeStyle or
// as a range mark. It is the union of the palette and the preset colours,
// because a preset applied to a selection stores exactly the same two tokens a
// swatch would, and a whitelist built from COLOR_PALETTE alone rejects them:
// that is why presets were row-only before, and why they no longer have to be.
//
// Both mark whitelists must be built from this, not from COLOR_PALETTE:
// `normalize` (titleMarks.ts) and the delta reader/sanitizer
// (titleFragment.ts). COLOR_PALETTE stays the *swatch* list and must not grow.
export const PRESET_COLORS: string[] = [
  ...new Set(PRESETS.flatMap((p) => [p.color, p.backgroundColor])),
]

export const ALLOWED_COLORS: string[] = [
  ...new Set([...COLOR_PALETTE, ...PRESET_COLORS]),
]

export function isAllowedColor(value: unknown): value is string {
  return typeof value === "string" && ALLOWED_COLORS.includes(value)
}

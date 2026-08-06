// Font stacks selectable as a title mark (MarkAttributes.fontFamily).
//
// The production CSP sets `font-src 'self' data:` (vite.config.ts), so no
// webfont may be loaded. Every stack below is composed of locally installed
// faces with a generic family as the final fallback. `default` deliberately
// repeats the app stack from styles.css, and `mono` the editor code stack
// from components/EditorView.css, so a marked run matches the surrounding UI.

import { msg } from "@lingui/core/macro"
import type { MessageDescriptor } from "@lingui/core"

export const FONT_FAMILIES = {
  default: "Inter, system-ui, Avenir, Helvetica, Arial, sans-serif",
  serif:
    '"Iowan Old Style", Palatino, "Palatino Linotype", "Book Antiqua", Georgia, "Times New Roman", serif',
  mono: '"Fira Code", Menlo, Monaco, "Courier New", Courier, monospace',
  rounded:
    'ui-rounded, "SF Pro Rounded", "Hiragino Maru Gothic ProN", Quicksand, "Trebuchet MS", system-ui, sans-serif',
} as const

export type FontFamilyKey = keyof typeof FONT_FAMILIES

export const FONT_FAMILY_KEYS = Object.keys(FONT_FAMILIES) as FontFamilyKey[]

export const FONT_FAMILY_LABELS: Record<FontFamilyKey, MessageDescriptor> = {
  default: msg`Default`,
  serif: msg`Serif`,
  mono: msg`Monospace`,
  rounded: msg`Rounded`,
}

export function isFontFamilyKey(value: unknown): value is FontFamilyKey {
  return typeof value === "string" && value in FONT_FAMILIES
}

// CSS value for a stored fontFamily key. Unknown keys fall back to the app
// stack rather than emitting an invalid declaration.
export function fontStack(key: string | undefined): string {
  return isFontFamilyKey(key) ? FONT_FAMILIES[key] : FONT_FAMILIES.default
}

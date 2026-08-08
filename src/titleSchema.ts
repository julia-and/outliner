// The ProseMirror schema for an outline row title.
//
// Three rules here are load-bearing; each one was a reproduced crash or a
// silent data loss before it was written down.
//
// 1. `doc: title`, NOT `doc: inline*`. `ySyncPlugin` calls `toArray()` on every
//    child of the bound fragment (sync-plugin.js), and `Y.XmlText` has no
//    `toArray` — a fragment holding text directly makes a remount throw
//    `TypeError: el.toArray is not a function` and a remote change throw
//    `Method unimplemented`. Exactly one block also makes Enter-splits-the-row
//    structurally impossible, which is stronger than a keymap promise.
//
// 2. Mark names ARE the `MarkAttributes` keys (types.ts). y-prosemirror writes
//    `attributes[mark.type.name] = mark.attrs` into the Y.XmlText delta, and it
//    DELETES the whole Y.XmlText when it meets an attribute key that is not a
//    schema mark. Archive keys, delta keys and mark names being one vocabulary
//    is the defence against that; a rename must ship a sanitizer entry too.
//
// 3. No mark may declare `excludes: ""`. y-prosemirror hashes a mark's delta
//    key when `!mark.type.excludes(mark.type)`, so a non-self-excluding mark
//    would land in the delta as `hl--fEGSHwE6` and every reader would need
//    `yattr2markname`. Default (self-)exclusion keeps the keys plain.
//
// `MarkAttributes.bold?: false` — "un-bold this word inside a bold row" — has
// no `toggleMark` expression, so it gets its own mark: `notBold`, mutually
// exclusive with `bold`. Same for italic and strikethrough.

import { Schema, type MarkSpec } from "@milkdown/prose/model"
import { fontStack } from "./utils/fonts"
import { LOCAL_TINT_MIX } from "./utils/palette"

// Marks whose value comes from a whitelist (COLOR_PALETTE / FONT_FAMILIES).
// Paste never produces them directly, hence the empty parseDOM: an arbitrary
// `style="color:red"` off the clipboard must not become a stored colour.
const valueMark = (render: (value: string) => string): MarkSpec => ({
  attrs: { value: {} },
  parseDOM: [],
  toDOM: (mark) => ["span", { style: render(String(mark.attrs.value)) }, 0],
})

export const titleSchema = new Schema({
  nodes: {
    doc: { content: "title" },
    title: {
      content: "inline*",
      // `span[data-title]`, NOT a bare `span`. A bare `span` rule made the
      // commonest inline wrapper in real clipboard HTML — every paste out of
      // Google Docs, VS Code, Notion — parse as this BLOCK node. The slice then
      // came back multi-block, `doc: { content: "title" }` has nowhere to put a
      // second block, and prosemirror-transform's fitter spun at 100% CPU until
      // the renderer died. The gentler half of the same bug truncated a rich
      // paste at the first block boundary and dropped 7 of 8 words.
      //
      // The attribute makes internal copy/paste round-trip (toDOM writes it)
      // without claiming anything a foreign clipboard produces. See also
      // flattenSliceToInline in TitleEditor.tsx, which is the belt to this
      // brace: no slice reaching a title may contain a block boundary.
      toDOM: () => ["span", { "data-title": "" }, 0],
      parseDOM: [{ tag: "span[data-title]" }],
    },
    text: { group: "inline" },
  },
  marks: {
    bold: {
      excludes: "bold notBold",
      toDOM: () => ["strong", 0],
      parseDOM: [{ tag: "strong" }, { tag: "b" }],
    },
    notBold: {
      excludes: "bold notBold",
      toDOM: () => ["span", { style: "font-weight:400" }, 0],
      parseDOM: [],
    },
    italic: {
      excludes: "italic notItalic",
      toDOM: () => ["em", 0],
      parseDOM: [{ tag: "em" }, { tag: "i" }],
    },
    notItalic: {
      excludes: "italic notItalic",
      toDOM: () => ["span", { style: "font-style:normal" }, 0],
      parseDOM: [],
    },
    strikethrough: {
      excludes: "strikethrough notStrikethrough",
      toDOM: () => ["s", 0],
      parseDOM: [{ tag: "s" }, { tag: "del" }],
    },
    notStrikethrough: {
      excludes: "strikethrough notStrikethrough",
      toDOM: () => ["span", { style: "text-decoration:none" }, 0],
      parseDOM: [],
    },
    // Each colour mark also republishes what it painted, as the inheriting
    // custom properties a nested link or code chip derives from — the same
    // thing localColorVars does for the static branch. See styles.css :root.
    color: valueMark(
      (value) => `color:${value};--local-fg:${value};--local-mix:${LOCAL_TINT_MIX}`,
    ),
    backgroundColor: valueMark(
      (value) =>
        `background-color:${value};--local-bg:${value};--local-mix:${LOCAL_TINT_MIX}`,
    ),
    fontFamily: valueMark((value) => `font-family:${fontStack(value)}`),
    // LAST, and that is a fourth load-bearing rule.
    //
    // Declaration order is mark rank, and rank is DOM nesting order: an earlier
    // mark wraps a later one. With `code` above the colour marks it rendered as
    // `<code><span background-color>`, which put the row's colour *on top of*
    // the code chip — the chip was already being painted over before any of
    // this — and left `<code>` unable to see `--local-bg`, because the element
    // publishing it was its own child. Innermost is the only position where the
    // chip both paints over the colour and inherits it.
    //
    // Order is DOM-only: the Yjs delta keys marks by name, so moving one
    // changes nothing that is stored and needs no migration.
    code: {
      toDOM: () => ["code", 0],
      parseDOM: [{ tag: "code" }],
    },
  },
})

/** Every mark name the title schema knows. Anything else in a delta is junk. */
export const TITLE_MARK_NAMES: string[] = Object.keys(titleSchema.marks)

/**
 * The `false` half of the three tri-state attributes. `bold: false` is not
 * "no bold" — it is an explicit override of the row's NodeStyle, so it needs a
 * mark of its own.
 */
export const NEGATED_MARKS = {
  bold: "notBold",
  italic: "notItalic",
  strikethrough: "notStrikethrough",
} as const

export type NegatableKey = keyof typeof NEGATED_MARKS

/** Marks that carry a whitelisted `{ value }` attribute. */
export const VALUE_MARKS = ["color", "backgroundColor", "fontFamily"] as const

export type ValueMarkName = (typeof VALUE_MARKS)[number]

/** The tag of the single block node. Stored as `<title>` inside the fragment. */
export const TITLE_NODE = "title"

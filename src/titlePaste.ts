// Paste normalisation for outline titles.
//
// Its own module rather than a helper inside TitleEditor: the component file
// may only export components (react-refresh), and this is the one piece of the
// paste path worth pinning with headless tests.

import { Fragment, Slice, type Node as PMNode } from "@milkdown/prose/model"
import { titleSchema } from "./titleSchema"

// Everything that is not a plain space and would still occupy a line: a title
// is one 32px row, and the CSS is `white-space: pre`, so a single pasted "\n"
// doubles the row's height and the virtualizer — which never measures — starts
// overlapping its neighbours.
const LINE_BREAKS = /[\r\n\t\f\v\u0085\u2028\u2029]+/g

/**
 * Reduce a pasted slice to a single run of inline content.
 *
 * This is the belt to `titleSchema`'s brace. The schema no longer claims a bare
 * `<span>` as its block node, which is what made a paste containing one hang
 * the renderer — but real clipboard HTML also carries `<p>`, `<h1>`, `<li>` and
 * `<div>`, and prosemirror-model answers an unmatched block by opening a new
 * one. `doc: { content: "title" }` holds exactly one block, so any slice with a
 * block boundary in it is either truncated at that boundary (7 of 8 pasted
 * words silently lost) or unfittable (the fitter spins at 100% CPU until the
 * tab dies). Flattening here means no such slice ever reaches `replaceSelection`.
 *
 * Marks survive, because the slice was parsed against the title schema and it
 * only admits the marks a title may carry. Block boundaries become a space, so
 * "HEAD" + "PARA" reads as "HEAD PARA" rather than "HEADPARA".
 */
export function flattenSliceToInline(slice: Slice): Slice {
  const out: PMNode[] = []
  let boundary = false

  const emit = (node: PMNode) => {
    const text = (node.text ?? "").replace(LINE_BREAKS, " ")
    if (!text) return
    const previous = out.at(-1)?.text ?? ""
    if (boundary && !/\s$/.test(previous) && !/^\s/.test(text)) {
      out.push(titleSchema.text(" "))
    }
    boundary = false
    out.push(titleSchema.text(text, node.marks))
  }

  const walk = (fragment: Fragment) => {
    fragment.forEach((child) => {
      if (child.isText) {
        emit(child)
      } else if (!child.isInline) {
        // A block. Its text still comes through; only its blockness does not.
        if (out.length > 0) boundary = true
        walk(child.content)
      }
      // A non-text inline leaf (an image, say) has no representation in a
      // title and is dropped rather than turned into a placeholder character.
    })
  }

  walk(slice.content)
  return new Slice(Fragment.from(out), 0, 0)
}

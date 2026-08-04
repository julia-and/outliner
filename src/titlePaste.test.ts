// Pasting into a title, which is the one input path that reached the schema
// from outside the app.
//
// Both tests here exist because the live app failed them. The title node used
// to claim a bare `span` in its parseDOM, and `<span>` is the commonest inline
// wrapper in real clipboard HTML — Google Docs, VS Code and Notion all emit it.
// A pasted span therefore parsed as a BLOCK, the slice came back multi-block,
// and `doc: { content: "title" }` has nowhere to put a second block: measured
// once as a renderer pegged at 100% CPU until the tab died, and once as 7 of 8
// pasted words vanishing at the first block boundary with no error.

import { describe, expect, it } from "vitest"
import {
  DOMParser as PMDOMParser,
  DOMSerializer,
  type Slice,
} from "@milkdown/prose/model"
import { EditorState, TextSelection } from "@milkdown/prose/state"
import { titleSchema } from "./titleSchema"
import { flattenSliceToInline } from "./titlePaste"

/** What prosemirror-view does with `text/html` off the clipboard. */
function parseClipboardHtml(html: string): Slice {
  const dom = document.createElement("div")
  dom.innerHTML = html
  return PMDOMParser.fromSchema(titleSchema).parseSlice(dom)
}

function titleState(title: string): EditorState {
  const doc = titleSchema.node("doc", null, [
    titleSchema.node("title", null, title ? [titleSchema.text(title)] : []),
  ])
  const state = EditorState.create({ doc })
  return state.apply(
    state.tr.setSelection(
      TextSelection.create(state.doc, 1, state.doc.content.size - 1),
    ),
  )
}

/** Select the whole title, then paste `html` over it. */
function pasteOver(title: string, html: string): EditorState {
  const state = titleState(title)
  const slice = flattenSliceToInline(parseClipboardHtml(html))
  return state.apply(state.tr.replaceSelection(slice))
}

function typeNames(slice: Slice): string[] {
  const names: string[] = []
  slice.content.forEach((node) => names.push(node.type.name))
  return names
}

function markedText(state: EditorState, mark: string): string[] {
  const out: string[] = []
  state.doc.descendants((node) => {
    if (node.isText && node.marks.some((m) => m.type.name === mark)) {
      out.push(node.text ?? "")
    }
  })
  return out
}

describe("title paste", () => {
  it("does not parse a bare <span> as the title block", () => {
    // The root cause. With `parseDOM: [{ tag: "span" }]` on the title node this
    // came back as ["title", "title", ...] and the paste was unfittable.
    const slice = parseClipboardHtml("hello <span>world</span> end")
    expect(typeNames(slice)).not.toContain("title")
  })

  it("keeps every word of a span-mixed paste", () => {
    // The freeze repro, verbatim: `page.keyboard.press('Meta+v')` never
    // returned and the renderer burned 60 minutes of CPU.
    const state = pasteOver("BOLD", "hello <span>world</span> end")
    expect(state.doc.textContent).toBe("hello world end")
  })

  it("keeps every word and every allowed mark of a rich paste", () => {
    // The truncation repro. Measured before the fix: the document held
    // `BOLD` and nothing else — including the italic and the code that the
    // schema does allow.
    const state = pasteOver(
      "BOLD",
      '<div><script>window.__PWN=1</script><b>BOLD</b> ' +
        '<span style="color:#ff00ff;background:#00ff00">PINK</span> ' +
        '<i>it</i> <a href="https://example.com">link</a> ' +
        '<img src="x" onerror="window.__PWN=1"> <h1>HEAD</h1><p>PARA</p>' +
        "<u>under</u> <code>cd</code></div>",
    )

    expect(state.doc.textContent.split(/\s+/).filter(Boolean)).toEqual([
      "BOLD",
      "PINK",
      "it",
      "link",
      "HEAD",
      "PARA",
      "under",
      "cd",
    ])
    expect(markedText(state, "bold")).toEqual(["BOLD"])
    expect(markedText(state, "italic")).toEqual(["it"])
    expect(markedText(state, "code")).toEqual(["cd"])
    // valueMark's parseDOM is empty on purpose: an arbitrary `style="color:…"`
    // off the clipboard must not become a stored colour.
    expect(markedText(state, "color")).toEqual([])
    expect(markedText(state, "backgroundColor")).toEqual([])
  })

  it("never lets a line break into a one-line row", () => {
    // The CSS is `white-space: pre` and the virtualizer pins every row at 32px
    // without ever measuring, so one pasted "\n" makes the active row overlap
    // its neighbours and drags the drop-target geometry off with it.
    const state = pasteOver("x", "<p>first</p><p>second</p>")
    expect(state.doc.textContent).toBe("first second")
    expect(state.doc.childCount).toBe(1)
  })

  it("round-trips a copy taken out of a title", () => {
    // toDOM writes `data-title`, so the schema's own clipboard HTML still
    // parses back as the block it came from.
    const source = titleState("shipped").doc
    const dom = document.createElement("div")
    dom.appendChild(
      DOMSerializer.fromSchema(titleSchema).serializeFragment(source.content),
    )
    expect(dom.querySelector("span[data-title]")).not.toBeNull()

    const reparsed = PMDOMParser.fromSchema(titleSchema).parseSlice(dom)
    expect(typeNames(reparsed)).toEqual(["title"])
  })
})

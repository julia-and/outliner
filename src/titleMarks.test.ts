import { describe, it, expect, vi, beforeEach } from "vitest"
import {
  toSegments,
  applyMark,
  queryRange,
  remapMarks,
  normalize,
  effectiveAttributes,
  type EditRange,
} from "./titleMarks"
import type { TitleMark } from "./types"
import { COLOR_PALETTE } from "./utils/palette"

const BLUE = COLOR_PALETTE[8] as string // "var(--color-blue)"

function joined(title: string, marks?: TitleMark[]): string {
  return toSegments(title, marks)
    .map((s) => s.insert)
    .join("")
}

// normalize() logs everything it rejects; silence it except where asserted.
const warn = vi.spyOn(console, "warn").mockImplementation(() => {})

beforeEach(() => {
  warn.mockClear()
})

// ---------------------------------------------------------------------------
// 1. toSegments round-trip
// ---------------------------------------------------------------------------

describe("toSegments round-trip", () => {
  const title = "hello world"

  it("reproduces the title with no marks", () => {
    expect(joined(title)).toBe(title)
    expect(joined(title, [])).toBe(title)
    expect(toSegments(title)).toEqual([{ insert: "hello world" }])
  })

  it("reproduces the title across overlapping marks", () => {
    const marks: TitleMark[] = [
      { from: 0, to: 7, bold: true },
      { from: 4, to: 11, italic: true },
      { from: 2, to: 9, color: BLUE },
    ]
    expect(joined(title, marks)).toBe(title)
    // Later in (from, to) order wins a conflict.
    const conflicting: TitleMark[] = [
      { from: 0, to: 11, color: COLOR_PALETTE[4] as string },
      { from: 0, to: 11, color: BLUE },
    ]
    expect(toSegments(title, conflicting)).toEqual([
      { insert: title, attributes: { color: BLUE } },
    ])
  })

  it("reproduces the title for out-of-range and inverted marks", () => {
    const marks: TitleMark[] = [
      { from: -5, to: 3, bold: true },
      { from: 8, to: 400, italic: true },
      { from: 9, to: 2, code: true }, // inverted, ignored
      { from: 4, to: 4, bold: true }, // empty, ignored
    ]
    expect(joined(title, marks)).toBe(title)
    expect(toSegments(title, marks)).toEqual([
      { insert: "hel", attributes: { bold: true } },
      { insert: "lo wo" },
      { insert: "rld", attributes: { italic: true } },
    ])
  })

  it("returns no segments for an empty title", () => {
    expect(toSegments("", [{ from: 0, to: 3, bold: true }])).toEqual([])
    expect(joined("")).toBe("")
  })
})

// ---------------------------------------------------------------------------
// 2. toSegments coalescing
// ---------------------------------------------------------------------------

describe("toSegments coalescing", () => {
  it("merges adjacent deep-equal neighbours into one segment", () => {
    const marks: TitleMark[] = [
      { from: 0, to: 2, bold: true },
      { from: 2, to: 5, bold: true },
    ]
    expect(toSegments("abcde", marks)).toEqual([
      { insert: "abcde", attributes: { bold: true } },
    ])
  })

  it("merges neighbours whose attributes are equal but differently ordered", () => {
    const marks: TitleMark[] = [
      { from: 0, to: 2, bold: true, italic: true },
      { from: 2, to: 4, italic: true, bold: true },
    ]
    const segments = toSegments("abcd", marks)
    expect(segments).toHaveLength(1)
    expect(segments[0]?.insert).toBe("abcd")
  })

  it("does not merge neighbours with different attributes", () => {
    const marks: TitleMark[] = [
      { from: 0, to: 2, bold: true },
      { from: 2, to: 4, italic: true },
    ]
    expect(toSegments("abcd", marks)).toEqual([
      { insert: "ab", attributes: { bold: true } },
      { insert: "cd", attributes: { italic: true } },
    ])
  })

  it("omits the attributes key entirely when the merged object is empty", () => {
    const segments = toSegments("abc", [{ from: 0, to: 2 } as TitleMark])
    expect(segments).toEqual([{ insert: "abc" }])
    expect(
      Object.prototype.hasOwnProperty.call(segments[0], "attributes"),
    ).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// 3. remapMarks with an explicit EditRange
// ---------------------------------------------------------------------------

describe("remapMarks with an explicit EditRange", () => {
  const bold = (from: number, to: number): TitleMark[] => [
    { from, to, bold: true },
  ]
  const edit = (
    from: number,
    to: number,
    insertedLength: number,
  ): EditRange => ({
    from,
    to,
    insertedLength,
  })

  // -- insert --------------------------------------------------------------

  it("insert before the mark shifts it right", () => {
    // "hello world" -> "XXhello world", mark on "world"
    expect(
      remapMarks(bold(6, 11), "hello world", "XXhello world", edit(0, 0, 2)),
    ).toEqual(bold(8, 13))
  })

  it("insert at the leading edge does not extend the mark", () => {
    // "hello" -> "Xhello", mark on all of "hello"
    expect(remapMarks(bold(0, 5), "hello", "Xhello", edit(0, 0, 1))).toEqual(
      bold(1, 6),
    )
  })

  it("insert in the middle of the mark extends it", () => {
    expect(remapMarks(bold(0, 5), "hello", "helXlo", edit(3, 3, 1))).toEqual(
      bold(0, 6),
    )
  })

  it("insert at the trailing edge extends the mark", () => {
    expect(remapMarks(bold(0, 5), "hello", "helloX", edit(5, 5, 1))).toEqual(
      bold(0, 6),
    )
  })

  it("insert after the mark leaves it alone", () => {
    expect(
      remapMarks(bold(0, 5), "hello world", "hello worldX", edit(11, 11, 1)),
    ).toEqual(bold(0, 5))
  })

  // -- delete --------------------------------------------------------------

  it("delete before the mark shifts it left", () => {
    // "hello world" -> "lo world", mark on "world"
    expect(
      remapMarks(bold(6, 11), "hello world", "lo world", edit(0, 3, 0)),
    ).toEqual(bold(3, 8))
  })

  it("delete inside the mark shrinks it", () => {
    expect(remapMarks(bold(0, 5), "hello", "helo", edit(3, 4, 0))).toEqual(
      bold(0, 4),
    )
  })

  it("delete at the end of the mark shrinks it", () => {
    expect(remapMarks(bold(0, 5), "hello", "hell", edit(4, 5, 0))).toEqual(
      bold(0, 4),
    )
  })

  it("delete of the whole marked range drops the mark", () => {
    expect(
      remapMarks(bold(6, 11), "hello world", "hello ", edit(6, 11, 0)),
    ).toBeUndefined()
  })

  it("delete across the mark's leading boundary truncates it", () => {
    // "hello world" -> "helrld": remove [3, 8)
    expect(
      remapMarks(bold(6, 11), "hello world", "helrld", edit(3, 8, 0)),
    ).toEqual(bold(3, 6))
  })

  // -- replace (the case the caret-based design got wrong) -----------------

  it("replace before the mark shifts it by the length delta", () => {
    // "hello world" -> "hi world", mark on "world"
    expect(
      remapMarks(bold(6, 11), "hello world", "hi world", edit(0, 5, 2)),
    ).toEqual(bold(3, 8))
  })

  it("replace inside the mark keeps the mark over the new text", () => {
    // "hello world" mark on "hello"; "ell" -> "EY"
    expect(
      remapMarks(bold(0, 5), "hello world", "hEYo world", edit(1, 4, 2)),
    ).toEqual(bold(0, 4))
  })

  it("replace across the mark's trailing boundary truncates it", () => {
    // mark on "hello"; replace [3, 8) with "X" -> "helXrld"
    expect(
      remapMarks(bold(0, 5), "hello world", "helXrld", edit(3, 8, 1)),
    ).toEqual(bold(0, 3))
  })

  it("replacing exactly the marked range keeps the mark over the replacement", () => {
    // The mark's end is not interior to the edit, so inclusive-end applies:
    // select a bold word, type over it, it stays bold. Same rule that extends
    // a mark when you type at its trailing edge.
    expect(
      remapMarks(bold(0, 5), "hello world", "goodbye world", edit(0, 5, 7)),
    ).toEqual(bold(0, 7))
  })

  it("text pasted over a mark's interior inherits nothing", () => {
    // Both endpoints are strictly inside the replaced range, so both collapse
    // to the edit start and the mark disappears.
    expect(
      remapMarks(bold(2, 4), "hello world", "GOODBYE world", edit(0, 5, 7)),
    ).toBeUndefined()
  })

  it("replace at the very end leaves an earlier mark untouched", () => {
    expect(
      remapMarks(bold(0, 5), "hello world", "hello there!", edit(6, 11, 6)),
    ).toEqual(bold(0, 5))
  })

  it("replacing everything keeps only the mark that ended at the end", () => {
    const marks: TitleMark[] = [
      { from: 0, to: 5, bold: true }, // interior on both ends -> gone
      { from: 6, to: 11, italic: true }, // ends at the edit end -> survives
    ]
    expect(remapMarks(marks, "hello world", "x", edit(0, 11, 1))).toEqual([
      { from: 0, to: 1, italic: true },
    ])
  })

  it("falls back to the diff when the edit cannot account for the length change", () => {
    // Stale EditRange: says one char removed, but four were.
    expect(remapMarks(bold(0, 5), "hello", "h", edit(4, 5, 0))).toEqual(
      bold(0, 1),
    )
  })

  it("returns undefined when there are no marks", () => {
    expect(remapMarks(undefined, "a", "ab", edit(1, 1, 1))).toBeUndefined()
    expect(remapMarks([], "a", "ab", edit(1, 1, 1))).toBeUndefined()
  })

  // -- code is the one end-exclusive attribute ------------------------------

  it("does not extend a code mark when typing at its trailing edge", () => {
    // The backtick shortcut leaves the caret exactly here. Inclusive-end would
    // pull every following keystroke into the span, with no visible feedback
    // while the input is showing plain text and no way to type out of it.
    const code: TitleMark[] = [{ from: 0, to: 2, code: true }]
    expect(remapMarks(code, "ab", "abc", edit(2, 2, 1))).toEqual(code)
    // Four more characters: still just "ab".
    let marks = remapMarks(code, "ab", "abc", edit(2, 2, 1))
    let title = "abc"
    for (const ch of "tail") {
      const next = title + ch
      marks = remapMarks(
        marks,
        title,
        next,
        edit(title.length, title.length, 1),
      )
      title = next
    }
    expect(marks).toEqual(code)
    expect(toSegments(title, marks)).toEqual([
      { insert: "ab", attributes: { code: true } },
      { insert: "ctail" },
    ])
  })

  it("still extends a bold mark typed at its trailing edge", () => {
    expect(remapMarks(bold(0, 2), "ab", "abc", edit(2, 2, 1))).toEqual(
      bold(0, 3),
    )
  })

  it("keeps a code mark growing when the insert is strictly inside it", () => {
    expect(
      remapMarks(
        [{ from: 0, to: 4, code: true }],
        "abcd",
        "abXcd",
        edit(2, 2, 1),
      ),
    ).toEqual([{ from: 0, to: 5, code: true }])
  })
})

// ---------------------------------------------------------------------------
// 4. remapMarks fallback (no EditRange)
// ---------------------------------------------------------------------------

describe("remapMarks diff fallback", () => {
  it('handles the ambiguous "aa" -> "a"', () => {
    // Mark over both characters survives, shortened.
    expect(remapMarks([{ from: 0, to: 2, bold: true }], "aa", "a")).toEqual([
      { from: 0, to: 1, bold: true },
    ])
    // Mark over the second character alone collapses and is dropped.
    expect(
      remapMarks([{ from: 1, to: 2, bold: true }], "aa", "a"),
    ).toBeUndefined()
  })

  it("handles a plain append", () => {
    expect(
      remapMarks([{ from: 0, to: 5, bold: true }], "hello", "hello!"),
    ).toEqual([{ from: 0, to: 6, bold: true }])
  })

  it("handles a plain prepend", () => {
    expect(
      remapMarks([{ from: 0, to: 5, bold: true }], "hello", "Xhello"),
    ).toEqual([{ from: 1, to: 6, bold: true }])
  })

  it("keeps marks unchanged when the title did not change", () => {
    expect(
      remapMarks([{ from: 0, to: 5, bold: true }], "hello", "hello"),
    ).toEqual([{ from: 0, to: 5, bold: true }])
  })
})

// ---------------------------------------------------------------------------
// 5. applyMark
// ---------------------------------------------------------------------------

describe("applyMark", () => {
  it("marks a bare range", () => {
    expect(applyMark(undefined, 0, 5, { bold: true })).toEqual([
      { from: 0, to: 5, bold: true },
    ])
  })

  it("toggling twice returns the original set", () => {
    const original: TitleMark[] = [{ from: 6, to: 11, italic: true }]
    const on = applyMark(original, 0, 5, { bold: true })
    expect(on).toEqual([
      { from: 0, to: 5, bold: true },
      { from: 6, to: 11, italic: true },
    ])
    const off = applyMark(on, 0, 5, { bold: undefined })
    expect(off).toEqual(original)
    expect(toSegments("hello world", off)).toEqual(
      toSegments("hello world", original),
    )
  })

  it("toggling off over a wider range also clears what was already marked", () => {
    // Not a round trip, and correctly so: removing bold over [2, 8) must also
    // remove the part of the pre-existing [0, 5) mark that falls inside it.
    const original: TitleMark[] = [{ from: 0, to: 5, bold: true }]
    const on = applyMark(original, 2, 8, { bold: true })
    expect(on).toEqual([{ from: 0, to: 8, bold: true }])
    expect(applyMark(on, 2, 8, { bold: undefined })).toEqual([
      { from: 0, to: 2, bold: true },
    ])
  })

  it("toggling a whole-title mark on and off returns to nothing", () => {
    const on = applyMark(undefined, 0, 5, { bold: true })
    expect(applyMark(on, 0, 5, { bold: undefined })).toEqual([])
  })

  it("an explicit undefined removes only that attribute", () => {
    const marks: TitleMark[] = [{ from: 0, to: 4, bold: true, italic: true }]
    expect(applyMark(marks, 0, 4, { bold: undefined })).toEqual([
      { from: 0, to: 4, italic: true },
    ])
  })

  it("an explicit false is kept, as an override of a row-level style", () => {
    expect(applyMark(undefined, 0, 4, { bold: false })).toEqual([
      { from: 0, to: 4, bold: false },
    ])
  })

  it("splits a mark when patching its middle", () => {
    const marks: TitleMark[] = [{ from: 0, to: 9, bold: true }]
    expect(applyMark(marks, 3, 6, { bold: undefined })).toEqual([
      { from: 0, to: 3, bold: true },
      { from: 6, to: 9, bold: true },
    ])
  })

  it("coalesces the result when neighbours end up equal", () => {
    const marks: TitleMark[] = [
      { from: 0, to: 3, bold: true },
      { from: 5, to: 9, bold: true },
    ]
    expect(applyMark(marks, 3, 5, { bold: true })).toEqual([
      { from: 0, to: 9, bold: true },
    ])
  })

  it("is a no-op for a collapsed range", () => {
    const marks: TitleMark[] = [{ from: 0, to: 3, bold: true }]
    expect(applyMark(marks, 2, 2, { italic: true })).toEqual(marks)
  })
})

// ---------------------------------------------------------------------------
// queryRange (supports the toggle semantics used above)
// ---------------------------------------------------------------------------

describe("queryRange", () => {
  const marks: TitleMark[] = [
    { from: 0, to: 5, bold: true, italic: true },
    { from: 5, to: 11, bold: true },
  ]

  it("returns only the attributes shared by the whole range", () => {
    expect(queryRange(marks, 0, 11)).toEqual({ bold: true })
    expect(queryRange(marks, 0, 5)).toEqual({ bold: true, italic: true })
  })

  it("returns nothing for an unmarked range", () => {
    expect(queryRange(marks, 11, 20)).toEqual({})
    expect(queryRange(undefined, 0, 4)).toEqual({})
  })

  it("uses the inclusive-end tie-break for a collapsed range", () => {
    expect(queryRange(marks, 3, 3)).toEqual({ bold: true, italic: true })
    expect(queryRange(marks, 0, 0)).toEqual({}) // exclusive start
    expect(queryRange(marks, 5, 5)).toEqual({ bold: true, italic: true })
  })
})

// ---------------------------------------------------------------------------
// 6. normalize as a trust boundary
// ---------------------------------------------------------------------------

describe("normalize", () => {
  it("rejects a color outside COLOR_PALETTE", () => {
    const marks: TitleMark[] = [
      { from: 0, to: 4, color: "url(https://evil.example/x)", bold: true },
    ]
    expect(normalize(marks, 10)).toEqual([{ from: 0, to: 4, bold: true }])
    expect(warn).toHaveBeenCalled()
  })

  it("rejects a backgroundColor outside COLOR_PALETTE and drops the empty mark", () => {
    const marks: TitleMark[] = [{ from: 0, to: 4, backgroundColor: "#ff0000" }]
    expect(normalize(marks, 10)).toBeUndefined()
  })

  it("keeps a color that is in COLOR_PALETTE", () => {
    const marks: TitleMark[] = [{ from: 0, to: 4, color: BLUE }]
    expect(normalize(marks, 10)).toEqual([{ from: 0, to: 4, color: BLUE }])
    expect(warn).not.toHaveBeenCalled()
  })

  it("rejects a fontFamily outside FONT_FAMILIES", () => {
    const marks: TitleMark[] = [
      { from: 0, to: 4, fontFamily: "Comic Sans MS", italic: true },
    ]
    expect(normalize(marks, 10)).toEqual([{ from: 0, to: 4, italic: true }])
  })

  it("keeps a fontFamily that is a key of FONT_FAMILIES", () => {
    const marks: TitleMark[] = [{ from: 0, to: 4, fontFamily: "mono" }]
    expect(normalize(marks, 10)).toEqual([
      { from: 0, to: 4, fontFamily: "mono" },
    ])
  })

  it("rejects a non-boolean where a boolean belongs", () => {
    const marks = [
      { from: 0, to: 4, bold: "yes", italic: true },
    ] as unknown as TitleMark[]
    expect(normalize(marks, 10)).toEqual([{ from: 0, to: 4, italic: true }])
  })

  it("clamps to the title, drops inverted and empty ranges, and logs", () => {
    const marks: TitleMark[] = [
      { from: -3, to: 40, bold: true },
      { from: 7, to: 2, italic: true },
      { from: 2, to: 2, code: true },
    ]
    expect(normalize(marks, 5)).toEqual([{ from: 0, to: 5, bold: true }])
    expect(warn).toHaveBeenCalled()
  })

  it("merges equal neighbours and sorts by (from, to)", () => {
    const marks: TitleMark[] = [
      { from: 4, to: 8, bold: true },
      { from: 0, to: 4, bold: true },
      { from: 2, to: 6, italic: true },
    ]
    expect(normalize(marks, 10)).toEqual([
      { from: 0, to: 8, bold: true },
      { from: 2, to: 6, italic: true },
    ])
  })

  it("returns undefined for an empty or all-invalid set", () => {
    expect(normalize(undefined, 5)).toBeUndefined()
    expect(normalize([], 5)).toBeUndefined()
    expect(normalize([{ from: 0, to: 3 } as TitleMark], 5)).toBeUndefined()
  })

  it("does not merge equal runs when that would change what renders", () => {
    // The two bold runs touch, but merging them moves the survivor's sort
    // position ahead of the un-bold run, which would flip who wins over
    // [4, 8). normalize must not change the rendering of a subtree just
    // because it was pasted or imported.
    const marks: TitleMark[] = [
      { from: 0, to: 4, bold: true },
      { from: 4, to: 13, bold: true },
      { from: 2, to: 8, bold: false },
    ]
    const title = "one two three"
    expect(toSegments(title, normalize(marks, title.length))).toEqual(
      toSegments(title, marks),
    )
  })

  it("merges equal runs when no conflicting mark overlaps them", () => {
    // Same shape, but the third mark sets a different key, so nothing about
    // the merged run's new sort position can change a winner.
    const marks: TitleMark[] = [
      { from: 0, to: 4, bold: true },
      { from: 4, to: 13, bold: true },
      { from: 2, to: 8, italic: true },
    ]
    expect(normalize(marks, 13)).toEqual([
      { from: 0, to: 13, bold: true },
      { from: 2, to: 8, italic: true },
    ])
  })

  it("resolves two marks over the same range independently of array order", () => {
    const red: TitleMark = { from: 0, to: 5, color: COLOR_PALETTE[4] as string }
    const blue: TitleMark = { from: 0, to: 5, color: BLUE }
    expect(normalize([red, blue], 5)).toEqual(normalize([blue, red], 5))
    expect(toSegments("abcde", [red, blue])).toEqual(
      toSegments("abcde", [blue, red]),
    )
    expect(queryRange([red, blue], 0, 5)).toEqual(queryRange([blue, red], 0, 5))
  })
})

// ---------------------------------------------------------------------------
// Foreign input: `titleMarks` off a JSON.parse can be any shape at all
// ---------------------------------------------------------------------------

describe("non-array marks", () => {
  // Zip import runs inside a Y.Doc transaction and the clipboard parser
  // swallows exceptions whole, so a throw here costs an outline or a paste.
  const shapes = [
    { 0: { from: 0, to: 1, bold: true } },
    5,
    true,
    "abc",
    { length: 2 },
    null,
  ] as unknown as (TitleMark[] | undefined)[]

  it("is treated as no marks by every entry point", () => {
    for (const marks of shapes) {
      expect(normalize(marks, 5)).toBeUndefined()
      expect(toSegments("abc", marks)).toEqual([{ insert: "abc" }])
      expect(queryRange(marks, 0, 1)).toEqual({})
      expect(remapMarks(marks, "ab", "abc")).toBeUndefined()
      expect(applyMark(marks, 0, 1, { bold: true })).toEqual([
        { from: 0, to: 1, bold: true },
      ])
    }
  })
})

// ---------------------------------------------------------------------------
// 7. Surrogate pairs
// ---------------------------------------------------------------------------

describe("surrogate pairs", () => {
  const emoji = "👍" // one code point, two UTF-16 units
  const title = `a${emoji}b` // indices: a=0, emoji=1..3, b=3

  it("does not split a pair when a mark boundary falls inside one", () => {
    // Mark ends mid-emoji: snapping outward keeps the pair whole.
    const segments = toSegments(title, [{ from: 0, to: 2, bold: true }])
    expect(segments.map((s) => s.insert).join("")).toBe(title)
    for (const segment of segments) {
      expect(segment.insert).not.toMatch(/[\uD800-\uDBFF]$/)
      expect(segment.insert).not.toMatch(/^[\uDC00-\uDFFF]/)
    }
    expect(segments).toEqual([
      { insert: `a${emoji}`, attributes: { bold: true } },
      { insert: "b" },
    ])
  })

  it("does not delete a mark applied to a single emoji", () => {
    const segments = toSegments(title, [{ from: 1, to: 3, bold: true }])
    expect(segments).toEqual([
      { insert: "a" },
      { insert: emoji, attributes: { bold: true } },
      { insert: "b" },
    ])
  })

  it("keeps a single-emoji mark alive when its start falls inside the pair", () => {
    // from=2 is inside the pair: snapping down to 1 keeps from < to.
    const segments = toSegments(title, [{ from: 2, to: 3, bold: true }])
    expect(segments.map((s) => s.insert).join("")).toBe(title)
    expect(segments.some((s) => s.attributes?.bold === true)).toBe(true)
    expect(segments).toEqual([
      { insert: "a" },
      { insert: emoji, attributes: { bold: true } },
      { insert: "b" },
    ])
  })

  it("round-trips an all-emoji title", () => {
    const many = "👍👎🎉"
    expect(joined(many, [{ from: 1, to: 5, italic: true }])).toBe(many)
  })

  it("normalize leaves a single-emoji mark intact", () => {
    expect(normalize([{ from: 1, to: 3, bold: true }], title.length)).toEqual([
      { from: 1, to: 3, bold: true },
    ])
  })
})

// ---------------------------------------------------------------------------
// effectiveAttributes — the row style and the range marks read as one stack.
//
// Both format surfaces (Cmd+B in outlineKeyboard, the panel in OutlineView)
// have to agree on what a range currently looks like, or the same intent
// produces two different writes.
// ---------------------------------------------------------------------------

describe("effectiveAttributes", () => {
  it("reports a range inside a bold row as bold with no mark present", () => {
    expect(effectiveAttributes({ bold: true }, {})).toEqual({ bold: true })
  })

  it("lets an explicit false mark override a bold row", () => {
    expect(effectiveAttributes({ bold: true }, { bold: false })).toEqual({
      bold: false,
    })
  })

  it("lets a mark add what the row does not have", () => {
    expect(effectiveAttributes({ bold: true }, { italic: true })).toEqual({
      bold: true,
      italic: true,
    })
  })

  it("does not carry icon or iconColor across", () => {
    expect(
      effectiveAttributes({ icon: "star", iconColor: BLUE, bold: true }, {}),
    ).toEqual({ bold: true })
  })

  it("passes code and fontFamily through from the mark layer only", () => {
    // NodeStyle has neither field, so the row can never contribute them.
    expect(effectiveAttributes({}, { code: true, fontFamily: "mono" })).toEqual(
      { code: true, fontFamily: "mono" },
    )
  })

  it("handles a missing style and missing marks", () => {
    expect(effectiveAttributes(undefined, undefined)).toEqual({})
  })

  it("makes a toggle over a bold row turn the selection off, not on", () => {
    // The regression this exists for: reading queryRange alone returns {},
    // so the toggle would write `bold: true` over already-bold text.
    const row = { bold: true }
    const marks: TitleMark[] = []
    const current = effectiveAttributes(row, queryRange(marks, 0, 4))
    expect(current.bold).toBe(true)
    const next = current.bold === true ? false : true
    expect(applyMark(marks, 0, 4, { bold: next })).toEqual([
      { bold: false, from: 0, to: 4 },
    ])
  })
})

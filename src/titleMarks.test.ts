import { describe, it, expect, vi, beforeEach } from "vitest"
import { toSegments, normalize, effectiveAttributes } from "./titleMarks"
import type { TitleMark } from "./types"
import { COLOR_PALETTE, PRESETS } from "./utils/palette"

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
// 3. normalize as a trust boundary
// ---------------------------------------------------------------------------

describe("normalize", () => {
  it("rejects a color outside ALLOWED_COLORS", () => {
    const marks: TitleMark[] = [
      { from: 0, to: 4, color: "url(https://evil.example/x)", bold: true },
    ]
    expect(normalize(marks, 10)).toEqual([{ from: 0, to: 4, bold: true }])
    expect(warn).toHaveBeenCalled()
  })

  it("rejects a backgroundColor outside ALLOWED_COLORS and drops the empty mark", () => {
    const marks: TitleMark[] = [{ from: 0, to: 4, backgroundColor: "#ff0000" }]
    expect(normalize(marks, 10)).toBeUndefined()
  })

  it("keeps a color that is in COLOR_PALETTE", () => {
    const marks: TitleMark[] = [{ from: 0, to: 4, color: BLUE }]
    expect(normalize(marks, 10)).toEqual([{ from: 0, to: 4, color: BLUE }])
    expect(warn).not.toHaveBeenCalled()
  })

  // The whitelist is ALLOWED_COLORS, not COLOR_PALETTE: a preset's
  // `var(--preset-*)` tokens are legal on a range but are deliberately not
  // swatches. Building the set from COLOR_PALETTE silently deleted the colour
  // off every preset applied to a selection.
  it("keeps preset colours, which are not COLOR_PALETTE members", () => {
    for (const preset of PRESETS) {
      const marks: TitleMark[] = [
        {
          from: 0,
          to: 4,
          color: preset.color,
          backgroundColor: preset.backgroundColor,
        },
      ]
      expect(normalize(marks, 10)).toEqual(marks)
    }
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
    }
  })
})

// ---------------------------------------------------------------------------
// 4. Surrogate pairs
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

  it("reports an unmarked range inside a bold row as bold", () => {
    // The regression this exists for: reading the mark layer alone returns
    // {}, so a toggle would write `bold: true` over already-bold text and
    // nothing would visibly change. This is the read half of that guard —
    // the write half is toggleTitleMark, pinned in titleCommands.test.ts
    // ("writes the explicit negation when the row style is what makes it
    // bold"), which is where the toggle decision moved with ProseMirror.
    expect(effectiveAttributes({ bold: true }, {}).bold).toBe(true)
  })
})

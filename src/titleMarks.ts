// Mark algebra for outline titles.
//
// A title is a plain string; formatting lives beside it as a list of
// TitleMark ranges over UTF-16 code units, half-open [from, to). Nothing in
// here touches Yjs or React — it is pure, so it is the one place where the
// tricky cases (overlaps, surrogate pairs, position remapping after an edit)
// are decided.
//
// Precedence rule: marks are ordered by (from, to) and the *later* mark in
// that order wins an attribute conflict. Ordering by `from` alone would leave
// the winner up to array order, which sync can reshuffle between reloads.

import type { MarkAttributes, NodeStyle, Segment, TitleMark } from "./types"
import { COLOR_PALETTE } from "./utils/palette"
import { isFontFamilyKey } from "./utils/fonts"

/** The text an edit replaced: [from, to) of the old title became `insertedLength` units. */
export interface EditRange {
  from: number
  to: number
  insertedLength: number
}

const BOOLEAN_KEYS = ["bold", "italic", "strikethrough", "code"] as const
const COLOR_KEYS = ["color", "backgroundColor"] as const
const ATTRIBUTE_KEYS = [...BOOLEAN_KEYS, ...COLOR_KEYS, "fontFamily"] as const

export type AttributeKey = (typeof ATTRIBUTE_KEYS)[number]

const COLOR_SET = new Set<string>(COLOR_PALETTE)

// --- Small attribute helpers -----------------------------------------------

function attributesOf(mark: MarkAttributes): MarkAttributes {
  const out: MarkAttributes = {}
  for (const key of ATTRIBUTE_KEYS) {
    const value = mark[key]
    if (value !== undefined) assign(out, key, value)
  }
  return out
}

function assign(
  target: MarkAttributes,
  key: AttributeKey,
  value: string | boolean,
): void {
  const record = target as Record<string, unknown>
  record[key] = value
}

function isEmpty(attributes: MarkAttributes): boolean {
  for (const key of ATTRIBUTE_KEYS) {
    if (attributes[key] !== undefined) return false
  }
  return true
}

function attributesEqual(a: MarkAttributes, b: MarkAttributes): boolean {
  for (const key of ATTRIBUTE_KEYS) {
    if (a[key] !== b[key]) return false
  }
  return true
}

// True when both marks set the same key to different values — the only case
// where their relative order changes what renders.
function conflicts(a: MarkAttributes, b: MarkAttributes): boolean {
  for (const key of ATTRIBUTE_KEYS) {
    const left = a[key]
    const right = b[key]
    if (left !== undefined && right !== undefined && left !== right) return true
  }
  return false
}

/**
 * Whether folding `next` into `open` (equal attributes, touching or
 * overlapping ranges) leaves the rendered result unchanged.
 *
 * It does not always. The merged mark keeps `open`'s start, so it sorts
 * *earlier* than `next` did, and precedence is "later in (from, to) order
 * wins" — a third mark that overlaps and sets one of the same keys to a
 * different value would flip from loser to winner over part of the range.
 * normalize() runs on every clipboard paste and zip import, so that would mean
 * a subtree rendering differently at the destination than at the source.
 */
function mergeIsSafe(
  all: TitleMark[],
  open: TitleMark,
  next: TitleMark,
): boolean {
  const to = Math.max(open.to, next.to)
  for (const other of all) {
    if (other === open || other === next) continue
    if (other.to <= open.from || other.from >= to) continue
    if (conflicts(other, open)) return false
  }
  return true
}

function mergeInto(target: MarkAttributes, source: MarkAttributes): void {
  for (const key of ATTRIBUTE_KEYS) {
    const value = source[key]
    if (value !== undefined) assign(target, key, value)
  }
}

function bound(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null
  return Math.trunc(value)
}

function byPosition(a: TitleMark, b: TitleMark): number {
  if (a.from !== b.from) return a.from - b.from
  if (a.to !== b.to) return a.to - b.to
  // Total order, not just (from, to): two marks over the *same* range would
  // otherwise be left in array order by the stable sort, so two peers holding
  // the same pair in different order would render different colours. Which
  // signature wins is arbitrary — that it is the same everywhere is not.
  const sa = attributeSignature(a)
  const sb = attributeSignature(b)
  return sa < sb ? 1 : sa > sb ? -1 : 0
}

// Values reaching the exported functions can come from JSON.parse of a foreign
// clipboard payload or a hand-edited zip, where `titleMarks` may be any shape
// at all. A non-array is not iterable, so a bare `for…of` would throw — and
// zip import runs inside a Y.Doc transaction, where throwing leaves a
// half-written outline. Anything that is not an array means "no marks".
function markList(marks: TitleMark[] | undefined): TitleMark[] {
  return Array.isArray(marks) ? marks : []
}

// Stable key for "these two marks carry the same attributes".
function attributeSignature(mark: MarkAttributes): string {
  return ATTRIBUTE_KEYS.map((key) => `${key}=${String(mark[key])}`).join("|")
}

// Marks made safe to reason about: attributes only, inverted/empty dropped,
// ordered by (from, to). No title length is known here, so no clamping and
// no logging — normalize() is the reporting path.
function prepareMarks(marks: TitleMark[] | undefined): TitleMark[] {
  const out: TitleMark[] = []
  for (const mark of markList(marks)) {
    if (!mark || typeof mark !== "object") continue
    const from = bound(mark.from)
    const to = bound(mark.to)
    if (from === null || to === null || from >= to) continue
    const attributes = attributesOf(mark)
    if (isEmpty(attributes)) continue
    out.push({ ...attributes, from, to })
  }
  return out.sort(byPosition)
}

// --- Boundary sweep ---------------------------------------------------------

interface Span {
  from: number
  to: number
  attributes: MarkAttributes
}

// Tiles [start, end) with spans of uniform attributes, gaps included.
// `marks` must already be sorted by (from, to) — later wins.
function buildSpans(
  marks: TitleMark[],
  start: number,
  end: number,
  extra: number[] = [],
): Span[] {
  if (end <= start) return []
  const boundaries = new Set<number>([start, end])
  for (const value of extra) {
    if (value > start && value < end) boundaries.add(value)
  }
  for (const mark of marks) {
    if (mark.from > start && mark.from < end) boundaries.add(mark.from)
    if (mark.to > start && mark.to < end) boundaries.add(mark.to)
  }
  const sorted = Array.from(boundaries).sort((a, b) => a - b)
  const spans: Span[] = []
  for (let i = 0; i < sorted.length - 1; i++) {
    const from = sorted[i]
    const to = sorted[i + 1]
    if (from === undefined || to === undefined || from >= to) continue
    const attributes: MarkAttributes = {}
    for (const mark of marks) {
      if (mark.from <= from && mark.to >= to) mergeInto(attributes, mark)
    }
    spans.push({ from, to, attributes })
  }
  return spans
}

// --- Surrogate pairs --------------------------------------------------------

function isHighSurrogate(code: number | undefined): boolean {
  return code !== undefined && code >= 0xd800 && code <= 0xdbff
}

function isLowSurrogate(code: number | undefined): boolean {
  return code !== undefined && code >= 0xdc00 && code <= 0xdfff
}

// True when index `i` falls between the two halves of a surrogate pair.
function splitsPair(title: string, i: number): boolean {
  if (i <= 0 || i >= title.length) return false
  return (
    isHighSurrogate(title.charCodeAt(i - 1)) &&
    isLowSurrogate(title.charCodeAt(i))
  )
}

// Boundaries snap *outward* — `from` down, `to` up. Snapping inward can make
// from >= to and silently delete a mark applied to a single emoji.
function snapDown(title: string, i: number): number {
  return splitsPair(title, i) ? i - 1 : i
}

function snapUp(title: string, i: number): number {
  return splitsPair(title, i) ? i + 1 : i
}

// --- Public API -------------------------------------------------------------

/**
 * Cuts `title` into runs of uniform attributes. `join("")` of the segments
 * always reproduces `title` exactly. Adjacent runs with deep-equal attributes
 * are coalesced, and the `attributes` key is omitted entirely when empty —
 * both are load-bearing for any downstream serializer.
 */
export function toSegments(title: string, marks?: TitleMark[]): Segment[] {
  const len = title.length
  if (len === 0) return []

  const prepared: TitleMark[] = []
  for (const mark of markList(marks)) {
    if (!mark || typeof mark !== "object") continue
    const rawFrom = bound(mark.from)
    const rawTo = bound(mark.to)
    if (rawFrom === null || rawTo === null) continue
    const from = snapDown(title, Math.min(Math.max(rawFrom, 0), len))
    const to = snapUp(title, Math.min(Math.max(rawTo, 0), len))
    if (from >= to) continue
    const attributes = attributesOf(mark)
    if (isEmpty(attributes)) continue
    prepared.push({ ...attributes, from, to })
  }
  prepared.sort(byPosition)

  const segments: Segment[] = []
  for (const span of buildSpans(prepared, 0, len)) {
    const insert = title.slice(span.from, span.to)
    if (insert === "") continue
    const previous = segments[segments.length - 1]
    if (
      previous &&
      attributesEqual(previous.attributes ?? {}, span.attributes)
    ) {
      previous.insert += insert
      continue
    }
    segments.push(
      isEmpty(span.attributes)
        ? { insert }
        : { insert, attributes: span.attributes },
    )
  }
  return segments
}

/**
 * Applies `patch` over [from, to). A key set to `undefined` in the patch
 * *removes* that attribute, which is how a toggle turns formatting off.
 * Overlaps in the input are flattened; the result is sorted and coalesced.
 */
export function applyMark(
  marks: TitleMark[] | undefined,
  from: number,
  to: number,
  patch: Partial<MarkAttributes>,
): TitleMark[] {
  const prepared = prepareMarks(marks)
  if (!(from < to)) return prepared

  let end = to
  for (const mark of prepared) end = Math.max(end, mark.to)

  const out: TitleMark[] = []
  for (const span of buildSpans(prepared, 0, end, [from, to])) {
    const attributes = { ...span.attributes }
    if (span.from >= from && span.to <= to) {
      for (const key of Object.keys(patch) as AttributeKey[]) {
        if (!ATTRIBUTE_KEYS.includes(key)) continue
        const value = patch[key]
        if (value === undefined) delete attributes[key]
        else assign(attributes, key, value)
      }
    }
    if (isEmpty(attributes)) continue
    const previous = out[out.length - 1]
    if (
      previous &&
      previous.to === span.from &&
      attributesEqual(attributesOf(previous), attributes)
    ) {
      previous.to = span.to
      continue
    }
    out.push({ ...attributes, from: span.from, to: span.to })
  }
  return out
}

/**
 * Attributes shared by the whole range — what a toggle inspects and what
 * lights the format buttons up. A collapsed range reports the attributes of
 * the mark spanning the caret, inclusive-end and exclusive-start, matching
 * how remapMarks grows a mark when you type at its trailing edge.
 */
export function queryRange(
  marks: TitleMark[] | undefined,
  from: number,
  to: number,
): MarkAttributes {
  const prepared = prepareMarks(marks)
  if (prepared.length === 0) return {}

  if (from === to) {
    const result: MarkAttributes = {}
    for (const mark of prepared) {
      if (mark.from < from && mark.to >= from) mergeInto(result, mark)
    }
    return result
  }

  const lo = Math.min(from, to)
  const hi = Math.max(from, to)
  const spans = buildSpans(prepared, lo, hi)
  const first = spans[0]
  if (!first) return {}
  const common = { ...first.attributes }
  for (const span of spans.slice(1)) {
    for (const key of ATTRIBUTE_KEYS) {
      if (common[key] !== undefined && span.attributes[key] !== common[key]) {
        delete common[key]
      }
    }
  }
  return common
}

/**
 * The row's `NodeStyle` seen as a mark layer, with `marks` stacked on top.
 * A range inside a bold row *is* bold even with no mark saying so, so both
 * the button state and the toggle decision have to read the two layers
 * together — otherwise clicking B over a bold row writes `bold: true` and
 * nothing visibly happens. An explicit `false` in a mark wins, which is the
 * whole reason MarkAttributes is `boolean` rather than `true`.
 *
 * `icon`/`iconColor` are row-only and deliberately not carried across.
 */
export function effectiveAttributes(
  style: NodeStyle | undefined,
  marks: MarkAttributes | undefined,
): MarkAttributes {
  const base: MarkAttributes = {}
  if (style) {
    for (const key of ATTRIBUTE_KEYS) {
      if (key === "code" || key === "fontFamily") continue
      const value = style[key]
      if (value !== undefined) assign(base, key, value)
    }
  }
  if (marks) mergeInto(base, marks)
  return base
}

// Resolves an edit into (start, removed, inserted). Returns null when the
// supplied range cannot account for the length change — a stale beforeinput
// record, in which case the caller falls back to diffing.
function fromEditRange(
  edit: EditRange,
  oldLength: number,
  newLength: number,
): { q: number; removed: number; inserted: number } | null {
  const rawFrom = bound(edit.from)
  const rawTo = bound(edit.to)
  const rawInserted = bound(edit.insertedLength)
  if (rawFrom === null || rawTo === null || rawInserted === null) return null
  const q = Math.min(Math.max(rawFrom, 0), oldLength)
  const removed = Math.min(Math.max(rawTo, q), oldLength) - q
  const inserted = Math.max(rawInserted, 0)
  if (oldLength - removed + inserted !== newLength) return null
  return { q, removed, inserted }
}

// Prefix-then-suffix diff. Ambiguous for repeated text ("aa" → "a" cannot say
// which "a" went), so it is the fallback, never the normal path.
function diffEdit(
  oldTitle: string,
  newTitle: string,
): { q: number; removed: number; inserted: number } {
  const oldLength = oldTitle.length
  const newLength = newTitle.length
  const maxCommon = Math.min(oldLength, newLength)
  let p = 0
  while (p < maxCommon && oldTitle[p] === newTitle[p]) p++
  let rawSuffix = 0
  while (
    rawSuffix < maxCommon &&
    oldTitle[oldLength - 1 - rawSuffix] === newTitle[newLength - 1 - rawSuffix]
  ) {
    rawSuffix++
  }
  const s = Math.min(rawSuffix, maxCommon - p)
  return { q: p, removed: oldLength - p - s, inserted: newLength - p - s }
}

/**
 * Moves marks from `oldTitle`'s coordinates into `newTitle`'s. Both endpoints
 * go through one position map:
 *
 *     x' = x < q ? x : (x >= q + removed ? x + delta : q)
 *
 * which is inclusive-end and exclusive-start in a single expression: typing at
 * a mark's trailing edge extends it, typing at its leading edge does not, and
 * an interior position collapses to `q`, so text that replaced a mark's
 * interior does not inherit it.
 *
 * `code` is the one exception, and its trailing edge is exclusive. Nothing is
 * styled inside the <input>, so a code span that swallowed the next keystroke
 * would give no feedback and there would be no way to type out of it — and the
 * backtick shortcut leaves the caret at exactly that boundary.
 */
export function remapMarks(
  marks: TitleMark[] | undefined,
  oldTitle: string,
  newTitle: string,
  edit?: EditRange,
): TitleMark[] | undefined {
  const prepared = prepareMarks(marks)
  if (prepared.length === 0) return undefined
  if (oldTitle === newTitle) return normalize(prepared, newTitle.length)

  const resolved =
    (edit ? fromEditRange(edit, oldTitle.length, newTitle.length) : null) ??
    diffEdit(oldTitle, newTitle)
  const { q, removed, inserted } = resolved
  const delta = inserted - removed
  const end = q + removed
  const mapStart = (x: number): number => (x < q ? x : x >= end ? x + delta : q)
  // Same map, except that a trailing edge sitting exactly on the end of the
  // replaced range stays put instead of growing over what was inserted.
  const mapEnd = (x: number, inclusive: boolean): number =>
    x < q ? x : x > end || (inclusive && x === end) ? x + delta : q

  const moved: TitleMark[] = []
  for (const mark of prepared) {
    const from = mapStart(mark.from)
    const to = mapEnd(mark.to, mark.code !== true)
    if (from >= to) continue
    moved.push({ ...attributesOf(mark), from, to })
  }
  return normalize(moved, newTitle.length)
}

/**
 * Trust boundary. Marks arrive here from JSON.parse of a foreign clipboard
 * payload and from zip import, so every value is re-checked: colors must be
 * members of COLOR_PALETTE and fontFamily a key of FONT_FAMILIES, booleans
 * must be booleans. Ranges are clamped to the title, inverted and empty marks
 * are dropped, equal neighbours merged, and the result sorted by (from, to).
 * Anything actually rejected or clamped is logged, because a silent clamp
 * would let a bad mark sync forever with no trace.
 */
export function normalize(
  marks: TitleMark[] | undefined,
  titleLength: number,
): TitleMark[] | undefined {
  const incoming = markList(marks)
  if (incoming.length === 0) return undefined
  const limit = Math.max(0, bound(titleLength) ?? 0)
  const rejected: string[] = []
  const kept: TitleMark[] = []

  for (const mark of incoming) {
    if (!mark || typeof mark !== "object") {
      rejected.push("non-object mark")
      continue
    }
    const attributes: MarkAttributes = {}
    for (const key of ATTRIBUTE_KEYS) {
      const value = mark[key]
      if (value === undefined) continue
      if (BOOLEAN_KEYS.includes(key as (typeof BOOLEAN_KEYS)[number])) {
        if (typeof value === "boolean") assign(attributes, key, value)
        else rejected.push(`${key}=${String(value)} (not a boolean)`)
      } else if (COLOR_KEYS.includes(key as (typeof COLOR_KEYS)[number])) {
        if (typeof value === "string" && COLOR_SET.has(value)) {
          assign(attributes, key, value)
        } else {
          rejected.push(`${key}=${String(value)} (not in COLOR_PALETTE)`)
        }
      } else if (isFontFamilyKey(value)) {
        assign(attributes, key, value)
      } else {
        rejected.push(`fontFamily=${String(value)} (not in FONT_FAMILIES)`)
      }
    }

    const rawFrom = bound(mark.from)
    const rawTo = bound(mark.to)
    if (rawFrom === null || rawTo === null) {
      rejected.push(
        `range ${String(mark.from)}..${String(mark.to)} (not numeric)`,
      )
      continue
    }
    const from = Math.min(Math.max(rawFrom, 0), limit)
    const to = Math.min(Math.max(rawTo, 0), limit)
    if (from !== rawFrom || to !== rawTo) {
      rejected.push(`range ${rawFrom}..${rawTo} clamped to ${from}..${to}`)
    }
    if (from >= to) {
      rejected.push(`range ${from}..${to} (empty or inverted)`)
      continue
    }
    if (isEmpty(attributes)) {
      rejected.push(`range ${from}..${to} (no attributes left)`)
      continue
    }
    kept.push({ ...attributes, from, to })
  }

  kept.sort(byPosition)

  // Merge per attribute set, not just against the previous mark: sorting
  // interleaves marks, so two bold runs meeting at an index can have an
  // italic run sorted between them.
  const buckets = new Map<string, TitleMark[]>()
  for (const mark of kept) {
    const key = attributeSignature(mark)
    const list = buckets.get(key)
    if (list) list.push(mark)
    else buckets.set(key, [mark])
  }
  const merged: TitleMark[] = []
  for (const list of buckets.values()) {
    let open: TitleMark | undefined
    for (const mark of list) {
      if (open && mark.from <= open.to && mergeIsSafe(kept, open, mark)) {
        open.to = Math.max(open.to, mark.to)
        continue
      }
      open = mark
      merged.push(open)
    }
  }
  merged.sort(byPosition)

  if (rejected.length > 0) {
    console.warn("titleMarks.normalize dropped invalid marks:", rejected)
  }
  return merged.length > 0 ? merged : undefined
}

// Titles as CRDT text.
//
// A title used to be a string on the node record, so two people editing one
// row was last-writer-wins and one of them lost their sentence. It now lives in
// its own `Y.XmlFragment`, in a sibling map keyed by node id:
//
//     outlineDoc.getMap<NodeYRecord>("nodes")      structure + NodeStyle
//     outlineDoc.getMap<Y.XmlFragment>("titles")   nodeId -> fragment
//
// A sibling map, not a field on the record, because **a Y type nested inside a
// plain-object Y.Map value is silently stored as `""`** — the record is a plain
// object, so the fragment cannot live in it.
//
// The stored shape is always, without exception:
//
//     fragment -> one <title> Y.XmlElement -> one Y.XmlText
//
// and it is created by `ensureTitleFragment`, never by ProseMirror. PROVEN: if
// PM creates the `<title>`, two peers typing into the same new row each create
// one, the merge throws `RangeError` out of `Y.applyUpdate` (i.e. out of the
// sync path), and the next keystroke deletes the other peer's title. With
// pre-creation both peers converge on one element and the text merges.

import * as Y from "yjs"
import type { MarkAttributes, Segment, TitleMark } from "./types"
import { normalize, toSegments } from "./titleMarks"
import { ALLOWED_COLORS } from "./utils/palette"
import { isFontFamilyKey } from "./utils/fonts"
import {
  NEGATED_MARKS,
  TITLE_MARK_NAMES,
  TITLE_NODE,
  VALUE_MARKS,
  type NegatableKey,
} from "./titleSchema"

const COLOR_SET = new Set<string>(ALLOWED_COLORS)
const MARK_NAME_SET = new Set(TITLE_MARK_NAMES)
const VALUE_MARK_SET = new Set<string>(VALUE_MARKS)
const NEGATED_TO_KEY = new Map<string, NegatableKey>(
  Object.entries(NEGATED_MARKS).map(([key, negated]) => [
    negated,
    key as NegatableKey,
  ]),
)

// A Y.XmlText delta run. `insert` is a string for text and an object for an
// embed, which nothing in a title should ever contain.
interface DeltaRun {
  insert: unknown
  attributes?: Record<string, unknown>
}

export function getTitlesMap(doc: Y.Doc): Y.Map<Y.XmlFragment> {
  return doc.getMap<Y.XmlFragment>("titles")
}

/** The `<title>` element's Y.XmlText, or undefined if the shape is incomplete. */
export function textOfFragment(
  fragment: Y.XmlFragment | undefined,
): Y.XmlText | undefined {
  if (!fragment || fragment.length === 0) return undefined
  const element = fragment.get(0)
  if (!(element instanceof Y.XmlElement) || element.length === 0) {
    return undefined
  }
  const text = element.get(0)
  return text instanceof Y.XmlText ? text : undefined
}

/** The `<title>` Y.XmlText for `id`, or undefined when there is no fragment. */
export function titleText(doc: Y.Doc, id: string): Y.XmlText | undefined {
  return textOfFragment(getTitlesMap(doc).get(id))
}

/**
 * Creates fragment + `<title>` + one empty `Y.XmlText` if absent, and returns
 * the **live** fragment read back out of the map.
 *
 * Returning the map-read object rather than the local one is not a nicety:
 * `ySyncPlugin` captures `fragment.doc` at construction, and a detached
 * fragment has `doc === null`, which is an immediate TypeError on mount.
 *
 * Call it inside the caller's transaction, from exactly two places —
 * `createNode` and the migration/import path. Never lazily from a mount: a
 * `titles.set` racing on two devices is whole-value LWW and loses one side's
 * text.
 */
export function ensureTitleFragment(doc: Y.Doc, id: string): Y.XmlFragment {
  const titles = getTitlesMap(doc)
  let fragment = titles.get(id)
  if (!fragment) {
    titles.set(id, new Y.XmlFragment())
    fragment = titles.get(id)!
  }
  if (fragment.length === 0) {
    const element = new Y.XmlElement(TITLE_NODE)
    element.insert(0, [new Y.XmlText()])
    fragment.insert(0, [element])
    return fragment
  }
  // Repair a `<title>` that somehow lost its text child. PM would otherwise
  // create one, which is the concurrent-creation hazard this function exists
  // to prevent.
  const element = fragment.get(0)
  if (element instanceof Y.XmlElement && element.length === 0) {
    element.insert(0, [new Y.XmlText()])
  }
  return fragment
}

/**
 * The title as plain text.
 *
 * `Y.XmlText.toString()` returns MARKUP — `"Ship the <strong>release</strong>"` —
 * so using it here would put tags into search, markdown export, breadcrumbs and
 * the drag ghost. The delta join is the only correct read.
 */
export function titleOf(doc: Y.Doc, id: string): string {
  return plainText(titleText(doc, id))
}

function plainText(text: Y.XmlText | undefined): string {
  if (!text) return ""
  let out = ""
  for (const run of text.toDelta() as DeltaRun[]) {
    if (typeof run.insert === "string") out += run.insert
  }
  return out
}

/**
 * What every consumer downstream of the Y.Doc actually wants: the title and
 * its marks, in exactly the shape `NodeRecord` (and therefore the clipboard,
 * the markdown exporter and the archive) already carries.
 *
 * Three states all mean `""`: fragment absent, `<title>` absent, `<title>`
 * present but empty. Deleting all the text leaves `<title></title>`, not an
 * empty fragment.
 */
export function titleProjection(fragment: Y.XmlFragment | undefined): {
  title: string
  titleMarks?: TitleMark[]
} {
  const text = textOfFragment(fragment)
  if (!text) return { title: "" }

  let title = ""
  const marks: TitleMark[] = []
  for (const run of text.toDelta() as DeltaRun[]) {
    if (typeof run.insert !== "string") continue
    const from = title.length
    title += run.insert
    const attributes = markAttributesOf(run.attributes)
    if (attributes) marks.push({ ...attributes, from, to: title.length })
  }

  // normalize coalesces the per-run marks back into ranges. Values were
  // already whitelisted above, so it has nothing to reject and stays quiet.
  const titleMarks = normalize(marks, title.length)
  return titleMarks ? { title, titleMarks } : { title }
}

/** Static render form for an inactive row: the title cut into uniform runs. */
export function titleSegments(doc: Y.Doc, id: string): Segment[] {
  const { title, titleMarks } = titleProjection(getTitlesMap(doc).get(id))
  return toSegments(title, titleMarks)
}

// --- delta <-> TitleMark ----------------------------------------------------

// y-prosemirror stores `attributes[markName] = mark.attrs`, so an
// attribute-less mark arrives as `{}` — never `true`. A value mark arrives as
// `{ value: "…" }`. Anything else in there is junk from an older build or a
// foreign writer and is dropped, not trusted.
function valueOf(raw: unknown): string | undefined {
  if (typeof raw === "string") return raw
  if (raw && typeof raw === "object" && "value" in raw) {
    const value = (raw as { value: unknown }).value
    if (typeof value === "string") return value
  }
  return undefined
}

function markAttributesOf(
  attributes: Record<string, unknown> | undefined,
): MarkAttributes | undefined {
  if (!attributes) return undefined
  const out: MarkAttributes = {}
  let any = false
  for (const [name, raw] of Object.entries(attributes)) {
    if (raw === null || raw === undefined) continue
    const negated = NEGATED_TO_KEY.get(name)
    if (negated) {
      out[negated] = false
      any = true
      continue
    }
    switch (name) {
      case "bold":
      case "italic":
      case "strikethrough":
      case "code":
        out[name] = true
        any = true
        break
      case "color":
      case "backgroundColor": {
        const value = valueOf(raw)
        if (value !== undefined && COLOR_SET.has(value)) {
          out[name] = value
          any = true
        }
        break
      }
      case "fontFamily": {
        const value = valueOf(raw)
        if (isFontFamilyKey(value)) {
          out.fontFamily = value
          any = true
        }
        break
      }
      default:
        break
    }
  }
  return any ? out : undefined
}

// The inverse. Each tri-state key nulls its counterpart, so applying two marks
// that disagree over the same range leaves the later one alone in the delta —
// matching normalize()'s "later in (from, to) order wins" precedence. Without
// the nulls a range could carry both `bold` and `notBold`, which the schema
// says is impossible and y-prosemirror would resolve arbitrarily.
function pmAttributesOf(mark: MarkAttributes): Record<string, object | null> {
  const attributes: Record<string, object | null> = {}
  for (const key of Object.keys(NEGATED_MARKS) as NegatableKey[]) {
    const value = mark[key]
    if (value === true) {
      attributes[key] = {}
      attributes[NEGATED_MARKS[key]] = null
    } else if (value === false) {
      attributes[key] = null
      attributes[NEGATED_MARKS[key]] = {}
    }
  }
  if (mark.code === true) attributes.code = {}
  else if (mark.code === false) attributes.code = null
  if (mark.color !== undefined) attributes.color = { value: mark.color }
  if (mark.backgroundColor !== undefined) {
    attributes.backgroundColor = { value: mark.backgroundColor }
  }
  if (mark.fontFamily !== undefined) {
    attributes.fontFamily = { value: mark.fontFamily }
  }
  return attributes
}

/**
 * Replaces the whole title and its marks. The path for the migration, the
 * archive importer and paste — everything that already knows the exact marks
 * that belong to the text.
 *
 * `normalize` runs FIRST and is not optional: it clamps every range to the
 * title length, and `Y.Text.format` PADS WITH NEWLINES past the end of the
 * text. `format(1, 99)` on a 3-character title produces a 100-character title
 * with 97 `\n` in it, forever, on every device.
 */
export function writeTitleFromMarks(
  doc: Y.Doc,
  id: string,
  title: string,
  marks: TitleMark[] | undefined,
): void {
  doc.transact(() => {
    const fragment = ensureTitleFragment(doc, id)
    const text = textOfFragment(fragment)
    if (!text) return
    if (text.length > 0) text.delete(0, text.length)
    if (title.length === 0) return
    text.insert(0, title)
    for (const mark of normalize(marks, title.length) ?? []) {
      text.format(mark.from, mark.to - mark.from, pmAttributesOf(mark))
    }
  })
}

/**
 * Drops every mark from the title, keeping the text. "Clear formatting" is a
 * shipped action and it reaches both layers — the row's NodeStyle and the
 * range marks — so this is the mark half of it.
 *
 * A zero-length title is skipped entirely: `format` on empty text is the
 * newline-padding trap again.
 */
export function clearTitleMarks(doc: Y.Doc, id: string): void {
  const text = titleText(doc, id)
  if (!text || text.length === 0) return
  const cleared = Object.fromEntries(TITLE_MARK_NAMES.map((n) => [n, null]))
  doc.transact(() => text.format(0, text.length, cleared))
}

// --- Sanitizer --------------------------------------------------------------

function isAllowedAttribute(name: string, raw: unknown): boolean {
  if (!MARK_NAME_SET.has(name)) return false
  if (!VALUE_MARK_SET.has(name)) return true
  const value = valueOf(raw)
  if (value === undefined) return false
  return name === "fontFamily" ? isFontFamilyKey(value) : COLOR_SET.has(value)
}

/**
 * Removes any delta attribute that is not a schema mark, or whose value is not
 * whitelisted, leaving the text untouched.
 *
 * This is not hygiene, it is a data-loss guard: `ySyncPlugin` DELETES the whole
 * `Y.XmlText` when it meets an attribute key with no matching schema mark. One
 * bad key from any route — an old build, a hand-edited archive, a future
 * rename — would silently empty that title on focus, on every device, forever.
 * Verified that `format(pos, len, { unknown: null })` drops the attribute and
 * preserves the text, and that the fragment then mounts cleanly.
 */
export function sanitizeTitleFragment(doc: Y.Doc, id: string): void {
  const text = titleText(doc, id)
  if (!text) return
  const fixes: { at: number; length: number; drop: Record<string, null> }[] = []
  let at = 0
  for (const run of text.toDelta() as DeltaRun[]) {
    const length = typeof run.insert === "string" ? run.insert.length : 1
    const drop: Record<string, null> = {}
    let bad = false
    for (const [name, raw] of Object.entries(run.attributes ?? {})) {
      if (raw === null || isAllowedAttribute(name, raw)) continue
      drop[name] = null
      bad = true
    }
    if (bad && length > 0) fixes.push({ at, length, drop })
    at += length
  }
  if (fixes.length === 0) return
  doc.transact(() => {
    for (const fix of fixes) text.format(fix.at, fix.length, fix.drop)
  })
}

const sanitized = new WeakSet<Y.XmlFragment>()

/**
 * `sanitizeTitleFragment`, at most once per fragment object. Call it
 * immediately before the first `ySyncPlugin(fragment)` mount for that
 * fragment — the mount is where an unknown attribute costs you the title.
 */
export function sanitizeTitleFragmentOnce(doc: Y.Doc, id: string): void {
  const fragment = getTitlesMap(doc).get(id)
  if (!fragment || sanitized.has(fragment)) return
  sanitized.add(fragment)
  sanitizeTitleFragment(doc, id)
}

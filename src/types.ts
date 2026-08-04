import type * as Y from "yjs"

export interface NodeStyle {
  bold?: boolean
  italic?: boolean
  strikethrough?: boolean
  color?: string
  backgroundColor?: string
  icon?: string
  iconColor?: string
}

// Formatting that applies to a range of a title rather than the whole row.
// `false` is meaningful: it is an explicit override of a row-level NodeStyle,
// so a bold row can still have one word un-bolded.
export interface MarkAttributes {
  bold?: boolean
  italic?: boolean
  strikethrough?: boolean
  code?: boolean
  /** Must be a member of COLOR_PALETTE (src/utils/palette.ts) */
  color?: string
  /** Must be a member of COLOR_PALETTE (src/utils/palette.ts) */
  backgroundColor?: string
  /** Must be a key of FONT_FAMILIES (src/utils/fonts.ts) */
  fontFamily?: string
}

// Half-open range [from, to) over the title's UTF-16 code units.
export interface TitleMark extends MarkAttributes {
  from: number
  to: number
}

// Flattened render form: the title cut into runs of uniform attributes.
export interface Segment {
  insert: string
  attributes?: MarkAttributes
}

// Stored as Y.Map value in the outline Y.Doc's "nodes" map.
//
// No `title`: the title is CRDT text in the sibling "titles" map
// (titleFragment.ts), because a plain-object Y.Map value is whole-value
// last-writer-wins and two people editing one row lost each other's sentence.
// A Y type cannot live in here either — nested in a plain-object Y.Map value
// it is silently stored as "".
export interface NodeYRecord {
  parentId: string | null
  order: number
  collapsed: boolean
  style: NodeStyle
  data: Record<string, unknown>
  createdAt: number
  modifiedAt: number
}

// A record with its title materialised from the fragment. This is what the
// snapshot layer builds and what every consumer downstream of it — the
// clipboard, the markdown exporter, the archive — reads. Structurally
// identical to the record shape that shipped before the titles map, so none of
// those signatures changed.
export interface NodeRecord extends NodeYRecord {
  title: string
  titleMarks?: TitleMark[]
}

// nodes.json inside an .olz archive. Deliberately still the pre-fragment
// shape, so MANIFEST_VERSION stays 2 and an older build can read an archive
// this one wrote.
export type ArchiveNodeRecord = NodeRecord

// View model (flattened, passed to React)
export interface OutletNode {
  id: string
  parentId: string | null
  title: string
  depth: number
  style: NodeStyle
  titleMarks?: TitleMark[]
  collapsed: boolean
  hasChildren: boolean
  data: Record<string, unknown>
}

export interface OutlineRow {
  id: string
  name: string
  createdAt: number
  content: Y.Doc
}

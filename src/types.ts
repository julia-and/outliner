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

// Stored as Y.Map value in the outline Y.Doc
export interface NodeYRecord {
  parentId: string | null
  title: string
  order: number
  collapsed: boolean
  style: NodeStyle
  titleMarks?: TitleMark[]
  data: Record<string, unknown>
  createdAt: number
  modifiedAt: number
}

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

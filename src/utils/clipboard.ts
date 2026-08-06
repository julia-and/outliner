import { normalize } from "../titleMarks"
import { NodeRecord, NodeStyle, TitleMark } from "../types"

export interface ClipboardNode {
  title: string
  style: NodeStyle
  titleMarks?: TitleMark[]
  children: ClipboardNode[]
}

export interface ClipboardPayload {
  nodes: ClipboardNode[]
}

export function buildClipboardPayload(
  rootId: string,
  nodesMap: Map<string, NodeRecord>,
): ClipboardPayload {
  const childMap = new Map<string | null, [string, NodeRecord][]>()
  for (const [id, node] of nodesMap) {
    const key = node.parentId
    if (!childMap.has(key)) childMap.set(key, [])
    childMap.get(key)!.push([id, node])
  }
  for (const children of childMap.values()) {
    children.sort(([, a], [, b]) => a.order - b.order)
  }

  // A `parentId` cycle is reachable — the field is whole-record LWW, so two
  // peers dragging each other's node into it both win the merge. See
  // getAncestors' CYCLE NOTE in nodeOps.ts. subtreeToMarkdown already guards
  // its walk this way.
  const visited = new Set<string>()

  const buildNode = (id: string): ClipboardNode | null => {
    const node = nodesMap.get(id)
    if (!node || visited.has(id)) return null
    visited.add(id)
    const children = (childMap.get(id) ?? [])
      .map(([childId]) => buildNode(childId))
      .filter((n): n is ClipboardNode => n !== null)
    const built: ClipboardNode = {
      title: node.title,
      style: node.style ?? {},
      children,
    }
    // Only set the key when there are marks — a record without formatting has
    // no `titleMarks` key at all, and JSON.stringify would drop it anyway.
    if (node.titleMarks && node.titleMarks.length > 0) {
      built.titleMarks = node.titleMarks
    }
    return built
  }

  const root = buildNode(rootId)
  return { nodes: root ? [root] : [] }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
}

function renderNodes(nodes: ClipboardNode[]): string {
  return nodes
    .map(
      (n) =>
        `<li data-title="${escapeHtml(n.title)}">${escapeHtml(n.title)}${
          n.children.length > 0 ? `<ul>${renderNodes(n.children)}</ul>` : ""
        }</li>`,
    )
    .join("")
}

export function payloadToHtml(payload: ClipboardPayload): string {
  const json = JSON.stringify(payload)
  return `<ul data-outline-nodes="${escapeHtml(json)}">${renderNodes(payload.nodes)}</ul>`
}

export function payloadToPlainText(payload: ClipboardPayload): string {
  const lines: string[] = []
  const visit = (node: ClipboardNode, depth: number) => {
    lines.push("  ".repeat(depth) + "- " + node.title)
    for (const child of node.children) visit(child, depth + 1)
  }
  for (const node of payload.nodes) visit(node, 0)
  return lines.join("\n")
}

// The `data-outline-nodes` attribute is JSON from *any* application's
// clipboard, and it flows straight into pasteSubtree. Marks therefore pass
// through the mark algebra's trust boundary here, on the parse side, so an
// out-of-range range or a colour outside COLOR_PALETTE can never reach the
// document. Titles and children are shape-checked for the same reason.
function sanitizeNodes(raw: unknown): ClipboardNode[] {
  if (!Array.isArray(raw)) return []
  const out: ClipboardNode[] = []
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue
    const node = entry as Partial<ClipboardNode>
    const title = typeof node.title === "string" ? node.title : ""
    const style =
      node.style && typeof node.style === "object"
        ? node.style
        : ({} as NodeStyle)
    const clean: ClipboardNode = {
      title,
      style,
      children: sanitizeNodes(node.children),
    }
    const marks = normalize(node.titleMarks, title.length)
    if (marks) clean.titleMarks = marks
    out.push(clean)
  }
  return out
}

function parseInternalHtml(html: string): ClipboardPayload | null {
  try {
    const parser = new DOMParser()
    const doc = parser.parseFromString(html, "text/html")
    const ul = doc.querySelector("ul[data-outline-nodes]")
    if (!ul) return null
    const json = ul.getAttribute("data-outline-nodes")
    if (!json) return null
    const parsed: unknown = JSON.parse(json)
    if (!parsed || typeof parsed !== "object") return null
    const nodes = (parsed as { nodes?: unknown }).nodes
    if (!Array.isArray(nodes)) return null
    return { nodes: sanitizeNodes(nodes) }
  } catch {
    return null
  }
}

function extractLiTitle(li: Element): string {
  let text = ""
  for (const child of Array.from(li.childNodes)) {
    if (child.nodeType === Node.TEXT_NODE) {
      text += child.textContent ?? ""
    } else if (
      child.nodeType === Node.ELEMENT_NODE &&
      (child as Element).tagName !== "UL" &&
      (child as Element).tagName !== "OL"
    ) {
      text += (child as Element).textContent ?? ""
    }
  }
  return text.trim()
}

function parseListElement(ul: Element): ClipboardNode[] {
  const result: ClipboardNode[] = []
  for (const child of Array.from(ul.children)) {
    if (child.tagName !== "LI") continue
    const title = extractLiTitle(child)
    const nestedList = child.querySelector(":scope > ul, :scope > ol")
    const children = nestedList ? parseListElement(nestedList) : []
    // External HTML carries no marks — reading them back out of real tags is
    // deferred — but the field is named so the shape stays explicit.
    result.push({ title, style: {}, titleMarks: undefined, children })
  }
  return result
}

function parseExternalHtml(html: string): ClipboardPayload | null {
  try {
    const parser = new DOMParser()
    const doc = parser.parseFromString(html, "text/html")
    const topList = doc.querySelector("ul, ol")
    if (!topList) return null
    const nodes = parseListElement(topList)
    return { nodes }
  } catch {
    return null
  }
}

function parsePlainText(plain: string): ClipboardPayload {
  const lines = plain.split("\n").filter((l) => l.trim().length > 0)
  if (lines.length === 0) return { nodes: [] }

  let indentUnit = ""
  for (const line of lines) {
    const match = line.match(/^(\s+)/)
    if (match && match[1]) {
      indentUnit = match[1]
      break
    }
  }

  const getDepth = (line: string): number => {
    if (!indentUnit) return 0
    const match = line.match(/^(\s*)/)
    const leading = match?.[1] ?? ""
    if (leading.includes("\t")) {
      return leading.split("\t").length - 1
    }
    return Math.floor(leading.length / indentUnit.length)
  }

  const stripBullet = (line: string): string => {
    return line.replace(/^[-*+] /, "").trim()
  }

  interface StackEntry {
    node: ClipboardNode
    depth: number
  }

  const roots: ClipboardNode[] = []
  const stack: StackEntry[] = []

  for (const line of lines) {
    const depth = getDepth(line)
    const title = stripBullet(line.trim())
    const node: ClipboardNode = { title, style: {}, children: [] }

    while (stack.length > 0 && (stack.at(-1)?.depth ?? 0) >= depth) {
      stack.pop()
    }

    const parent = stack.at(-1)
    if (parent) parent.node.children.push(node)
    else roots.push(node)

    stack.push({ node, depth })
  }

  return { nodes: roots }
}

export function parseClipboard(
  html: string | null,
  plain: string | null,
): ClipboardPayload {
  if (html) {
    const internal = parseInternalHtml(html)
    if (internal && internal.nodes.length > 0) return internal

    const external = parseExternalHtml(html)
    if (external && external.nodes.length > 0) return external
  }

  if (plain) {
    return parsePlainText(plain)
  }

  return { nodes: [] }
}

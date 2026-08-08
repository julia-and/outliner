// Links in outline titles are DETECTED, never stored.
//
// Nothing in the title fragment, the schema or `MarkAttributes` knows about
// them: a title stays plain text plus formatting marks, and a URL inside one is
// recognised at render time by both branches that draw a title — the static
// segments and the ProseMirror view. Paste, Markdown export, the Yjs delta and
// the mark whitelist are all untouched, and a link stops being one the moment
// the text stops looking like one.
//
// The cost of that choice is stated rather than hidden: there is nothing to
// edit. A link's text and its target are the same string, so "change the URL"
// means retyping it.

/**
 * An absolute http(s) URL, or a bare `www.` host.
 *
 * Deliberately NOT bare domains. "e.g.", "node.js", "v1.2" and "Fig.3" all look
 * like hosts, and a false positive here steals a Cmd+click from the row. A
 * scheme or a `www.` prefix is the smallest signal that says "this is meant to
 * be a link".
 *
 * The two allowed forms are also the whole of the security story: `javascript:`
 * and `data:` cannot match, so no href built from this can execute anything.
 * `window.open` still gets `noopener,noreferrer` on top.
 */
const LINK_RE = /(?:https?:\/\/|www\.)[^\s<>"'`]+/gi

/**
 * Drops trailing punctuation that belongs to the sentence rather than the URL.
 *
 * The paren case is the one worth care: Wikipedia URLs really do end in one, so
 * a `)` is only dropped when the match has no opener to pair it with.
 */
function trimTrailing(match: string): string {
  let end = match.length
  while (end > 0) {
    const ch = match[end - 1]!
    if (".,;:!?".includes(ch)) {
      end -= 1
      continue
    }
    if (ch === ")") {
      const inner = match.slice(0, end)
      const opens = (inner.match(/\(/g) ?? []).length
      const closes = (inner.match(/\)/g) ?? []).length
      if (closes > opens) {
        end -= 1
        continue
      }
    }
    break
  }
  return match.slice(0, end)
}

export interface DetectedLink {
  /** Offsets into the string that was searched. */
  from: number
  to: number
  /** What the user typed — what stays on screen. */
  text: string
  /** What opens. Differs from `text` only for the `www.` form. */
  href: string
}

/** Every link-looking run in `text`, in order, non-overlapping. */
export function findLinks(text: string): DetectedLink[] {
  const out: DetectedLink[] = []
  // matchAll copies the regex, lastIndex included, so a shared global one has
  // to start from zero or every other call silently skips the first match.
  LINK_RE.lastIndex = 0
  for (const match of text.matchAll(LINK_RE)) {
    const raw = trimTrailing(match[0])
    if (raw === "") continue
    const href = raw.startsWith("www.") ? `https://${raw}` : raw
    // A URL the platform itself cannot parse is not one worth offering to open.
    try {
      new URL(href)
    } catch {
      continue
    }
    out.push({ from: match.index, to: match.index + raw.length, text: raw, href })
  }
  return out
}

/** Marks an anchor as one of ours, on both branches. */
export const LINK_ATTR = "data-title-link"

/** The class both branches style with. See `.title-link` in styles.css. */
export const LINK_CLASS = "title-link"

/**
 * The one click handler both title branches share.
 *
 * Structurally typed rather than `React.MouseEvent`, because the static branch
 * hands it a React synthetic event and the editor branch a DOM one.
 *
 * A bare click is always cancelled and always falls through: clicking a title
 * means "select this row" or "put the caret here", exactly as it did before any
 * of this existed. Letting the `<a>` act on its own would navigate the whole SPA
 * away from itself — and inside the read-only view a nav-mode row uses, that is
 * what a plain click would otherwise do.
 *
 * Cmd/Ctrl is the deliberate one, so it opens and stops there rather than also
 * selecting the row. Returns whether it opened anything.
 */
export function activateTitleLink(event: {
  target: EventTarget | null
  metaKey: boolean
  ctrlKey: boolean
  preventDefault: () => void
  stopPropagation: () => void
}): boolean {
  const target = event.target
  if (!(target instanceof Element)) return false
  const anchor = target.closest(`a[${LINK_ATTR}]`)
  if (!anchor) return false
  event.preventDefault()
  if (!event.metaKey && !event.ctrlKey) return false
  const href = anchor.getAttribute("href")
  if (!href) return false
  event.stopPropagation()
  window.open(href, "_blank", "noopener,noreferrer")
  return true
}

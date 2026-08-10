import { useState, useEffect, useRef, type ReactNode } from "react"
import { t } from "@lingui/core/macro"
import { Trans } from "@lingui/react/macro"
import { useLingui } from "@lingui/react"
import {
  Search,
  Plus,
  Upload,
  Moon,
  FileText,
  Pencil,
  CornerDownRight,
} from "lucide-react"
import { useLiveQuery } from "dexie-react-hooks"
import classNames from "classnames"
import {
  db,
  createOutline,
  importDocxAsOutline,
  renameOutline,
  toggleDarkMode,
  getAncestors,
} from "../store"
import type { NodeRecord } from "../types"
import { IS_MAC } from "../utils/shortcuts"
import styles from "./CommandPalette.module.css"

/**
 * What the loaded outline publishes for the palette to search and navigate.
 * `nodeMap` is every node in the outline, including the ones inside collapsed
 * subtrees that the pane's own filter box can never see.
 */
export interface OutlineSearchApi {
  nodeMap: Map<string, NodeRecord>
  jumpTo: (id: string) => void
}

interface Props {
  onSelectOutline: (id: string) => void
  activeOutlineId: string | null
  searchApiRef: React.RefObject<OutlineSearchApi | null>
}

type ItemKind = "node" | "outline" | "action"

type Item = {
  kind: ItemKind
  key: string
  label: string
  /** Dimmed second line — the ancestor path for a node result. */
  detail?: string
  icon: ReactNode
  run: () => void
}

const MAX_NODE_RESULTS = 8

// A component, not a lookup object: the Trans macro has to be a JSX element for
// lingui to extract it, and the three headers each carry the same context.
const SectionLabel = ({ kind }: { kind: ItemKind }) => {
  if (kind === "node")
    return <Trans context="command palette section">In this outline</Trans>
  if (kind === "outline")
    return <Trans context="command palette section">Outlines</Trans>
  return <Trans context="command palette section">Actions</Trans>
}

// Global Cmd+K (Ctrl+K) palette: filter/switch outlines and run a few quick
// actions. Mounted once at the app root; owns its own open state.
export function CommandPalette({
  onSelectOutline,
  activeOutlineId,
  searchApiRef,
}: Props) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState("")
  const [selected, setSelected] = useState(0)
  // Non-null puts the palette in its one sub-mode: the same input renames the
  // current outline instead of filtering. null is the normal list.
  const [renameDraft, setRenameDraft] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const prevFocus = useRef<HTMLElement | null>(null)
  // Subscribe to locale changes so the t-macro action labels below refresh on a runtime language switch.
  useLingui()

  const outlines = useLiveQuery(() => db.outlines.orderBy("createdAt").toArray(), [], [])

  useEffect(() => {
    // Capture phase so the palette wins over the editor's own keymaps.
    const onKey = (e: KeyboardEvent) => {
      const mod = IS_MAC ? e.metaKey : e.ctrlKey
      if (mod && (e.key === "k" || e.key === "K")) {
        e.preventDefault()
        setOpen((o) => !o)
      }
    }
    document.addEventListener("keydown", onKey, true)
    return () => document.removeEventListener("keydown", onKey, true)
  }, [])

  useEffect(() => {
    if (!open) return
    // Remember what had focus (usually the outline container) so closing the
    // palette returns focus there — otherwise focus lands on <body> and the
    // outline's keyboard navigation goes dead until the user clicks back in.
    prevFocus.current = document.activeElement as HTMLElement | null
    setQuery("")
    setSelected(0)
    setRenameDraft(null)
    requestAnimationFrame(() => inputRef.current?.focus())
    return () => prevFocus.current?.focus()
  }, [open])

  const q = query.trim().toLowerCase()
  const name = query.trim()
  const activeOutline = outlines.find((o) => o.id === activeOutlineId)

  // Read through the ref rather than subscribing: the list is rebuilt on every
  // keystroke anyway, and the workspace re-publishes on every snapshot change.
  const searchApi = searchApiRef.current
  const nodeItems: Item[] = !q || !searchApi
    ? []
    : [...searchApi.nodeMap]
        .map(([id, node]) => ({
          id,
          title: node.title,
          at: node.title.toLowerCase().indexOf(q),
        }))
        .filter((m) => m.at >= 0)
        // Earliest match first, then shortest title: a row whose title *is* the
        // query outranks one that merely contains it.
        .sort((a, b) => a.at - b.at || a.title.length - b.title.length)
        .slice(0, MAX_NODE_RESULTS)
        .map((m) => ({
          kind: "node" as const,
          key: `n:${m.id}`,
          label: m.title || t`Untitled`,
          detail:
            getAncestors(searchApi.nodeMap, m.id)
              .map((a) => a.title || t`Untitled`)
              .join(" › ") || undefined,
          icon: <CornerDownRight size={14} />,
          run: () => {
            searchApi.jumpTo(m.id)
            setOpen(false)
          },
        }))

  const outlineItems: Item[] = outlines
    .filter((o) => o.name.toLowerCase().includes(q))
    .map((o) => ({
      kind: "outline",
      key: `o:${o.id}`,
      label: o.name,
      icon: <FileText size={14} />,
      run: () => {
        onSelectOutline(o.id)
        setOpen(false)
      },
    }))

  const actions: (Item & { always?: boolean })[] = [
    {
      kind: "action",
      key: "a:new",
      always: true,
      label: name ? t`New outline "${name}"` : t`New outline`,
      icon: <Plus size={14} />,
      run: async () => {
        setOpen(false)
        const id = await createOutline(name || t`Untitled`)
        onSelectOutline(id)
      },
    },
    {
      kind: "action",
      key: "a:import",
      label: t`Import from Word`,
      icon: <Upload size={14} />,
      run: () => {
        setOpen(false)
        fileInputRef.current?.click()
      },
    },
    {
      kind: "action",
      key: "a:dark",
      label: t`Toggle dark mode`,
      icon: <Moon size={14} />,
      run: () => {
        toggleDarkMode()
        setOpen(false)
      },
    },
  ]

  if (activeOutline) {
    actions.splice(1, 0, {
      kind: "action",
      key: "a:rename",
      label: t`Rename outline "${activeOutline.name}"`,
      icon: <Pencil size={14} />,
      run: () => setRenameDraft(activeOutline.name),
    })
  }

  const commitRename = () => {
    const next = (renameDraft ?? "").trim()
    setOpen(false)
    // An empty name would leave an unclickable blank row in the switcher, and
    // there is no validation in the data layer to catch it (outline.ts:21).
    if (!next || !activeOutlineId || next === activeOutline?.name) return
    renameOutline(activeOutlineId, next).catch(console.error)
  }

  // "New outline" always shows (it uses the query as the name); other
  // actions filter by their label so they stay findable but out of the way.
  const actionItems = actions.filter((a) => a.always || !q || a.label.toLowerCase().includes(q))
  // Nodes first once there is a query: typing into the palette with an outline
  // open almost always means "take me to that row", so Enter should default
  // there rather than to a same-named outline.
  const items: Item[] = [...nodeItems, ...outlineItems, ...actionItems]

  const activeIdx = items.length ? Math.min(selected, items.length - 1) : -1

  useEffect(() => {
    listRef.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: "nearest" })
  }, [activeIdx, open])

  const handleFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    e.target.value = ""
    const id = await importDocxAsOutline(file)
    onSelectOutline(id)
  }

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (renameDraft !== null) {
      // Escape backs out to the list rather than closing outright: the rename
      // was reached from there, and dropping the whole palette on a typo is a
      // worse default than one step back.
      if (e.key === "Escape") {
        e.preventDefault()
        setRenameDraft(null)
      } else if (e.key === "Enter") {
        e.preventDefault()
        commitRename()
      }
      return
    }
    if (e.key === "Escape") {
      e.preventDefault()
      setOpen(false)
    } else if (e.key === "ArrowDown") {
      e.preventDefault()
      // Step from the clamped, visible highlight (activeIdx), not the raw
      // stored index — the live list can shrink under us (delete/sync).
      setSelected(items.length ? (activeIdx + 1) % items.length : 0)
    } else if (e.key === "ArrowUp") {
      e.preventDefault()
      setSelected(items.length ? (activeIdx - 1 + items.length) % items.length : 0)
    } else if (e.key === "Enter") {
      e.preventDefault()
      items[activeIdx]?.run()
    }
  }

  return (
    <>
      <input
        ref={fileInputRef}
        type="file"
        accept=".docx"
        style={{ display: "none" }}
        onChange={handleFile}
      />
      {open && (
        <div className={styles.backdrop} onMouseDown={() => setOpen(false)}>
          <div
          className={styles.palette}
          role="dialog"
          aria-modal="true"
          aria-label={t`Command palette`}
          onMouseDown={(e) => e.stopPropagation()}
        >
            <div className={styles.searchRow}>
              {renameDraft === null ? (
                <Search size={16} className={styles.searchIcon} />
              ) : (
                <Pencil size={16} className={styles.searchIcon} />
              )}
              <input
                ref={inputRef}
                className={styles.input}
                placeholder={
                  renameDraft === null
                    ? t`Search this outline, switch outlines, or run a command…`
                    : t`New name for this outline`
                }
                value={renameDraft ?? query}
                onChange={(e) => {
                  if (renameDraft !== null) {
                    setRenameDraft(e.target.value)
                    return
                  }
                  setQuery(e.target.value)
                  setSelected(0)
                }}
                onKeyDown={handleKeyDown}
              />
            </div>
            {/* Always non-empty: the "New outline" action is always present. */}
            {renameDraft === null && (
              <div className={styles.list} ref={listRef} role="listbox">
                {items.map((item, i) => {
                  const prev = items[i - 1]
                  const showHeader = !prev || prev.kind !== item.kind
                  return (
                    <div key={item.key}>
                      {showHeader && (
                        <div className={styles.sectionLabel}>
                          <SectionLabel kind={item.kind} />
                        </div>
                      )}
                      <button
                        className={classNames(styles.item, i === activeIdx && styles.itemActive)}
                        data-active={i === activeIdx}
                        role="option"
                        aria-selected={i === activeIdx}
                        onMouseMove={() => setSelected(i)}
                        onClick={() => item.run()}
                      >
                        <span className={styles.itemIcon}>{item.icon}</span>
                        <span className={styles.itemText}>
                          <span className={styles.itemLabel}>{item.label}</span>
                          {item.detail && (
                            <span className={styles.itemDetail}>{item.detail}</span>
                          )}
                        </span>
                      </button>
                    </div>
                  )
                })}
              </div>
            )}
            <div className={styles.footer}>
              {renameDraft === null ? (
                <Trans>↑↓ to navigate · ↵ to select · Esc to close</Trans>
              ) : (
                <Trans>↵ to rename · Esc to go back</Trans>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  )
}

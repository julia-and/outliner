import React from "react"
import { msg } from "@lingui/core/macro"
import type { MessageDescriptor } from "@lingui/core"

export const IS_MAC =
  typeof navigator !== "undefined" &&
  navigator.platform.toUpperCase().includes("MAC")

export interface KeyBinding {
  key: string
  cmd?: boolean
  shift?: boolean
  alt?: boolean
}

export interface ShortcutDef {
  id: string
  label: MessageDescriptor
  group: "Navigation" | "Structure" | "Editing" | "Formatting"
  defaultBinding: KeyBinding
  /** Hardcoded alias shown in the popup but not remappable */
  alias?: KeyBinding
  /** Defaults to true */
  remappable?: boolean
}

// Column-aligned on purpose: this table is read down the `key` column far more
// often than it is edited, and letting prettier expand each entry to five lines
// makes that impossible. Same reason for the id sets below.
// prettier-ignore
export const SHORTCUT_DEFS: ShortcutDef[] = [
  // Navigation
  { id: "nav.up",           label: msg`Move up`,           group: "Navigation", defaultBinding: { key: "ArrowUp" } },
  { id: "nav.down",         label: msg`Move down`,          group: "Navigation", defaultBinding: { key: "ArrowDown" } },
  { id: "nav.expand",       label: msg`Expand / enter`,     group: "Navigation", defaultBinding: { key: "ArrowRight" } },
  { id: "nav.collapse",     label: msg`Collapse / parent`,  group: "Navigation", defaultBinding: { key: "ArrowLeft" } },
  { id: "nav.focus-editor", label: msg`Focus editor`,        group: "Navigation", defaultBinding: { key: "e" } },
  // Structure
  {
    id: "node.indent",
    label: msg`Indent`,
    group: "Structure",
    defaultBinding: { key: "ArrowRight", cmd: true },
    alias: { key: "Tab" },
  },
  {
    id: "node.outdent",
    label: msg`Outdent`,
    group: "Structure",
    defaultBinding: { key: "ArrowLeft", cmd: true },
    alias: { key: "Tab", shift: true },
  },
  { id: "node.move-up",   label: msg`Move node up`,   group: "Structure", defaultBinding: { key: "ArrowUp",   cmd: true } },
  { id: "node.move-down", label: msg`Move node down`,  group: "Structure", defaultBinding: { key: "ArrowDown", cmd: true } },
  { id: "node.add-sibling", label: msg`Add sibling`,   group: "Structure", defaultBinding: { key: "Enter" } },
  { id: "node.add-child",   label: msg`Add child`,     group: "Structure", defaultBinding: { key: "Enter", cmd: true } },
  { id: "node.add-root",    label: msg`Add root node`, group: "Structure", defaultBinding: { key: "Enter", cmd: true, shift: true } },
  // Editing
  { id: "node.edit",      label: msg`Edit title`,   group: "Editing", defaultBinding: { key: "i" } },
  { id: "node.delete",    label: msg`Delete node`,  group: "Editing", defaultBinding: { key: "Backspace" } },
  { id: "node.copy",      label: msg`Copy node`,    group: "Editing", defaultBinding: { key: "c", cmd: true } },
  { id: "node.cut",       label: msg`Cut node`,     group: "Editing", defaultBinding: { key: "x", cmd: true } },
  { id: "node.paste",     label: msg`Paste`,        group: "Editing", defaultBinding: { key: "v", cmd: true } },
  { id: "insert.confirm",  label: msg`Confirm edit`,   group: "Editing", defaultBinding: { key: "Enter" }, remappable: false },
  { id: "insert.cancel",   label: msg`Cancel edit`,    group: "Editing", defaultBinding: { key: "Escape" }, remappable: false },
  { id: "insert.date",     label: msg`Insert date`,    group: "Editing", defaultBinding: { key: "d", cmd: true, shift: true } },
  { id: "insert.time",     label: msg`Insert time`,    group: "Editing", defaultBinding: { key: "t", cmd: true, shift: true } },
  { id: "insert.datetime", label: msg`Insert date+time`, group: "Editing", defaultBinding: { key: ";", cmd: true, shift: true } },
  { id: "node.undo", label: msg`Undo`, group: "Editing", defaultBinding: { key: "z", cmd: true } },
  { id: "node.redo", label: msg`Redo`, group: "Editing", defaultBinding: { key: "z", cmd: true, shift: true } },
  // Formatting (both modes: a live title selection formats the range, no
  // selection formats the row; Shift extends to descendants where the base
  // binding has no shift)
  { id: "format.bold",          label: msg`Bold`,          group: "Formatting", defaultBinding: { key: "b", cmd: true } },
  { id: "format.italic",        label: msg`Italic`,        group: "Formatting", defaultBinding: { key: "i", cmd: true } },
  { id: "format.strikethrough", label: msg`Strikethrough`, group: "Formatting", defaultBinding: { key: "s", cmd: true, shift: true } },
  { id: "format.code",          label: msg`Code`,          group: "Formatting", defaultBinding: { key: "e", cmd: true } },
]

// Which modes a shortcut is dispatched in (for conflict detection). The
// formatting ids appear in both sets because they are registered in
// NAV_HANDLERS *and* INSERT_HANDLERS — a rebind must clash with neither.
// prettier-ignore
const FORMAT_IDS = ["format.bold", "format.italic", "format.strikethrough", "format.code"]
// prettier-ignore
const NAV_IDS = new Set([
  "nav.up", "nav.down", "nav.expand", "nav.collapse", "nav.focus-editor",
  "node.indent", "node.outdent", "node.move-up", "node.move-down",
  "node.add-sibling", "node.add-child", "node.add-root",
  "node.edit", "node.delete",
  "node.copy", "node.cut", "node.paste",
  "node.undo", "node.redo",
  ...FORMAT_IDS,
])
// prettier-ignore
const INSERT_IDS = new Set([
  "insert.confirm", "insert.cancel", "insert.date", "insert.time", "insert.datetime",
  ...FORMAT_IDS,
])

export type ShortcutMode = "nav" | "insert"

/** Every mode `id` is dispatched in. Empty for an id we don't know. */
export function modesOf(id: string): ShortcutMode[] {
  const modes: ShortcutMode[] = []
  if (NAV_IDS.has(id)) modes.push("nav")
  if (INSERT_IDS.has(id)) modes.push("insert")
  return modes
}

const STORAGE_KEY = "ol-shortcuts"

export function getStoredOverrides(): Record<string, KeyBinding> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    return raw ? (JSON.parse(raw) as Record<string, KeyBinding>) : {}
  } catch {
    return {}
  }
}

export function getBindings(): Record<string, KeyBinding> {
  const result: Record<string, KeyBinding> = {}
  for (const def of SHORTCUT_DEFS) {
    result[def.id] = def.defaultBinding
  }
  const overrides = getStoredOverrides()
  for (const def of SHORTCUT_DEFS) {
    const override = overrides[def.id]
    if (def.remappable !== false && override) {
      result[def.id] = override
    }
  }
  return result
}

export function setBinding(id: string, binding: KeyBinding): void {
  try {
    const overrides = getStoredOverrides()
    overrides[id] = binding
    localStorage.setItem(STORAGE_KEY, JSON.stringify(overrides))
  } catch {
    // localStorage may be unavailable; binding overrides simply won't persist
  }
}

export function resetBinding(id: string): void {
  try {
    const overrides = getStoredOverrides()
    delete overrides[id]
    localStorage.setItem(STORAGE_KEY, JSON.stringify(overrides))
  } catch {
    // localStorage may be unavailable; binding overrides simply won't persist
  }
}

export function findConflict(
  proposingId: string,
  newBinding: KeyBinding,
  bindings: Record<string, KeyBinding>,
): string | null {
  const proposingModes = modesOf(proposingId)
  for (const [id, binding] of Object.entries(bindings)) {
    if (id === proposingId) continue
    // Two shortcuts only conflict if they can both fire in the same mode.
    if (!modesOf(id).some((m) => proposingModes.includes(m))) continue
    if (
      binding.key === newBinding.key &&
      !!binding.cmd === !!newBinding.cmd &&
      !!binding.shift === !!newBinding.shift &&
      !!binding.alt === !!newBinding.alt
    ) {
      return id
    }
  }
  return null
}

export function matchesBinding(
  e: React.KeyboardEvent | KeyboardEvent,
  binding: KeyBinding,
): boolean {
  if (e.key !== binding.key) return false
  const cmd = IS_MAC ? e.metaKey : e.ctrlKey
  if (!!binding.cmd !== cmd) return false
  if (!!binding.shift !== e.shiftKey) return false
  if (!!binding.alt !== e.altKey) return false
  return true
}

export function formatBinding(binding: KeyBinding): string {
  const parts: string[] = []
  if (binding.cmd) parts.push(IS_MAC ? "⌘" : "Ctrl")
  if (binding.shift) parts.push(IS_MAC ? "⇧" : "Shift")
  if (binding.alt) parts.push(IS_MAC ? "⌥" : "Alt")
  parts.push(formatKey(binding.key))
  return parts.join(" ")
}

function formatKey(key: string): string {
  const map: Record<string, string> = {
    ArrowUp: "↑",
    ArrowDown: "↓",
    ArrowLeft: "←",
    ArrowRight: "→",
    Enter: "↩",
    Escape: "Esc",
    Backspace: "⌫",
    Tab: "Tab",
    " ": "Space",
  }
  return map[key] ?? (key.length === 1 ? key.toUpperCase() : key)
}

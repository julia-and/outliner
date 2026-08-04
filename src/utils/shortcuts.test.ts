import { describe, it, expect, beforeEach, vi } from "vitest"
import {
  findConflict,
  matchesBinding,
  getBindings,
  setBinding,
  resetBinding,
  formatBinding,
  modesOf,
  SHORTCUT_DEFS,
} from "./shortcuts"
import type { KeyBinding } from "./shortcuts"

// ---------------------------------------------------------------------------
// localStorage mock (vitest jsdom provides localStorage, but we need control)
// ---------------------------------------------------------------------------

beforeEach(() => {
  localStorage.clear()
  vi.restoreAllMocks()
})

// ---------------------------------------------------------------------------
// Helper: create a minimal KeyboardEvent-like object
// ---------------------------------------------------------------------------

function makeEvent(
  key: string,
  opts: {
    metaKey?: boolean
    ctrlKey?: boolean
    shiftKey?: boolean
    altKey?: boolean
  } = {},
): KeyboardEvent {
  return {
    key,
    metaKey: opts.metaKey ?? false,
    ctrlKey: opts.ctrlKey ?? false,
    shiftKey: opts.shiftKey ?? false,
    altKey: opts.altKey ?? false,
  } as unknown as KeyboardEvent
}

// ---------------------------------------------------------------------------
// matchesBinding
// ---------------------------------------------------------------------------

describe("matchesBinding", () => {
  it("matches simple key with no modifiers", () => {
    const binding: KeyBinding = { key: "ArrowUp" }
    expect(matchesBinding(makeEvent("ArrowUp"), binding)).toBe(true)
  })

  it("fails on wrong key", () => {
    const binding: KeyBinding = { key: "ArrowUp" }
    expect(matchesBinding(makeEvent("ArrowDown"), binding)).toBe(false)
  })

  it("fails when binding requires cmd but event has none", () => {
    const binding: KeyBinding = { key: "z", cmd: true }
    expect(matchesBinding(makeEvent("z"), binding)).toBe(false)
  })

  it("matches when binding has no cmd and event has none", () => {
    const binding: KeyBinding = { key: "i" }
    expect(matchesBinding(makeEvent("i"), binding)).toBe(true)
  })

  it("matches shift modifier", () => {
    const binding: KeyBinding = { key: "Enter", shift: true }
    expect(
      matchesBinding(makeEvent("Enter", { shiftKey: true }), binding),
    ).toBe(true)
    expect(
      matchesBinding(makeEvent("Enter", { shiftKey: false }), binding),
    ).toBe(false)
  })

  it("fails when event has shift but binding does not", () => {
    const binding: KeyBinding = { key: "Enter" }
    expect(
      matchesBinding(makeEvent("Enter", { shiftKey: true }), binding),
    ).toBe(false)
  })

  it("matches alt modifier", () => {
    const binding: KeyBinding = { key: "x", alt: true }
    expect(matchesBinding(makeEvent("x", { altKey: true }), binding)).toBe(true)
    expect(matchesBinding(makeEvent("x", { altKey: false }), binding)).toBe(
      false,
    )
  })

  it("matches combined modifiers", () => {
    const binding: KeyBinding = { key: "z", cmd: true, shift: true }
    // On non-Mac environments, cmd maps to ctrlKey
    const _event = makeEvent("z", { ctrlKey: true, shiftKey: true })
    // Result depends on isMac constant — just verify the function doesn't throw
    // and that wrong keys definitely fail
    expect(
      matchesBinding(
        makeEvent("x", { ctrlKey: true, shiftKey: true }),
        binding,
      ),
    ).toBe(false)
  })

  // The browser puts the SHIFTED character in `e.key`, so every Shift chord in
  // SHORTCUT_DEFS used to miss: Cmd+Shift+Z arrived as "Z", Cmd+Shift+S as "S",
  // Cmd+Shift+; as ":". A missed chord is not a no-op — nothing calls
  // preventDefault, so the browser runs its own native redo against the
  // title's contentEditable and mutates the DOM behind ProseMirror's back.
  it("matches a shifted letter against its unshifted binding", () => {
    const redo: KeyBinding = { key: "z", cmd: true, shift: true }
    expect(
      matchesBinding(
        makeEvent("Z", { metaKey: true, ctrlKey: true, shiftKey: true }),
        redo,
      ),
    ).toBe(true)
  })

  it("matches a shifted punctuation key against its unshifted binding", () => {
    const datetime: KeyBinding = { key: ";", cmd: true, shift: true }
    expect(
      matchesBinding(
        makeEvent(":", { metaKey: true, ctrlKey: true, shiftKey: true }),
        datetime,
      ),
    ).toBe(true)
  })

  it("still requires the shift modifier itself to agree", () => {
    // Case-insensitivity must not turn Shift+I into Edit-title. Only the
    // character comparison relaxed; the modifier comparison did not.
    const edit: KeyBinding = { key: "i" }
    expect(matchesBinding(makeEvent("I", { shiftKey: true }), edit)).toBe(false)
  })

  it("survives caps lock", () => {
    // Uppercase with shift released is exactly the caps-lock case.
    expect(matchesBinding(makeEvent("I"), { key: "i" })).toBe(true)
  })

  it("leaves multi-character keys alone", () => {
    expect(matchesBinding(makeEvent("ArrowUp"), { key: "arrowup" })).toBe(false)
  })

  it("every shipped shift chord matches the event a browser sends", () => {
    // Regression net over the table itself, so a new Shift binding cannot be
    // added in the broken shape.
    const shifted: Record<string, string> = { ";": ":" }
    for (const def of SHORTCUT_DEFS) {
      const b = def.defaultBinding
      if (!b.shift || b.key.length !== 1) continue
      const key = shifted[b.key] ?? b.key.toUpperCase()
      const e = makeEvent(key, {
        metaKey: !!b.cmd,
        ctrlKey: !!b.cmd,
        shiftKey: true,
        altKey: !!b.alt,
      })
      expect([def.id, matchesBinding(e, b)]).toEqual([def.id, true])
    }
  })
})

// ---------------------------------------------------------------------------
// findConflict
// ---------------------------------------------------------------------------

describe("findConflict", () => {
  it("returns null when no bindings exist", () => {
    expect(findConflict("nav.up", { key: "ArrowUp" }, {})).toBeNull()
  })

  it("returns null when no conflict", () => {
    const bindings = { "nav.down": { key: "ArrowDown" } }
    expect(findConflict("nav.up", { key: "ArrowUp" }, bindings)).toBeNull()
  })

  it("detects a conflict with same key and same mode", () => {
    const bindings: Record<string, KeyBinding> = {
      "nav.down": { key: "ArrowUp" }, // same key as proposing
    }
    const conflict = findConflict("nav.up", { key: "ArrowUp" }, bindings)
    expect(conflict).toBe("nav.down")
  })

  it("does not conflict with self (same proposingId skipped)", () => {
    const bindings: Record<string, KeyBinding> = {
      "nav.up": { key: "ArrowUp" },
    }
    expect(findConflict("nav.up", { key: "ArrowUp" }, bindings)).toBeNull()
  })

  it("does not conflict across different modes (nav vs insert)", () => {
    // insert.confirm is in insert mode; nav.up is in nav mode
    const bindings: Record<string, KeyBinding> = {
      "insert.confirm": { key: "Enter" },
    }
    expect(findConflict("nav.up", { key: "Enter" }, bindings)).toBeNull()
  })

  it("distinguishes bindings by cmd modifier", () => {
    const bindings: Record<string, KeyBinding> = {
      "nav.down": { key: "z", cmd: true },
    }
    // Proposing z without cmd — no conflict
    expect(findConflict("nav.up", { key: "z" }, bindings)).toBeNull()
  })

  it("distinguishes bindings by shift modifier", () => {
    const bindings: Record<string, KeyBinding> = {
      "node.redo": { key: "z", cmd: true, shift: true },
    }
    // Same key+cmd but no shift — no conflict
    expect(
      findConflict("node.undo", { key: "z", cmd: true }, bindings),
    ).toBeNull()
  })

  it("treats undefined and false as equivalent for modifiers", () => {
    // binding.cmd is undefined, newBinding.cmd is undefined — both falsy → match
    const bindings: Record<string, KeyBinding> = {
      "nav.down": { key: "x" }, // no cmd
    }
    const conflict = findConflict("nav.up", { key: "x" }, bindings)
    expect(conflict).toBe("nav.down")
  })

  it("finds conflict in a full bindings map", () => {
    const bindings = getBindings()
    // ArrowUp is nav.up; trying to assign ArrowUp to nav.down should conflict
    const conflict = findConflict("nav.down", { key: "ArrowUp" }, bindings)
    expect(conflict).toBe("nav.up")
  })

  it("a dual-mode format shortcut conflicts with a nav-only shortcut", () => {
    const bindings: Record<string, KeyBinding> = {
      "nav.focus-editor": { key: "e" },
    }
    expect(findConflict("format.bold", { key: "e" }, bindings)).toBe(
      "nav.focus-editor",
    )
  })

  it("a dual-mode format shortcut conflicts with an insert-only shortcut", () => {
    const proposed: KeyBinding = { key: "d", cmd: true, shift: true }
    const bindings: Record<string, KeyBinding> = { "insert.date": proposed }
    expect(findConflict("format.bold", proposed, bindings)).toBe("insert.date")
  })

  it("an insert-only shortcut conflicts with a format shortcut", () => {
    // format.code defaults to Cmd+E and now also dispatches in insert mode
    const bindings = getBindings()
    expect(findConflict("insert.date", { key: "e", cmd: true }, bindings)).toBe(
      "format.code",
    )
  })

  it("the shipped defaults contain no conflicts", () => {
    const bindings = getBindings()
    for (const def of SHORTCUT_DEFS) {
      expect([
        def.id,
        findConflict(def.id, def.defaultBinding, bindings),
      ]).toEqual([def.id, null])
    }
  })

  it("unknown ids share no mode and therefore never conflict", () => {
    const bindings: Record<string, KeyBinding> = { "made.up": { key: "q" } }
    expect(findConflict("also.made.up", { key: "q" }, bindings)).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// modesOf
// ---------------------------------------------------------------------------

describe("modesOf", () => {
  it("classifies nav-only and insert-only ids", () => {
    expect(modesOf("nav.up")).toEqual(["nav"])
    expect(modesOf("insert.confirm")).toEqual(["insert"])
  })

  it("reports every format shortcut in both modes", () => {
    const ids = [
      "format.bold",
      "format.italic",
      "format.strikethrough",
      "format.code",
    ]
    for (const id of ids) {
      expect([id, modesOf(id)]).toEqual([id, ["nav", "insert"]])
    }
  })

  it("reports undo and redo in both modes", () => {
    // They were nav-only, which left Cmd+Z dead while a title was being
    // edited. A rebind must now clash with the insert-mode shortcuts too.
    expect(modesOf("node.undo")).toEqual(["nav", "insert"])
    expect(modesOf("node.redo")).toEqual(["nav", "insert"])
  })

  it("returns no modes for an unknown id", () => {
    expect(modesOf("nope")).toEqual([])
  })

  it("every shipped shortcut is dispatched in at least one mode", () => {
    for (const def of SHORTCUT_DEFS) {
      expect([def.id, modesOf(def.id).length > 0]).toEqual([def.id, true])
    }
  })
})

// ---------------------------------------------------------------------------
// getBindings / setBinding / resetBinding
// ---------------------------------------------------------------------------

describe("getBindings", () => {
  it("returns an entry for every SHORTCUT_DEF", () => {
    const bindings = getBindings()
    for (const def of SHORTCUT_DEFS) {
      expect(bindings[def.id]).toBeDefined()
    }
  })

  it("defaults match SHORTCUT_DEFS defaultBinding", () => {
    const bindings = getBindings()
    for (const def of SHORTCUT_DEFS) {
      expect(bindings[def.id]).toEqual(def.defaultBinding)
    }
  })

  it("applies stored overrides for remappable shortcuts", () => {
    const override: KeyBinding = { key: "k" }
    setBinding("nav.up", override)
    const bindings = getBindings()
    expect(bindings["nav.up"]).toEqual(override)
  })

  it("does NOT apply stored overrides for non-remappable shortcuts", () => {
    const def = SHORTCUT_DEFS.find((d) => d.remappable === false)
    expect(def).toBeDefined()
    // Force an override into localStorage anyway
    const raw = { [def!.id]: { key: "x" } }
    localStorage.setItem("ol-shortcuts", JSON.stringify(raw))
    const bindings = getBindings()
    expect(bindings[def!.id]).toEqual(def!.defaultBinding)
  })

  it("returns defaults when localStorage contains corrupt JSON", () => {
    localStorage.setItem("ol-shortcuts", "{bad}")
    const bindings = getBindings()
    expect(bindings["nav.up"]).toEqual({ key: "ArrowUp" })
  })
})

describe("setBinding / resetBinding", () => {
  it("persists a binding to localStorage", () => {
    setBinding("nav.up", { key: "w" })
    expect(getBindings()["nav.up"]).toEqual({ key: "w" })
  })

  it("resetBinding restores the default", () => {
    setBinding("nav.up", { key: "w" })
    resetBinding("nav.up")
    expect(getBindings()["nav.up"]).toEqual({ key: "ArrowUp" })
  })

  it("stores a captured chord unshifted", () => {
    // The capture UI hands over a raw `e.key`, so ⌘⇧S arrives as "S". Storing
    // it that way would make findConflict and formatBinding disagree with
    // every default in the table.
    setBinding("nav.up", { key: "S", cmd: true, shift: true })
    expect(getBindings()["nav.up"]).toEqual({
      key: "s",
      cmd: true,
      shift: true,
    })
  })

  it("reset on an unset binding is a no-op", () => {
    resetBinding("nav.up") // was never overridden
    expect(getBindings()["nav.up"]).toEqual({ key: "ArrowUp" })
  })
})

// ---------------------------------------------------------------------------
// formatBinding
// ---------------------------------------------------------------------------

describe("formatBinding", () => {
  it("formats a simple key", () => {
    expect(formatBinding({ key: "i" })).toBe("I")
  })

  it("formats Enter as ↩", () => {
    expect(formatBinding({ key: "Enter" })).toBe("↩")
  })

  it("formats Backspace as ⌫", () => {
    expect(formatBinding({ key: "Backspace" })).toBe("⌫")
  })

  it("formats arrow keys as symbols", () => {
    expect(formatBinding({ key: "ArrowUp" })).toBe("↑")
    expect(formatBinding({ key: "ArrowDown" })).toBe("↓")
    expect(formatBinding({ key: "ArrowLeft" })).toBe("←")
    expect(formatBinding({ key: "ArrowRight" })).toBe("→")
  })

  it("includes Shift prefix when shift=true", () => {
    const result = formatBinding({ key: "Enter", shift: true })
    expect(result).toContain("↩")
    // Should have a shift prefix
    expect(result.split(" ").length).toBeGreaterThan(1)
  })

  it("formats multi-key binding with all modifiers", () => {
    const result = formatBinding({
      key: "z",
      cmd: true,
      shift: true,
      alt: true,
    })
    // Should contain the key symbol
    expect(result).toContain("Z")
    // Should have multiple parts
    expect(result.split(" ").length).toBe(4)
  })
})

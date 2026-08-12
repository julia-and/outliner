// Must be the very first import to install fake IndexedDB before Dexie loads.
import "fake-indexeddb/auto"

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { render, act, waitFor } from "@testing-library/react"

vi.mock("dexie-cloud-addon", () => ({
  default: (db: any) => {
    db.cloud = { configure: vi.fn() }
  },
}))

vi.mock("y-dexie", () => ({
  default: vi.fn(),
  DexieYProvider: {
    load: vi.fn(() => ({ whenLoaded: Promise.resolve() })),
    release: vi.fn(),
  },
}))

import { db, createOutline } from "../store"
import { useNativeShell } from "./useNativeShell"
import type { NativeCommand } from "../native"
import {
  claimFormatOwner,
  refreshFormatMenu,
  resetFormatIntent,
  type FormatKey,
  type FormatMenuItem,
} from "../formatIntent"

// Stands in for the WKWebView's injected `window.ol`.
const installShell = () => {
  const calls: Array<{ type: string; payload?: Record<string, unknown> }> = []
  window.ol = {
    native: true,
    call: async (type, payload) => {
      calls.push({ type, payload })
    },
  }
  return calls
}

const BOLD: FormatMenuItem = { key: "bold", title: "Bold" }

/**
 * A `FormatOwner` stub. The real one is a title `EditorView` adapter
 * (src/titleFormatOwner.ts, tested there); what this hook owes it is only that
 * whatever it publishes reaches the shell unchanged and that a `format`
 * command comes back to its `run`.
 */
const stubOwner = (items: FormatMenuItem[] = [BOLD]) => ({
  token: {},
  surface: "title" as const,
  active: vi.fn(() => true),
  items: vi.fn(() => items),
  run: vi.fn((_key: FormatKey) => {}),
})

const formatMenus = (
  calls: Array<{ type: string; payload?: Record<string, unknown> }>,
) => calls.filter((call) => call.type === "setFormatMenu").map((c) => c.payload)

const Probe = ({
  activeOutlineId,
  onSelect = () => {},
  onCreate = () => {},
}: {
  activeOutlineId: string | null
  onSelect?: (id: string) => void
  onCreate?: () => void
}) => {
  useNativeShell({ activeOutlineId, onSelect, onCreate })
  return null
}

// The hook pushes more than one kind of message now — `setFormatMenu` lands on
// mount, before the Dexie query has resolved — so "the last call" is no longer
// the same thing as "the last outline list".
const lastOfType = (
  calls: Array<{ type: string; payload?: Record<string, unknown> }>,
  type: string,
) => calls.filter((call) => call.type === type).at(-1)

const sendCommand = async (command: NativeCommand) => {
  await act(async () => {
    window.ol?.onNativeCommand?.(command)
  })
}

describe("useNativeShell", () => {
  beforeEach(async () => {
    await db.outlines.clear()
    // The format slot is module state and nothing calls `vi.resetModules`, so a
    // publisher installed by a previous test's render would still be holding
    // this one's owner (src/formatIntent.ts).
    resetFormatIntent()
  })

  afterEach(() => {
    delete window.ol
  })

  it("publishes the outline list and the active id to the shell", async () => {
    const calls = installShell()
    const id = await createOutline("Groceries")

    render(<Probe activeOutlineId={id} />)

    await waitFor(() => expect(lastOfType(calls, "setOutlines")).toBeDefined())
    expect(lastOfType(calls, "setOutlines")?.payload).toEqual({
      outlines: [{ id, name: "Groceries" }],
      activeId: id,
    })
  })

  it("republishes when an outline is renamed, so the native title follows", async () => {
    const calls = installShell()
    const id = await createOutline("Groceries")

    render(<Probe activeOutlineId={id} />)
    await waitFor(() => expect(lastOfType(calls, "setOutlines")).toBeDefined())

    await act(async () => {
      await db.outlines.update(id, { name: "Shopping" })
    })

    await waitFor(() => {
      const names = (lastOfType(calls, "setOutlines")?.payload as any).outlines
      expect(names).toEqual([{ id, name: "Shopping" }])
    })
  })

  it("runs the shell's commands", async () => {
    installShell()
    const onSelect = vi.fn()
    const onCreate = vi.fn()
    render(<Probe activeOutlineId={null} onSelect={onSelect} onCreate={onCreate} />)

    await sendCommand({ type: "new-outline" })
    expect(onCreate).toHaveBeenCalledTimes(1)

    await sendCommand({ type: "select-outline", id: "abc" })
    expect(onSelect).toHaveBeenCalledWith("abc")
  })

  it("ignores malformed and unknown commands rather than throwing at the shell", async () => {
    installShell()
    const onSelect = vi.fn()
    render(<Probe activeOutlineId={null} onSelect={onSelect} />)

    await sendCommand({ type: "select-outline" }) // no id
    await sendCommand({ type: "not-a-command" })
    expect(onSelect).not.toHaveBeenCalled()
  })

  it("stays inert in a browser — no query, no handler", async () => {
    await createOutline("Groceries")
    // The "no query" half, which used to be claimed by the title and asserted
    // by nothing. `useLiveQuery` runs its callback either way — the `isNative()`
    // ternary inside it (useNativeShell.ts:33-36) is what keeps a Dexie read
    // off every browser render, and a spy is the only thing that can see the
    // difference, since the hook renders nothing and the push it feeds is a
    // no-op in a browser regardless.
    const orderBy = vi.spyOn(db.outlines, "orderBy")
    const { unmount } = render(<Probe activeOutlineId={null} />)
    // Settled before asserting, and `waitFor` is the wrong tool for it: it
    // resolves on its first successful poll, and a negative expectation
    // succeeds immediately — before `useLiveQuery` has subscribed, let alone
    // run its querier. The assertion has to be made after the query would have
    // happened, not before.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(orderBy).not.toHaveBeenCalled()
    orderBy.mockRestore()

    // `window.ol` is absent, so there is nothing to register onto and nothing
    // downstream can be told about outlines. Weaker than it looks, and left
    // that way on purpose: `setNativeCommandHandler` returns early on a missing
    // `window.ol` all by itself (native.ts:65), so the command effect's own
    // `isNative()` guard cannot be distinguished from it without inventing a
    // `window.ol` shape the shell never produces. The guard that IS observable
    // here is the publisher's, asserted in the last test in this file.
    expect(window.ol).toBeUndefined()
    unmount()
  })

  it("states the edit menu on mount, then again whenever it changes", async () => {
    const calls = installShell()
    const owner = stubOwner([BOLD, { key: "clear", title: "Clear formatting" }])

    render(<Probe activeOutlineId={null} />)

    // The mount push is not incidental. `NativeBridge` is a `@StateObject`
    // whose cache outlives every page load (ios/OlApp/RootView.swift), and in
    // dev-server mode a fresh bundle routinely meets a binary that has been
    // running since the previous one (ios/README.md:20-23) — so the first thing
    // a page must do is overwrite whatever menu the last page left behind.
    expect(formatMenus(calls)).toEqual([{ surface: null, items: [] }])

    claimFormatOwner(owner)

    expect(formatMenus(calls)).toEqual([
      { surface: null, items: [] },
      {
        surface: "title",
        items: [BOLD, { key: "clear", title: "Clear formatting" }],
      },
    ])
  })

  it("pushes nothing when the state has not moved", async () => {
    // Typing is the case this exists for: both title views refresh from
    // `dispatchTransaction` on every keystroke, and with `items()`
    // unconditional the payload does not move for *any* selection change —
    // so the whole of typing a word, caret↔range flips included, must cost
    // zero IPC hops (§3).
    //
    // A dedupe rather than a timer, deliberately: `buildMenu(with:)` is
    // synchronous and reads a warm cache, so a trailing debounce can resolve
    // after the menu was already built and a leading throttle drops the final
    // state.
    const calls = installShell()
    const owner = stubOwner()
    render(<Probe activeOutlineId={null} />)
    claimFormatOwner(owner)
    expect(formatMenus(calls)).toHaveLength(2)

    refreshFormatMenu(owner.token)
    refreshFormatMenu(owner.token)

    expect(formatMenus(calls)).toHaveLength(2)
  })

  it("routes a format command to whoever owns the slot", async () => {
    installShell()
    const owner = stubOwner()
    render(<Probe activeOutlineId={null} />)
    claimFormatOwner(owner)

    await sendCommand({ type: "format", key: "bold" })
    expect(owner.run).toHaveBeenCalledExactlyOnceWith("bold")

    // Neither of these is validated by the hook, and that is the design: only
    // the current owner knows which verbs it published, so `runFormatIntent`
    // asks it rather than checking a list here (useNativeShell.ts:83-91). The
    // taps themselves are ordinary — the menu they came from is a cache that
    // outlives the page.
    await sendCommand({ type: "format", key: "clear" })
    await sendCommand({ type: "format" })
    await sendCommand({ type: "format", key: 42 })
    expect(owner.run).toHaveBeenCalledTimes(1)
  })

  it("survives a shell that rejects the message", async () => {
    // What a new bundle meets on an old binary: `NativeBridge` answers an
    // unrecognised type with an error string (ios/OlApp/NativeBridge.swift:94),
    // which comes back through `WKScriptMessageHandlerWithReply` as a REJECTED
    // promise. `void callNative(...)` would turn every push into an unhandled
    // rejection; `notifyNative` catches, and this is the assertion of that.
    //
    // **Both** pushes, and the outline list is not a formality here: it is the
    // older of the two and it was the one still on a bare `void callNative`.
    // §3's rule is flat for a reason — every web→native message in this app is
    // a message some binary out there has not learned yet.
    //
    // The assertion is process-level and negative, because there is nothing
    // else to look at: Node reports an unhandled rejection after the microtask
    // checkpoint, so the timeout below is what gives it a chance to fire.
    const unhandled = vi.fn()
    process.on("unhandledRejection", unhandled)
    const rejected: string[] = []
    window.ol = {
      native: true,
      call: async (type) => {
        rejected.push(type)
        throw new Error(`unknown message type: ${type}`)
      },
    }
    const id = await createOutline("Groceries")

    render(<Probe activeOutlineId={id} />)
    claimFormatOwner(stubOwner())
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })

    // Removed before the assertion, so a failure here cannot leave a listener
    // behind to blame the next test in this file.
    process.off("unhandledRejection", unhandled)
    expect(unhandled).not.toHaveBeenCalled()
    // Not vacuous: both message types really did reach the rejecting shell.
    expect(rejected).toContain("setFormatMenu")
    expect(rejected).toContain("setOutlines")
  })

  it("re-pushes a state whose previous push never landed", async () => {
    // The dedupe keeps a mirror of what the shell is believed to hold, and a
    // mirror that records a push as delivered before the promise settles is
    // wrong in the one direction that matters. Concretely: the shell rejects
    // `setFormatMenu` once — an old binary, a page mid-reload, a handler not
    // yet installed — and without the rollback `last` still says that state was
    // delivered, so the identical state that follows is suppressed and the
    // native menu stays whatever it was, indefinitely, until the state happens
    // to change to something else. Silent, and unrecoverable by retrying.
    const calls: string[] = []
    let reject = true
    window.ol = {
      native: true,
      call: async (type) => {
        calls.push(type)
        if (type === "setFormatMenu" && reject) throw new Error("no such type")
      },
    }
    const owner = stubOwner()
    render(<Probe activeOutlineId={null} />)

    claimFormatOwner(owner)
    // The rollback rides the rejection, so it lands on a microtask rather than
    // synchronously with the push.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    reject = false
    const before = calls.filter((type) => type === "setFormatMenu").length

    // The same state again — byte-identical, so a dedupe that believed the
    // first one landed would swallow this.
    refreshFormatMenu(owner.token)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })

    expect(
      calls.filter((type) => type === "setFormatMenu").length,
    ).toBeGreaterThan(before)

    // And the dedupe is still a dedupe once a push does land: this is what
    // stops the rollback from turning into "never dedupe anything".
    const settled = calls.filter((type) => type === "setFormatMenu").length
    refreshFormatMenu(owner.token)
    expect(calls.filter((type) => type === "setFormatMenu").length).toBe(settled)
  })

  it("does not let a stale rejection re-arm a push for a newer state", async () => {
    // The other half of the rollback, and the half with no symptom to notice.
    // Pushes settle out of order: a rejection for state A can arrive after
    // state B has already been pushed and accepted. An unconditional
    // `last = null` in that handler would discard B's bookkeeping and re-push
    // B on the next identical emit — harmless in isolation, but it is the
    // difference between "the mirror tracks the shell" and "the mirror is
    // occasionally cleared by unrelated history", and only the first of those
    // is a claim the dedupe can rest on. Hence the `last === body` guard.
    const calls: string[] = []
    let failNext = true
    window.ol = {
      native: true,
      call: async (type) => {
        calls.push(type)
        // Reject only the FIRST setFormatMenu, and do it late enough that a
        // second, different state has already been pushed and accepted.
        if (type === "setFormatMenu" && failNext) {
          failNext = false
          await new Promise((resolve) => setTimeout(resolve, 10))
          throw new Error("no such type")
        }
      },
    }
    const first = stubOwner()
    const second = stubOwner([{ key: "italic" as FormatKey, title: "Italic" }])
    render(<Probe activeOutlineId={null} />)

    claimFormatOwner(first) // pushed, will reject in 10ms
    claimFormatOwner(second) // pushed, resolves immediately — `last` is now B

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30))
    })
    const settled = calls.filter((type) => type === "setFormatMenu").length

    // B again, byte-identical. If A's late rejection had cleared `last`, this
    // would push a second time.
    refreshFormatMenu(second.token)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })

    expect(calls.filter((type) => type === "setFormatMenu").length).toBe(settled)
  })

  it("installs no publisher and consults no owner in a browser", async () => {
    // The browser no-op made concrete. `isNative()` gates the *subscription*,
    // so `setFormatPublisher` is never called, `emit` returns at its `if
    // (!publish)` and the owner — which every title view registers
    // unconditionally, one code path — is never asked a single question.
    const owner = stubOwner()
    render(<Probe activeOutlineId={null} />)

    claimFormatOwner(owner)

    expect(owner.active).not.toHaveBeenCalled()
    expect(owner.items).not.toHaveBeenCalled()
    expect(window.ol).toBeUndefined()
  })
})

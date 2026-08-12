// Guards for the module-level format slot (src/formatIntent.ts) — the part of
// ios/DESIGN-native-edit-menu.md Stage 2 that decides WHICH editor a verb
// tapped in the iOS callout reaches, and what the native side is told to put
// in the menu.
//
// Stub owners rather than real `EditorView`s, on purpose: this module imports
// nothing and knows nothing about ProseMirror, so a real view would only add
// noise to assertions about routing. The real adapter is covered in
// src/titleFormatOwner.test.ts and its wiring in src/components/
// TitleEditor.test.tsx.
//
// Module state survives between tests in a file — nothing here calls
// `vi.resetModules` — so every test drains the slot first, the same way
// titleViewRegistry.test.ts does (:19-22).
//
// What a green run here does NOT prove, stated so nobody reads it as more:
//
//  - **That anything reaches Swift.** `publish` is a spy. The `isNative()`
//    gate, the exact-string dedupe and the `window.ol.call` hop all live in
//    `useNativeShell` and are covered in src/hooks/useNativeShell.test.tsx;
//    decoding the payload is ios/Tests/main.swift; whether `buildMenu(with:)`
//    reads the resulting cache at presentation time is the simulator tap
//    checklist in ios/README.md and nothing in jsdom can stand in for it.
//
//  - **StrictMode's own double-invoke.** What StrictMode produces is a
//    publish→retract→publish ordering, and the interleaving that breaks — claim
//    A, claim B, then A's retraction — is asserted directly below. React
//    actually running the effect twice is React's behaviour, not this module's.

import { beforeEach, describe, expect, it, vi } from "vitest"
import {
  claimFormatOwner,
  refreshFormatMenu,
  releaseFormatOwner,
  resetFormatIntent,
  runFormatIntent,
  setFormatPublisher,
  type FormatKey,
  type FormatMenuItem,
  type FormatMenuState,
} from "./formatIntent"

const BOLD: FormatMenuItem = { key: "bold", title: "Bold" }

/**
 * A `FormatOwner` whose every method is a spy.
 *
 * `token: {}` is enough — the slot only ever compares it with `!==`, and using
 * a bare object here is what keeps these tests honest about that: nothing below
 * can accidentally pass an identity check by being "the same kind of thing".
 */
function stubOwner(
  surface: "title" | "body" = "title",
  items: FormatMenuItem[] = [BOLD],
) {
  return {
    token: {},
    surface,
    active: vi.fn(() => true),
    items: vi.fn(() => items),
    run: vi.fn((_key: FormatKey) => {}),
  }
}

/** Installs a recording publisher and hands back the states it received. */
function recordPublished(): FormatMenuState[] {
  const published: FormatMenuState[] = []
  setFormatPublisher((state) => {
    published.push(state)
  })
  return published
}

const INACTIVE: FormatMenuState = { surface: null, items: [] }

describe("formatIntent", () => {
  beforeEach(() => {
    resetFormatIntent()
  })

  it("keeps the newest claim when a stale owner releases", () => {
    // The single most valuable test in Stage 2, and the one whose failure is
    // invisible in production: StrictMode runs mount→unmount→mount, and the
    // virtualizer tears a scrolled-away row down *after* its successor has
    // already claimed, so "the previous owner's cleanup runs late" is the
    // normal case rather than the exotic one. An unconditional `owner = null`
    // in `releaseFormatOwner` passes every other test in this file and leaves
    // the callout offering verbs that silently do nothing.
    const published = recordPublished()
    const a = stubOwner("title")
    const b = stubOwner("body")

    claimFormatOwner(a)
    claimFormatOwner(b)
    releaseFormatOwner(a.token)

    // Still B's menu, and B's `run` — the release published nothing at all.
    expect(published.at(-1)?.surface).toBe("body")
    runFormatIntent("bold")
    expect(b.run).toHaveBeenCalledExactlyOnceWith("bold")
    expect(a.run).not.toHaveBeenCalled()
  })

  it("clears the slot for the owner that does hold it", () => {
    // The other half of the identity check: a *matching* release really does
    // retire the slot, and says so on the wire. This is what a title view's
    // teardown produces, and the native side has to hear it — a menu left
    // pointing at a destroyed view is exactly the stale-cache case §6 designs
    // out.
    const published = recordPublished()
    const owner = stubOwner()

    claimFormatOwner(owner)
    releaseFormatOwner(owner.token)

    expect(published.at(-1)).toEqual(INACTIVE)
    runFormatIntent("bold")
    expect(owner.run).not.toHaveBeenCalled()
  })

  it("ignores a refresh from a view that does not own the slot", () => {
    // Both title views over one fragment refresh from their own
    // `dispatchTransaction` (TitleEditor.tsx:690), so this runs on every
    // keystroke in the view that is NOT the owner. It must cost one `!==`:
    // no `items()`, no `active()`, no payload, no bridge hop.
    const owner = stubOwner()
    claimFormatOwner(owner)
    const published = recordPublished()
    published.length = 0
    owner.active.mockClear()
    owner.items.mockClear()

    refreshFormatMenu({})

    expect(published).toEqual([])
    expect(owner.active).not.toHaveBeenCalled()
    expect(owner.items).not.toHaveBeenCalled()
  })

  it("never consults the owner when no publisher is installed", () => {
    // The browser build, made concrete. `emit`'s `if (!publish) return` is the
    // entire cost of this feature outside the native shell — the owner is
    // registered unconditionally (one code path, TitleEditor.tsx:701-737) and
    // then never asked a question.
    const owner = stubOwner()

    claimFormatOwner(owner)

    expect(owner.active).not.toHaveBeenCalled()
    expect(owner.items).not.toHaveBeenCalled()

    // And the assertion is not vacuous: installing a publisher is what starts
    // the questions.
    recordPublished()
    expect(owner.active).toHaveBeenCalled()
  })

  it("states the current menu the moment a publisher is installed", () => {
    // Not an incidental emit. `NativeBridge` is a `@StateObject` that outlives
    // every page load (ios/OlApp/RootView.swift), so a freshly loaded bundle
    // has to overwrite whatever the previous page left in its cache — and in
    // dev-server mode that previous page may have been a different build.
    const owner = stubOwner("title", [BOLD, { key: "clear", title: "Clear" }])
    claimFormatOwner(owner)

    const published = recordPublished()

    expect(published).toEqual([
      { surface: "title", items: [BOLD, { key: "clear", title: "Clear" }] },
    ])
  })

  it("publishes an inactive menu, and asks no more, when the owner is not live", () => {
    // Nav mode and blur both arrive here. `active()` is consulted first and
    // short-circuits the rest, which is what stops a read-only row's selection
    // being read at all — and the payload is the same "contribute nothing"
    // shape a released slot produces, so the native side has one case to
    // handle rather than two.
    const owner = stubOwner()
    owner.active.mockReturnValue(false)
    const published = recordPublished()

    claimFormatOwner(owner)

    expect(published.at(-1)).toEqual(INACTIVE)
    expect(owner.items).not.toHaveBeenCalled()
  })

  it("hands the publisher every state — deduping is the publisher's job", () => {
    // Deliberate division of labour, and worth pinning because the obvious
    // "optimization" is to move the compare in here. It belongs where the
    // `last` string lives (useNativeShell.ts:63-69), scoped to one publisher
    // install, so a page reload always re-states its menu; a module-level
    // memo here would survive the reload and suppress that first push.
    //
    // What this module owes the publisher instead is a *stable serialization*
    // for an unchanged state, which is what makes an exact string compare a
    // sound dedupe rather than a source of missed updates.
    const owner = stubOwner()
    claimFormatOwner(owner)
    const published = recordPublished()
    published.length = 0

    refreshFormatMenu(owner.token)
    refreshFormatMenu(owner.token)

    expect(published).toHaveLength(2)
    expect(JSON.stringify(published[0])).toBe(JSON.stringify(published[1]))
  })

  it("declines a tap it cannot resolve, and never throws doing it", () => {
    // Every one of these is an ordinary state rather than a bug: the cache the
    // tap came from lives in a `NativeBridge` that outlives the page, and
    // `WebShell.send` fires the call into a detached `Task` whose only failure
    // path is a `#if DEBUG` print (ios/OlApp/WebShell.swift:57-81) — there is
    // no caller left to report a throw to, so there must not be one.
    const published = recordPublished()

    // No owner at all: nav mode, the template modal, or a row the virtualizer
    // has already unmounted.
    expect(() => runFormatIntent("bold")).not.toThrow()

    const owner = stubOwner("title", [BOLD])
    claimFormatOwner(owner)
    published.length = 0

    // A key this owner does not publish. The validation is against the OWNER's
    // list and not a module-level one precisely for this: the title publishes
    // five verbs and Stage 3's body will publish three, so a `clear` tapped
    // from a stale title menu must not reach the body's command table.
    runFormatIntent("clear")
    // A key no surface will ever publish.
    runFormatIntent("nonsense")
    // Not a string. `command.key` is whatever the shell put on the wire, and
    // the hook forwards it unvalidated (useNativeShell.ts:89-91).
    runFormatIntent(undefined)
    runFormatIntent(42)
    runFormatIntent(null)

    expect(owner.run).not.toHaveBeenCalled()
    // A declined tap changes nothing, so it must not cost a push either.
    expect(published).toEqual([])
  })

  it("declines a tap against an owner that is no longer live", () => {
    // The guard `active()` is here for, and the one the async cache makes
    // reachable: the slot is STICKY, so an owner keeps it across a blur and
    // across Escape into nav mode. Nothing else in this function would notice.
    // `items()` is unconditional now, so the published list cannot go stale in
    // a way the key check would catch, and the key check is all there was.
    //
    // No legitimate tap is lost to it: §11 G0.4 measured that presenting the
    // callout and tapping a row fire zero focusout and zero window blur, so a
    // real tap always finds the owner live. What this declines is a tap against
    // a menu the shell is still holding for an editor the user has left — the
    // cache lives in a `NativeBridge` that outlives the page.
    const owner = stubOwner()
    claimFormatOwner(owner)
    const published = recordPublished()
    published.length = 0
    // After the install's own emit, which legitimately asks a live owner for
    // its list — the assertions below are about the tap and nothing else.
    owner.items.mockClear()
    owner.active.mockReturnValue(false)

    runFormatIntent("bold")

    expect(owner.run).not.toHaveBeenCalled()
    // Asked before `items()`, not after: a dead owner must not be asked to
    // build a list, and on the title that means five `t` lookups per tap.
    expect(owner.items).not.toHaveBeenCalled()
    // And nothing pushed — a declined tap changed nothing.
    expect(published).toEqual([])
  })

  it("only lets the publisher that still holds the slot retire it", () => {
    // The same identity check `releaseFormatOwner` has, on the other slot in
    // this module, and it is StrictMode that makes it necessary rather than any
    // exotic race: the effect runs mount→unmount→mount, so install A, install
    // B, then A's cleanup is the ordinary dev ordering. An unconditional
    // `publish = null` there silences the bridge for the life of the page —
    // every later state is computed and thrown away, and the native menu simply
    // never changes again, with nothing to say why.
    const first: FormatMenuState[] = []
    const second: FormatMenuState[] = []
    const retireFirst = setFormatPublisher((state) => {
      first.push(state)
    })
    setFormatPublisher((state) => {
      second.push(state)
    })
    first.length = 0
    second.length = 0

    retireFirst()
    claimFormatOwner(stubOwner())

    expect(second.at(-1)?.surface).toBe("title")
    expect(first).toEqual([])
  })

  it("re-states the menu after a verb runs", () => {
    // Belt and braces rather than load-bearing, and the test says so: the
    // title's own `dispatchTransaction` already refreshes after every write, so
    // this push almost always dedupes to nothing in the publisher. It is here
    // so that `run` is not silently required to dispatch a transaction in order
    // to leave the cache consistent — a future owner that only sets
    // `storedMarks` would otherwise leave the menu describing the old state.
    const owner = stubOwner()
    claimFormatOwner(owner)
    const published = recordPublished()
    published.length = 0

    runFormatIntent("bold")

    expect(owner.run).toHaveBeenCalledExactlyOnceWith("bold")
    expect(published).toHaveLength(1)
  })
})

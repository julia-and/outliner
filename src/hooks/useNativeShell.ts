import { useEffect } from "react"
import { useLiveQuery } from "dexie-react-hooks"
import { db } from "../db"
import { isNative, notifyNative, setNativeCommandHandler } from "../native"
import { runFormatIntent, setFormatPublisher } from "../formatIntent"

/**
 * Keeps the native shell's chrome in sync with the web app, and runs the
 * commands it sends back. Inert in a browser — the Dexie query never runs, no
 * publisher is installed and no handler is registered.
 *
 * Both of the things it pushes are pushed rather than pulled. The outline list,
 * because Dexie already tells us when it changes and a pull would mean building
 * request plumbing on the Swift side to learn the same thing later. The edit
 * menu, because `buildMenu(with:)` is synchronous — UIKit gives the web side no
 * chance to answer a question at presentation time, so the answer has to be
 * waiting in a cache before the callout appears.
 */
export const useNativeShell = ({
  activeOutlineId,
  onSelect,
  onCreate,
}: {
  activeOutlineId: string | null
  onSelect: (id: string) => void
  onCreate: () => void
}) => {
  const outlines = useLiveQuery(
    () => (isNative() ? db.outlines.orderBy("createdAt").toArray() : []),
    [],
  )

  useEffect(() => {
    if (!outlines?.length) return
    // `notifyNative`, not `void callNative`, and the rule is flat for every
    // web→native push (ios/DESIGN-native-edit-menu.md §3): an unrecognised type
    // comes back as a *rejected* promise through
    // `WKScriptMessageHandlerWithReply`, so a bare `void` turns a message an
    // older binary has not learned yet into an unhandled rejection. Dev-server
    // mode runs a new bundle against yesterday's build as a matter of course
    // (ios/README.md:20-23). No `onFailure` here: unlike the menu below, this
    // effect keeps no mirror of what native believes — the next Dexie change
    // republishes the whole list from scratch.
    notifyNative("setOutlines", {
      outlines: outlines.map(({ id, name }) => ({ id, name })),
      activeId: activeOutlineId,
    })
  }, [outlines, activeOutlineId])

  // The native edit menu's contents. Installed once: `isNative()` cannot change
  // for the life of the page (`window.ol` is injected before any page script
  // runs, ios/OlApp/WebShell.swift:22-24), and the publisher closes over
  // nothing that can go stale — `formatIntent` owns the state, this only
  // serializes what it is handed.
  useEffect(() => {
    if (!isNative()) return
    // Dedupe, and deliberately not a timer. `buildMenu(with:)` is synchronous
    // and reads a warm cache, so a trailing debounce can resolve after the menu
    // was already built and a leading throttle drops the final state. An exact
    // string compare is the whole guard, and it is sound because `emit` builds
    // both of its payload shapes with their keys in the same order.
    //
    // `last` is scoped to the install rather than to the module, so the first
    // push after a page load always goes out: `NativeBridge` is a `@StateObject`
    // that outlives every dev-server reload, and a fresh bundle has to be able
    // to overwrite the menu the previous page left in it.
    let last: string | null = null
    return setFormatPublisher((state) => {
      const body = JSON.stringify(state)
      if (body === last) return
      // Assigned before the call and rolled back if the call fails, rather than
      // assigned after it succeeds. `last` has to move synchronously or a burst
      // of identical states — every keystroke inside a range refreshes the menu
      // — would each start their own hop before the first one settled, which is
      // the volume this dedupe exists to remove.
      //
      // The rollback is the part that is not optional. `last` is a mirror of
      // what the native cache is believed to hold; a push that never lands
      // leaves that belief false, and without the reset every identical state
      // afterwards is suppressed against a menu the shell never received. The
      // failure is not exotic — an older binary rejects an unknown message type
      // outright (ios/OlApp/NativeBridge.swift:93-94) — and it is silent, so
      // the symptom would be a menu that is simply wrong until the state
      // happens to change to something else.
      //
      // Guarded on `last === body` so a rollback cannot clobber a *newer*
      // state's bookkeeping: pushes settle out of order, and an older
      // rejection arriving after a newer success must not re-arm a push for a
      // state that is no longer current.
      last = body
      notifyNative("setFormatMenu", state, () => {
        if (last === body) last = null
      })
    })
  }, [])

  useEffect(() => {
    if (!isNative()) return
    return setNativeCommandHandler((command) => {
      switch (command.type) {
        case "new-outline":
          onCreate()
          break
        case "select-outline":
          if (typeof command.id === "string") onSelect(command.id)
          break
        // A module function on purpose: the editor this has to reach is inside
        // a virtualized row that App cannot see, so routing through
        // `formatIntent` is what keeps a live `EditorView` out of this closure
        // and out of the dep list. `key` is not validated here — only the
        // current owner knows which verbs it published, and `runFormatIntent`
        // asks it (src/formatIntent.ts).
        case "format":
          runFormatIntent(command.key)
          break
      }
    })
  }, [onCreate, onSelect])
}

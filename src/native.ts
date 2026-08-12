// Web side of the native shell bridge. See ios/README.md for the Swift half.
//
// `window.ol` is injected by the WKWebView before any page script, so it is
// absent in a browser and every export here degrades to a no-op. Only use
// `isNative()` where the *UI* should differ; plain calls are safe unguarded.

type Payload = Record<string, unknown>

export type NativeCommand = { type: string } & Payload

declare global {
  interface Window {
    ol?: {
      native?: boolean
      call?: (type: string, payload?: Payload) => Promise<unknown>
      onNativeCommand?: (command: NativeCommand) => void
    }
  }
}

export const isNative = () => window.ol?.native === true

/** Web → native. Resolves to whatever the Swift handler replied with. */
export const callNative = (type: string, payload?: Payload): Promise<unknown> =>
  window.ol?.call?.(type, payload) ?? Promise.resolve(undefined)

/**
 * Web → native for a message whose reply nobody reads.
 *
 * The rejection handler is the whole point. `NativeBridge` answers an
 * unrecognised type by returning an error string
 * (ios/OlApp/NativeBridge.swift:93-94), and the shell installs
 * `window.ol.call` as a bare `postMessage` on a `WKScriptMessageHandlerWith`
 * `Reply` (ios/OlApp/WebShell.swift:51-53), so that error comes back as a
 * *rejected promise*. `void callNative(...)` therefore turns every message a
 * binary does not know about into an unhandled rejection.
 *
 * That is not a hypothetical. Dev-server mode runs whatever the Vite server is
 * currently serving against whatever binary is installed on the device
 * (ios/README.md:20-23), so a new bundle talking to yesterday's build is the
 * normal state of things while a native feature is being brought up. A message
 * the shell has not learned yet must degrade to nothing happening.
 *
 * `onFailure` exists so that a caller keeping a mirror of what native believes
 * can un-believe it. Fire-and-forget is about the *reply* — nothing here reads
 * a value back — not about whether the message landed, and a cache that
 * records a push as delivered before the promise settles will suppress every
 * identical state after a push that never arrived. It stays optional, and it
 * stays inside this function, so that no call site is tempted back to a bare
 * `void callNative(...)` for want of a failure signal.
 */
export const notifyNative = (
  type: string,
  payload?: Payload,
  onFailure?: () => void,
): void => {
  void callNative(type, payload).catch(() => {
    // The failure itself is not reportable — there is no caller waiting and the
    // native side has already logged whatever it knows — but a caller may need
    // to know its own bookkeeping is now wrong.
    onFailure?.()
  })
}

/**
 * Native → web. One handler at a time — App owns it, because every command so
 * far mutates the state App holds.
 *
 * Returns its own unregister rather than accepting a null, and that is what
 * makes the slot identity-checked. Clearing it unconditionally is only safe
 * while there is exactly one registrant: with two, the loser's cleanup wipes
 * the winner's live handler and the app stops answering the native chrome
 * entirely, with nothing in the UI to say so. Same shape and same reasoning as
 * `unregisterTitleView` taking the view (src/titleViewRegistry.ts:34-43).
 */
export const setNativeCommandHandler = (
  handler: (command: NativeCommand) => void,
): (() => void) => {
  if (!window.ol) return () => {}
  window.ol.onNativeCommand = handler
  return () => {
    if (window.ol?.onNativeCommand !== handler) return
    window.ol.onNativeCommand = undefined
  }
}

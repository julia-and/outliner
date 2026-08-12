import React from "react"
import ReactDOM from "react-dom/client"
import { I18nProvider } from "@lingui/react"
import { i18n } from "./i18n"
import { App } from "./App"
import { initStore } from "./store"
import { isNative } from "./native"
import "./styles.css"

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").then((registration) => {
    const notifyUpdate = () => window.dispatchEvent(new Event("sw-update-available"))

    if (registration.waiting) {
      notifyUpdate()
    }

    registration.addEventListener("updatefound", () => {
      const newWorker = registration.installing
      if (!newWorker) return
      newWorker.addEventListener("statechange", () => {
        if (newWorker.state === "installed" && navigator.serviceWorker.controller) {
          notifyUpdate()
        }
      })
    })
  })
}

// Opens the `html[data-native]` block in styles.css — the focus-zoom and
// overscroll fixes, which must not reach a browser. Set here rather than from a
// component because it has to be true before first paint: a class toggled in an
// effect would let one frame render at the browser's geometry, and on device
// that frame is a visible jump.
//
// An attribute on <html>, not a class: `window.ol` is injected at
// documentStart, so `isNative()` is already answerable here, and <html> is the
// only element guaranteed to exist this early.
if (isNative()) document.documentElement.setAttribute("data-native", "")

const initPromise = initStore()

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <I18nProvider i18n={i18n}>
      <App initPromise={initPromise} />
    </I18nProvider>
  </React.StrictMode>,
)

import React, { useState, useEffect, useCallback } from "react"
import { t } from "@lingui/core/macro"
import { Trans } from "@lingui/react/macro"
import { Panel, Group, Separator } from "react-resizable-panels"
import {
  Moon,
  Sun,
  Cloud,
  CloudOff,
  RefreshCw,
} from "lucide-react"
import {
  getPanelLayout,
  setPanelLayout,
  getLayoutDirection,
  setLayoutDirection,
  getOutlineOnly,
  setOutlineOnly,
  getDarkMode,
  toggleDarkMode,
  db,
} from "../store"
import type { SyncState } from "dexie-cloud-addon"
import { getLocale, loadLocale, type Locale } from "../i18n"
import styles from "./SplitLayout.module.css"
import { KeyboardShortcuts } from "./KeyboardShortcuts"
import { SettingsMenu } from "./SettingsMenu"
type SyncStatePhase = SyncState["phase"]

interface SplitLayoutProps {
  left: React.ReactNode
  right: React.ReactNode
  outlineSwitcher?: React.ReactNode
  templateManager?: React.ReactNode
}

export const SplitLayout = ({ left, right, outlineSwitcher, templateManager }: SplitLayoutProps) => {
  const [direction, setDirection] = useState<"horizontal" | "vertical">(
    getLayoutDirection,
  )
  const [outlineOnly, setOutlineOnlyState] = useState(getOutlineOnly)
  const [darkMode, setDarkModeState] = useState(getDarkMode)
  const [syncPhase, setSyncPhase] = useState<SyncStatePhase>("initial")
  const [isLoggedIn, setIsLoggedIn] = useState(false)
  const [showShortcuts, setShowShortcuts] = useState(false)
  const [locale, setLocaleState] = useState<Locale>(getLocale)

  const handleLocaleChange = useCallback((e: React.ChangeEvent<HTMLSelectElement>) => {
    const next = e.target.value as Locale
    setLocaleState(next)
    loadLocale(next)
  }, [])

  useEffect(() => {
    const s1 = db.cloud.syncState.subscribe((s) => setSyncPhase(s.phase))
    const s2 = db.cloud.currentUser.subscribe((u) =>
      setIsLoggedIn(!!u.isLoggedIn),
    )
    return () => {
      s1.unsubscribe()
      s2.unsubscribe()
    }
  }, [])

  useEffect(() => {
    document.documentElement.dataset.theme = darkMode ? "dark" : "light"
  }, [darkMode])

  // Keep the toggle button in sync when dark mode is flipped elsewhere
  // (the command palette calls the same shared toggleDarkMode()).
  useEffect(() => {
    const sync = () => setDarkModeState(getDarkMode())
    window.addEventListener("ol-theme-change", sync)
    return () => window.removeEventListener("ol-theme-change", sync)
  }, [])

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const target = e.target as Element
      if (
        target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        (target as HTMLElement).isContentEditable
      )
        return
      if (e.key === "?") {
        e.preventDefault()
        setShowShortcuts((v) => !v)
      }
    }
    document.addEventListener("keydown", handler)
    return () => document.removeEventListener("keydown", handler)
  }, [])

  // Picking a split direction also leaves outline-only: the three buttons are
  // one 3-way control, and the direction stays stored so returning to a split
  // restores the orientation (and, via getPanelLayout, the pane sizes).
  const handleSetDirection = useCallback((next: "horizontal" | "vertical") => {
    setDirection(next)
    setLayoutDirection(next)
    setOutlineOnlyState(false)
    setOutlineOnly(false)
  }, [])

  const handleSetOutlineOnly = useCallback(() => {
    setOutlineOnlyState(true)
    setOutlineOnly(true)
  }, [])

  return (
    <div className={styles.container}>
      <div className={styles.toolbar}>
        {outlineSwitcher && (
          <>
            {outlineSwitcher}
            <div className={styles.divider} />
          </>
        )}
        {templateManager}
        <div className={styles.spacer} />
        <button
          onClick={toggleDarkMode}
          className={styles.button}
          title={darkMode ? t`Switch to Light Mode` : t`Switch to Dark Mode`}
        >
          {darkMode ? <Sun size={20} /> : <Moon size={20} />}
        </button>
        <SyncButton phase={syncPhase} isLoggedIn={isLoggedIn} />
        <div className={styles.divider} />
        <SettingsMenu
          direction={direction}
          onSetDirection={handleSetDirection}
          outlineOnly={outlineOnly}
          onSetOutlineOnly={handleSetOutlineOnly}
          locale={locale}
          onLocaleChange={handleLocaleChange}
          onOpenShortcuts={() => setShowShortcuts(true)}
          version={__COMMIT_HASH__}
        />
      </div>
      <KeyboardShortcuts
        open={showShortcuts}
        onClose={() => setShowShortcuts(false)}
      />
      <div className={styles.content}>
        {/* Outline-only drops the separator and the note Panel, so `right`
            never mounts — no Milkdown instance, no Y.Doc provider held open
            for a pane nobody can see. The Group and the outline Panel stay
            mounted either way: swapping the element type at this position
            would remount the outline pane and throw away its filter text and
            scroll position on every toggle. While the note pane is gone the
            single-panel layout is not persisted, so returning to a split
            still restores the sizes the user dragged. */}
        <Group
          orientation={direction}
          defaultLayout={getPanelLayout() ?? undefined}
          onLayoutChanged={outlineOnly ? undefined : setPanelLayout}
        >
          <Panel id="left" defaultSize="40%" minSize="20%">
            <div className={styles.paneContainer}>{left}</div>
          </Panel>
          {!outlineOnly && (
            <>
              <Separator className={styles.resizer} />
              <Panel id="right" minSize="20%">
                <div className={styles.paneContainer}>{right}</div>
              </Panel>
            </>
          )}
        </Group>
      </div>
    </div>
  )
}

function SyncButton({
  phase,
  isLoggedIn,
}: {
  phase: SyncStatePhase
  isLoggedIn: boolean
}) {
  const syncing = phase === "pushing" || phase === "pulling"
  const offline = phase === "offline" || phase === "error"

  const icon = syncing ? (
    <RefreshCw size={18} className={styles.spin} />
  ) : offline ? (
    <CloudOff size={18} />
  ) : (
    <Cloud size={18} />
  )

  const title = syncing
    ? t`Syncing…`
    : offline
      ? t`Offline`
      : isLoggedIn
        ? t`Synced`
        : t`Sign in to sync`

  return (
    <button
      className={styles.button}
      title={title}
      onClick={() => {
        if (isLoggedIn) {
          if (confirm(t`Sign out and stop syncing?`)) db.cloud.logout()
        } else {
          db.cloud.login()
        }
      }}
      style={
        isLoggedIn && !offline && !syncing
          ? { color: "var(--sync-ok)" }
          : undefined
      }
    >
      {icon}
      {!isLoggedIn && <span className={styles.syncLabel}><Trans>Sign in</Trans></span>}
    </button>
  )
}

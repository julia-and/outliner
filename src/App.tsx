import { useState, useEffect, useCallback, useMemo, useRef } from "react"
import { t } from "@lingui/core/macro"
import { Trans } from "@lingui/react/macro"
import * as Y from "yjs"
import { DexieYProvider } from "y-dexie"
import { useLiveQuery } from "dexie-react-hooks"
import { useOutline } from "./hooks/useOutline"
import { SplitLayout } from "./components/SplitLayout"
import { OutlineView } from "./components/OutlineView"
import { EditorView } from "./components/EditorView"
import { OutlineSwitcher } from "./components/OutlineSwitcher"
import {
  CommandPalette,
  type OutlineSearchApi,
} from "./components/CommandPalette"
import { TemplateManager } from "./components/TemplateManager"
import { ErrorBoundary } from "./components/ErrorBoundary"
import {
  db,
  getActiveOutlineId,
  setActiveOutlineId,
  createOutline,
  getAncestors,
  updateStyle,
  revealNode,
  consumeIsJustCreated,
} from "./store"
import { WelcomeScreen } from "./components/WelcomeScreen"
import { useNativeShell } from "./hooks/useNativeShell"

export const App = ({ initPromise }: { initPromise: Promise<boolean> }) => {
  const [ready, setReady] = useState(false)
  const [needsSetup, setNeedsSetup] = useState(false)
  const [activeOutlineId, setActiveOutlineIdState] = useState<string | null>(
    null,
  )
  const [updateAvailable, setUpdateAvailable] = useState(false)
  // The palette is a sibling of the workspace, not a descendant, so it cannot
  // reach the loaded outline through props or context. The workspace publishes
  // what the palette needs here and nulls it on unmount, which is also what
  // keeps a stale outline's nodes out of the palette while the next one loads.
  const searchApiRef = useRef<OutlineSearchApi | null>(null)

  useEffect(() => {
    initPromise.then((isFirstRun) => {
      setActiveOutlineIdState(getActiveOutlineId())
      setNeedsSetup(isFirstRun)
      setReady(true)
    })
  }, [initPromise])

  useEffect(() => {
    const handler = () => setUpdateAvailable(true)
    window.addEventListener("sw-update-available", handler)
    return () => window.removeEventListener("sw-update-available", handler)
  }, [])

  const handleUpdate = useCallback(async () => {
    const registration = await navigator.serviceWorker.getRegistration()
    registration?.waiting?.postMessage({ type: "SKIP_WAITING" })
    window.location.reload()
  }, [])

  // When cloud sync delivers outlines but we have no active outline yet, auto-select the first one
  useLiveQuery(async () => {
    if (!ready || activeOutlineId) return
    const first = await db.outlines.orderBy("createdAt").first()
    if (first) {
      setActiveOutlineIdState(first.id)
      setActiveOutlineId(first.id)
    }
  }, [ready, activeOutlineId])

  const handleSelectOutline = useCallback((id: string) => {
    setActiveOutlineIdState(id)
    setActiveOutlineId(id)
  }, [])

  const handleCreateLocal = useCallback(async (name: string) => {
    const id = await createOutline(name)
    setActiveOutlineId(id)
    setActiveOutlineIdState(id)
  }, [])

  const handleCreateUntitled = useCallback(
    () => void handleCreateLocal(t`Untitled`),
    [handleCreateLocal],
  )
  useNativeShell({
    activeOutlineId,
    onSelect: handleSelectOutline,
    onCreate: handleCreateUntitled,
  })

  if (!ready) {
    return (
      <SplitLayout
        left={
          <div style={{ padding: "20px", color: "var(--text-secondary)" }}>
            <Trans>Loading…</Trans>
          </div>
        }
        right={null}
      />
    )
  }

  if (needsSetup && !activeOutlineId) {
    return <WelcomeScreen onCreateLocal={handleCreateLocal} />
  }

  return (
    <>
      <OutlineLoader
        outlineId={activeOutlineId}
        onSelectOutline={handleSelectOutline}
        searchApiRef={searchApiRef}
      />
      <CommandPalette
        onSelectOutline={handleSelectOutline}
        activeOutlineId={activeOutlineId}
        searchApiRef={searchApiRef}
      />
      {updateAvailable && <UpdateBanner onUpdate={handleUpdate} />}
    </>
  )
}

// Manual refresh by design: an auto-reload would interrupt typing in the
// editor and the user can keep working on a stale bundle indefinitely.
// Users who dismiss this banner get the new build on their next page load.
const UpdateBanner = ({ onUpdate }: { onUpdate: () => void }) => (
  <div
    style={{
      position: "fixed",
      bottom: "16px",
      left: "50%",
      transform: "translateX(-50%)",
      background: "var(--bg-primary)",
      border: "1px solid var(--border)",
      borderRadius: "8px",
      padding: "10px 16px",
      display: "flex",
      alignItems: "center",
      gap: "12px",
      boxShadow: "0 4px 12px var(--popover-shadow)",
      fontSize: "13px",
      color: "var(--text-primary)",
      zIndex: 9999,
      whiteSpace: "nowrap",
    }}
  >
    <Trans>A new version is available.</Trans>
    <button
      onClick={onUpdate}
      style={{
        background: "var(--resizer-active)",
        color: "#fff",
        border: "none",
        borderRadius: "5px",
        padding: "4px 12px",
        fontSize: "13px",
        cursor: "pointer",
        fontFamily: "inherit",
      }}
    >
      <Trans>Refresh</Trans>
    </button>
  </div>
)

const OutlineLoader = ({
  outlineId,
  onSelectOutline,
  searchApiRef,
}: {
  outlineId: string | null
  onSelectOutline: (id: string) => void
  searchApiRef: React.RefObject<OutlineSearchApi | null>
}) => {
  const outline = useLiveQuery(
    () => (outlineId ? db.outlines.get(outlineId) : undefined),
    [outlineId],
  )
  const doc = outline?.content
  const [loaded, setLoaded] = useState(false)

  useEffect(() => {
    if (!doc) {
      setLoaded(false)
      return
    }
    const provider = DexieYProvider.load(doc, { gracePeriod: 1000 })
    let active = true
    provider.whenLoaded.then(() => {
      if (active) setLoaded(true)
    })
    return () => {
      active = false
      setLoaded(false)
      DexieYProvider.release(doc)
    }
  }, [doc])

  const switcher = (
    <OutlineSwitcher activeOutlineId={outlineId} onSelect={onSelectOutline} />
  )

  if (!loaded || !outline) {
    // Keep the toolbar identical to the loaded state (same switcher +
    // template button) so switching outlines doesn't shift toolbar layout
    // for the frame or two the new doc takes to load.
    return (
      <SplitLayout
        outlineSwitcher={switcher}
        templateManager={<TemplateManager />}
        left={
          <div style={{ padding: "20px", color: "var(--text-secondary)" }}>
            <Trans>Loading…</Trans>
          </div>
        }
        right={null}
      />
    )
  }

  return (
    <OutlineWorkspace
      outlineId={outlineId!}
      outlineDoc={doc!}
      onSelectOutline={onSelectOutline}
      searchApiRef={searchApiRef}
    />
  )
}

const OutlineWorkspace = ({
  outlineId,
  outlineDoc,
  onSelectOutline,
  searchApiRef,
}: {
  outlineId: string
  outlineDoc: Y.Doc
  onSelectOutline: (id: string) => void
  searchApiRef: React.RefObject<OutlineSearchApi | null>
}) => {
  const isNewRef = useRef(consumeIsJustCreated(outlineId))
  const templatesData = useLiveQuery(
    () => db.templates.orderBy("createdAt").toArray(),
    [],
  )
  const templates = useMemo(() => templatesData ?? [], [templatesData])
  const templatesById = useMemo(
    () => new Map(templates.map((t) => [t.id, t])),
    [templates],
  )
  const getTemplateContent = useCallback(
    (id: string) => templatesById.get(id)?.content,
    [templatesById],
  )
  const getTemplates = useCallback(() => templates, [templates])

  const outlineContainerRef = useRef<HTMLDivElement>(null)
  const focusOutline = useCallback(
    () => outlineContainerRef.current?.focus(),
    [],
  )
  // Scoped to the note pane. The outline is `left` in SplitLayout, i.e. earlier
  // in document order, so a bare ".ProseMirror" now finds the *title* editor of
  // whichever row is active and `nav.focus-editor` focuses the title instead of
  // the note.
  const focusEditor = useCallback(
    () =>
      document
        .querySelector<HTMLElement>(".editor-inner .ProseMirror")
        ?.focus(),
    [],
  )

  const outline = useOutline(
    outlineDoc,
    isNewRef.current,
    getTemplateContent,
    focusEditor,
  )
  const getNodes = useCallback(() => outline.nodes, [outline.nodes])
  const activeNode =
    outline.nodes.find((n) => n.id === outline.activeId) ?? null
  // The snapshot, not the Y.Map: the records hold no title any more, and keying
  // the memo on the Y.Map (a stable reference) also left breadcrumbs stale
  // after a rename.
  const ancestors = useMemo(
    () =>
      outline.activeId ? getAncestors(outline.nodeMap, outline.activeId) : [],
    [outline.nodeMap, outline.activeId],
  )

  // `nodeMap` is every node, not `nodes` (the flattened *visible* rows), so the
  // palette finds matches inside collapsed subtrees — which is the whole point
  // of searching from there rather than from the pane's filter box. Jumping
  // expands the way in; the scroll happens in OutlineView, which owns the
  // virtualizer.
  const { nodeMap, setActiveId } = outline
  useEffect(() => {
    searchApiRef.current = {
      nodeMap,
      jumpTo: (id: string) => {
        revealNode(outlineDoc, id)
        setActiveId(id)
      },
    }
    return () => {
      searchApiRef.current = null
    }
  }, [searchApiRef, nodeMap, setActiveId, outlineDoc])

  return (
    <SplitLayout
      outlineSwitcher={
        <OutlineSwitcher
          activeOutlineId={outlineId}
          onSelect={onSelectOutline}
        />
      }
      templateManager={<TemplateManager />}
      left={
        <OutlineView
          outlineDoc={outlineDoc}
          nodes={outline.nodes}
          activeId={outline.activeId}
          mode={outline.mode}
          setActiveId={outline.setActiveId}
          setMode={outline.setMode}
          handleKeyDown={outline.handleKeyDown}
          handlePasteEvent={outline.handlePasteEvent}
          stopCapturing={outline.stopCapturing}
          undoManager={outline.undoManager}
          templates={templates}
          containerRef={outlineContainerRef}
        />
      }
      right={
        <ErrorBoundary key={outline.activeId ?? "none"}>
          <EditorView
            activeId={outline.activeId}
            activeNode={activeNode}
            ancestors={ancestors}
            updateStyle={(id, style) => updateStyle(outlineDoc, id, style)}
            onNavigate={outline.setActiveId}
            getTemplates={getTemplates}
            getNodes={getNodes}
            onFocusOutline={focusOutline}
            outlineDoc={outlineDoc}
          />
        </ErrorBoundary>
      }
    />
  )
}

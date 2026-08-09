import { useRef, useState } from "react"
import classNames from "classnames"
import { t } from "@lingui/core/macro"
import type * as Y from "yjs"
import type { EditorView } from "@milkdown/prose/view"
import { OutletNode, NodeStyle } from "../types"
import { NodeIcon } from "./NodeIcon"
import { IconPickerPanel } from "./IconPickerPanel"
import { Popover } from "./Popover"
import { TitleSegments } from "./OutlineRow"
import { localColorVars } from "../utils/palette"
import type { TitleToggleKey } from "../titleCommands"
import { TitleEditor, TitleKeyHandlers } from "./TitleEditor"
import styles from "./NoteHeader.module.css"

interface NoteHeaderProps {
  node: OutletNode
  /**
   * The outline doc. The header binds the *same* `Y.XmlFragment` as the
   * outline row does — two live views over one fragment stay in sync, which is
   * the whole point of moving titles into Yjs. Without it the header falls
   * back to read-only segments.
   */
  outlineDoc?: Y.Doc
  undoManager?: Y.UndoManager
  onUpdateStyle: (id: string, style: Partial<NodeStyle>) => void
  syncStyle?: boolean
}

export const NoteHeader = ({
  node,
  outlineDoc,
  undoManager,
  onUpdateStyle,
  syncStyle = true,
}: NoteHeaderProps) => {
  const [pickerOpen, setPickerOpen] = useState(false)
  const viewRef = useRef<EditorView | null>(null)
  const s = node.style

  const containerStyle = syncStyle
    ? {
        color: s.color,
        backgroundColor: s.backgroundColor,
        ...localColorVars(s.color, s.backgroundColor),
      }
    : undefined

  const titleStyle = syncStyle
    ? {
        fontWeight: s.bold ? 700 : undefined,
        fontStyle: s.italic ? "italic" : undefined,
        textDecoration: s.strikethrough ? "line-through" : undefined,
      }
    : undefined

  const handlers: TitleKeyHandlers = {
    // The header has no nav/insert mode, so "confirm" and "cancel" are both
    // just "stop editing". Escape still reaches .editor-outer's own handler —
    // ProseMirror preventDefaults but never stops propagation — so it goes on
    // focusing the outline, as it always has.
    exitInsert: () => viewRef.current?.dom.blur(),
    // Tab keeps moving focus here. Indenting the note you are reading from its
    // own header is not a thing anyone asked for.
    rowStyleOn: (key: TitleToggleKey) => key !== "code" && s[key] === true,
  }

  return (
    <div className={styles.header} style={containerStyle}>
      <Popover
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        placement="bottom-start"
        trigger={
          <button
            className={styles.iconBtn}
            title={t`Change icon`}
            style={
              s.icon
                ? { color: s.iconColor ?? "var(--text-secondary)" }
                : undefined
            }
          >
            {s.icon ? (
              <NodeIcon name={s.icon} size={28} />
            ) : (
              <span className={styles.iconPlaceholder} />
            )}
          </button>
        }
      >
        <IconPickerPanel
          nodeStyle={s}
          onSelectIcon={(name) => {
            onUpdateStyle(node.id, { icon: name })
          }}
          onRemoveIcon={() => {
            onUpdateStyle(node.id, { icon: undefined, iconColor: undefined })
            setPickerOpen(false)
          }}
          onSelectColor={(color) => {
            onUpdateStyle(node.id, { iconColor: color })
          }}
        />
      </Popover>

      {outlineDoc ? (
        <TitleEditor
          // Keyed on the node: the header follows the active note, and the
          // bound fragment has to follow with it.
          key={node.id}
          doc={outlineDoc}
          nodeId={node.id}
          editable
          // The header is always editable, so without this every note switch
          // would pull focus out of the outline and into the title.
          autoFocus={false}
          handlers={handlers}
          undoManager={undoManager}
          ariaLabel={t`Note title`}
          placeholder={t`Untitled`}
          viewRef={viewRef}
          style={
            syncStyle
              ? {
                  fontWeight: s.bold ? 700 : undefined,
                  fontStyle: s.italic ? "italic" : undefined,
                }
              : undefined
          }
          className={classNames(
            styles.titleEditor,
            // `text-decoration` cannot be switched off by a descendant, so
            // row-level strikethrough is a class rather than part of the
            // inline style above — see the CSS.
            syncStyle && s.strikethrough && styles.struck,
            // Marks are a second layer over the same title, so "sync title
            // style" has to switch them off too or the setting stops meaning
            // what it says.
            !syncStyle && styles.noSync,
          )}
        />
      ) : node.title === "" ? (
        <span className={styles.titleText} style={titleStyle}>
          <span className={styles.placeholder}>{t`Untitled`}</span>
        </span>
      ) : (
        <TitleSegments
          title={node.title}
          marks={syncStyle ? node.titleMarks : undefined}
          strikethrough={syncStyle && s.strikethrough}
          className={styles.titleText}
          style={titleStyle}
        />
      )}
    </div>
  )
}

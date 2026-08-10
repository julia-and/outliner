import { useEffect, useRef, type MouseEvent } from "react"
import { t } from "@lingui/core/macro"
import { Trans } from "@lingui/react/macro"
import { useLingui } from "@lingui/react"
import classNames from "classnames"
import { MarkAttributes, NodeStyle } from "../types"
import { TemplateRow } from "../store"
import { colorLabel, COLOR_PALETTE, PRESETS } from "../utils/palette"
import {
  FONT_FAMILY_KEYS,
  FONT_FAMILY_LABELS,
  FontFamilyKey,
  fontStack,
} from "../utils/fonts"
import styles from "./FormatPanel.module.css"

export type ToggleKey = "bold" | "italic" | "strikethrough" | "code"

interface FormatPanelProps {
  /** Opened from the keyboard: move focus into the panel on mount. */
  autoFocus?: boolean
  nodeStyle: NodeStyle
  hasChildren: boolean
  /**
   * Merged attributes of the live title selection, or `undefined` when the row
   * has no title editor mounted. Presence is what tells the panel which layer
   * a plain click edits: with an editor the actions write a mark on the
   * selection (or arm `storedMarks` at a collapsed caret), without one they
   * write the row's NodeStyle. `{}` therefore means "there is a selection and
   * it carries no formatting" — very different from `undefined`.
   *
   * Shift+click is the row-and-children layer either way; that is the only
   * thing Shift has ever meant here.
   */
  selectionAttributes?: MarkAttributes
  onToggle: (key: ToggleKey, recursive: boolean) => void
  onClearFormat: (recursive: boolean) => void
  onSetColor: (color: string | undefined, recursive: boolean) => void
  onSetBackground: (color: string | undefined, recursive: boolean) => void
  /** Range-only: NodeStyle has no font family, so this needs a selection. */
  onSetFontFamily: (key: FontFamilyKey | undefined) => void
  onApplyPreset: (
    preset: { color: string; backgroundColor: string },
    recursive: boolean,
  ) => void
  onCopyMarkdown?: () => void
  templates?: TemplateRow[]
  defaultChildTemplateId?: string
  onSetDefaultChildTemplate?: (id: string | null) => void
}

// Keeps the click from moving focus out of the title editor. Without it the
// contenteditable blurs, ProseMirror's selectionchange handling dispatches a
// selection transaction, and `storedMarks` is null by the time the command
// runs — so "bold, then type" silently does nothing.
//
// It goes on the buttons one by one and never on the panel: on the container
// it would also swallow the mousedown that opens the template <select>.
const keepFocus = (e: MouseEvent) => e.preventDefault()

export const FormatPanel = ({
  autoFocus,
  nodeStyle,
  hasChildren,
  selectionAttributes,
  onToggle,
  onClearFormat,
  onSetColor,
  onSetBackground,
  onSetFontFamily,
  onApplyPreset,
  onCopyMarkdown,
  templates,
  defaultChildTemplateId,
  onSetDefaultChildTemplate,
}: FormatPanelProps) => {
  const { i18n } = useLingui()
  // Opened from the keyboard the panel has to take focus, or Tab would walk the
  // page behind it and Escape would never reach floating-ui's dismiss handler.
  const panelRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!autoFocus) return
    panelRef.current
      ?.querySelector<HTMLElement>("button:not([disabled])")
      ?.focus()
  }, [autoFocus])
  const hasSelection = selectionAttributes !== undefined
  // What the buttons report: the selection's own attributes when a range is
  // live, the row style otherwise. NodeStyle carries no `code`/`fontFamily`,
  // so those read as undefined without a selection — which is correct, they
  // are range-only actions.
  const active: MarkAttributes = selectionAttributes ?? nodeStyle

  const toggleTitle = hasSelection
    ? t`Click to apply to the selected text, or the whole title`
    : t`Click to toggle (Shift+click to apply to children)`
  const rangeOnlyTitle = t`Select text in the title first`

  return (
    <div className={styles.panel} ref={panelRef}>
      <div className={styles.section}>
        <div className={styles.sectionLabel}>
          <Trans>Text Format</Trans>
        </div>
        <div className={styles.formatRow}>
          <button
            className={classNames(
              styles.formatBtn,
              active.bold && styles.active,
            )}
            onMouseDown={keepFocus}
            onClick={(e) => onToggle("bold", e.shiftKey)}
            aria-label={t`Bold`}
            title={toggleTitle}
          >
            <strong>B</strong>
          </button>
          <button
            className={classNames(
              styles.formatBtn,
              active.italic && styles.active,
            )}
            onMouseDown={keepFocus}
            onClick={(e) => onToggle("italic", e.shiftKey)}
            aria-label={t`Italic`}
            title={toggleTitle}
          >
            <em>I</em>
          </button>
          <button
            className={classNames(
              styles.formatBtn,
              active.strikethrough && styles.active,
            )}
            onMouseDown={keepFocus}
            onClick={(e) => onToggle("strikethrough", e.shiftKey)}
            aria-label={t`Strikethrough`}
            title={toggleTitle}
          >
            <span style={{ textDecoration: "line-through" }}>S</span>
          </button>
          <button
            className={classNames(
              styles.formatBtn,
              active.code && styles.active,
            )}
            onMouseDown={keepFocus}
            onClick={(e) => onToggle("code", e.shiftKey)}
            disabled={!hasSelection}
            aria-label={t`Inline code`}
            title={hasSelection ? toggleTitle : rangeOnlyTitle}
          >
            <code className={styles.codeGlyph}>{"</>"}</code>
          </button>
          <button
            className={styles.clearBtn}
            onMouseDown={keepFocus}
            onClick={(e) => onClearFormat(e.shiftKey)}
          >
            <Trans>Clear all</Trans>
          </button>
        </div>
      </div>

      <div className={styles.divider} />

      <div className={styles.section}>
        <div className={styles.sectionLabel}>
          <Trans>Text Color</Trans>
        </div>
        <div className={styles.swatchRow}>
          {COLOR_PALETTE.map((color) => (
            <button
              key={color}
              className={classNames(
                styles.swatch,
                active.color === color && styles.swatchSelected,
              )}
              style={{ background: color }}
              onMouseDown={keepFocus}
              onClick={(e) =>
                onSetColor(
                  active.color === color ? undefined : color,
                  e.shiftKey,
                )
              }
              aria-label={t`Text color: ${colorLabel(color)}`}
              title={colorLabel(color)}
            />
          ))}
        </div>
      </div>

      <div className={styles.divider} />

      <div className={styles.section}>
        <div className={styles.sectionLabel}>
          <Trans>Background Color</Trans>
        </div>
        <div className={styles.swatchRow}>
          {COLOR_PALETTE.map((color) => (
            <button
              key={color}
              className={classNames(
                styles.swatch,
                active.backgroundColor === color && styles.swatchSelected,
              )}
              style={{ background: color }}
              onMouseDown={keepFocus}
              onClick={(e) =>
                onSetBackground(
                  active.backgroundColor === color ? undefined : color,
                  e.shiftKey,
                )
              }
              aria-label={t`Background color: ${colorLabel(color)}`}
              title={colorLabel(color)}
            />
          ))}
        </div>
      </div>

      <div className={styles.divider} />

      <div className={styles.section}>
        <div className={styles.sectionLabel}>
          <Trans>Font</Trans>
        </div>
        <div className={styles.fontGrid}>
          {FONT_FAMILY_KEYS.map((key) => {
            const label = i18n._(FONT_FAMILY_LABELS[key])
            return (
              <button
                key={key}
                className={classNames(
                  styles.fontBtn,
                  active.fontFamily === key && styles.active,
                )}
                style={{ fontFamily: fontStack(key) }}
                onMouseDown={keepFocus}
                onClick={() =>
                  onSetFontFamily(active.fontFamily === key ? undefined : key)
                }
                disabled={!hasSelection}
                title={hasSelection ? label : rangeOnlyTitle}
              >
                {label}
              </button>
            )
          })}
        </div>
      </div>

      <div className={styles.divider} />

      <div className={styles.section}>
        <div className={styles.sectionLabel}>
          <Trans>Presets</Trans>
        </div>
        <div className={styles.presetGrid}>
          {PRESETS.map((preset) => (
            <button
              key={preset.label}
              className={styles.presetChip}
              style={{
                color: preset.color,
                backgroundColor: preset.backgroundColor,
              }}
              onMouseDown={keepFocus}
              onClick={(e) => onApplyPreset(preset, e.shiftKey)}
            >
              {preset.label}
            </button>
          ))}
        </div>
      </div>

      {onSetDefaultChildTemplate && (
        <>
          <div className={styles.divider} />
          <div className={styles.section}>
            <div className={styles.sectionLabel}>
              <Trans>Default child template</Trans>
            </div>
            <select
              className={styles.templateSelect}
              value={defaultChildTemplateId ?? ""}
              onChange={(e) =>
                onSetDefaultChildTemplate(e.target.value || null)
              }
            >
              <option value="">{t`None`}</option>
              {(templates ?? []).map((template) => (
                <option key={template.id} value={template.id}>
                  {template.name}
                </option>
              ))}
            </select>
          </div>
        </>
      )}

      {onCopyMarkdown && (
        <>
          <div className={styles.divider} />
          <div className={styles.section}>
            <button
              className={styles.actionBtn}
              onMouseDown={keepFocus}
              onClick={onCopyMarkdown}
            >
              <Trans>Copy as Markdown</Trans>
            </button>
          </div>
        </>
      )}

      {hasSelection ? (
        <div className={styles.hint}>
          <Trans>Formatting applies to the selected text, or the whole title</Trans>
        </div>
      ) : (
        hasChildren && (
          <div className={styles.hint}>
            <Trans>Hold Shift to apply to children</Trans>
          </div>
        )
      )}
    </div>
  )
}

import { memo, useCallback, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'

interface Props {
  /** Class applied while the text is clamped. */
  className: string
  /** Class applied once the user expands the text. */
  expandedClassName: string
  /** Class for the show more/less toggle button. */
  toggleClassName: string
  /**
   * Changes to this value re-run the overflow measurement. Use the underlying text so the
   * measurement is redone when the content changes, but not on unrelated parent re-renders.
   */
  measureKey: string
  children: ReactNode
}

/**
 * Text block that clamps to a few lines and reveals a "Show more" toggle only when the
 * content actually overflows.
 *
 * The overflow test (`scrollHeight > clientHeight`) forces a synchronous layout, so it is
 * deliberately confined to a layout effect keyed on the content. The previous implementation
 * did this from an inline `ref` callback, whose identity changed every render — React
 * therefore detached and re-attached the ref for every item on every render, forcing one
 * reflow per message per render and calling setState during commit. With a long prompt
 * history that blocked the main thread on every keystroke elsewhere in the page.
 *
 * Expansion state is local so toggling one block doesn't re-render the whole page.
 */
function ClampedText({ className, expandedClassName, toggleClassName, measureKey, children }: Props) {
  const ref = useRef<HTMLDivElement | null>(null)
  const [expanded, setExpanded] = useState(false)
  const [overflowing, setOverflowing] = useState(false)

  useLayoutEffect(() => {
    setExpanded(false)
  }, [measureKey])

  // Whether the text overflows depends on the element's width and the current font scale, not
  // just the text, so a one-off measurement would leave a stale (or missing) toggle after a
  // window resize or a font-size change. A ResizeObserver re-measures only when the box
  // actually changes, instead of on every render like the previous inline-ref approach.
  useLayoutEffect(() => {
    const el = ref.current
    // Only meaningful while clamped — an expanded block never overflows, and the toggle is
    // shown unconditionally in that state.
    if (!el || expanded) return
    const measure = () => setOverflowing(el.scrollHeight > el.clientHeight + 1)
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [measureKey, expanded])

  const toggle = useCallback(() => setExpanded((v) => !v), [])

  return (
    <>
      <div ref={ref} className={expanded ? expandedClassName : className}>
        {children}
      </div>
      {(expanded || overflowing) && (
        <button className={toggleClassName} onClick={toggle}>
          {expanded ? '▾ Show less' : '▸ Show more'}
        </button>
      )}
    </>
  )
}

export default memo(ClampedText)

import { useLayoutEffect, useRef } from 'react'

/**
 * A ref that always holds the latest value. Effects that should re-run only when an id
 * changes (not on every 30s data refresh) read the rest of the object from here. It is
 * updated in a layout effect, which runs before ordinary effects, so they see the current
 * value; and the ref object is stable, so depending on it never re-runs anything.
 */
export function useLatest<T>(value: T): { readonly current: T } {
  const ref = useRef(value)
  useLayoutEffect(() => {
    ref.current = value
  })
  return ref
}

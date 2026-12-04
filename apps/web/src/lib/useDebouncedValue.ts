/** A value that follows `value` only after it has stopped changing for `delayMs`. */
import { useEffect, useState } from 'react'

/**
 * Debounce a fast-changing value (typing) before it drives something slower (a
 * server query). The first render returns `value` unchanged.
 */
export function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value)
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs)
    return () => clearTimeout(timer)
  }, [value, delayMs])
  return debounced
}

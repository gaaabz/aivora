import { type RefObject, useEffect, useRef, useState } from "react"

const PRELOAD_MARGIN = "400px"

export function useNear<T extends HTMLElement>(
  scroller: string,
): { readonly ref: RefObject<T | null>; readonly near: boolean } {
  const ref = useRef<T>(null)
  const [near, setNear] = useState(false)
  useEffect(() => {
    const element = ref.current
    if (element === null) return
    const observer = new IntersectionObserver(
      (entries) => setNear(entries.at(-1)?.isIntersecting ?? false),
      {
        root: element.closest(`[data-slot-name=${scroller}]`),
        rootMargin: PRELOAD_MARGIN,
      },
    )
    observer.observe(element)
    return () => observer.disconnect()
  }, [scroller])
  return { ref, near }
}

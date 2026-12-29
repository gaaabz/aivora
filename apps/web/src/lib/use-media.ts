import { useSyncExternalStore } from "react"

import { isRemote } from "@/remote/only-on-computer"

function useRemoteMedia(query: string): boolean {
  const matches = (): boolean =>
    isRemote() && typeof matchMedia === "function" && matchMedia(query).matches
  const subscribe = (listener: () => void): (() => void) => {
    const media = matchMedia(query)
    media.addEventListener("change", listener)
    return () => media.removeEventListener("change", listener)
  }
  return useSyncExternalStore(subscribe, matches, matches)
}

export function usePhone(): boolean {
  return useRemoteMedia("(width < 48rem)")
}

export function useTouch(): boolean {
  return useRemoteMedia("(pointer: coarse)")
}

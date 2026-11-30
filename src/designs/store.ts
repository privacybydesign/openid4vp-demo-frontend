import { useSyncExternalStore } from "react"
import type { Design, StoredDesign } from "./model"
import { newId, parseDesign } from "./model"

// My scenarios, in this browser's localStorage: every change is saved as it is
// made. Only this browser has them; a share link moves one elsewhere.

const KEY = "sessionTool.designs"
const EVENT = "sessionTool.designs"

function read(): StoredDesign[] {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "[]") as unknown
    if (!Array.isArray(raw)) return []
    return raw.flatMap((r) => {
      const d = parseDesign(r)
      const id = (r as { id?: unknown }).id
      if (!d || typeof id !== "string") return []
      const savedAt = Number((r as { savedAt?: unknown }).savedAt) || 0
      const origin = (r as { origin?: unknown }).origin
      return [{ ...d, id, savedAt, ...(origin === "copy" || origin === "shared" ? { origin } : {}) }]
    })
  } catch {
    return []
  }
}

let cache: StoredDesign[] | null = null

function all(): StoredDesign[] {
  if (!cache) cache = read()
  return cache
}

function write(list: StoredDesign[]) {
  cache = list
  try {
    localStorage.setItem(KEY, JSON.stringify(list))
  } catch {
    // Private mode or full: kept for this page only.
  }
  window.dispatchEvent(new Event(EVENT))
}

function subscribe(onChange: () => void) {
  const fromOtherTab = (e: StorageEvent) => {
    if (e.key === KEY) {
      cache = null
      onChange()
    }
  }
  window.addEventListener(EVENT, onChange)
  window.addEventListener("storage", fromOtherTab)
  return () => {
    window.removeEventListener(EVENT, onChange)
    window.removeEventListener("storage", fromOtherTab)
  }
}

export function useDesigns(): StoredDesign[] {
  return useSyncExternalStore(subscribe, all)
}

export function getDesign(id: string): StoredDesign | undefined {
  return all().find((d) => d.id === id)
}

// Newest first in the sidebar: a new design goes on top.
export function createDesign(design: Design, origin?: StoredDesign["origin"]): StoredDesign {
  const stored: StoredDesign = { ...design, id: newId("d"), savedAt: Date.now(), ...(origin ? { origin } : {}) }
  write([stored, ...all()])
  return stored
}

export function saveDesign(id: string, design: Design) {
  write(all().map((d) => (d.id === id ? { ...design, id, savedAt: Date.now(), ...(d.origin ? { origin: d.origin } : {}) } : d)))
}

// Returns what undo needs: the design and where it was.
export function deleteDesign(id: string): { design: StoredDesign; index: number } | null {
  const list = all()
  const index = list.findIndex((d) => d.id === id)
  if (index < 0) return null
  write(list.filter((d) => d.id !== id))
  return { design: list[index], index }
}

export function restoreDesign(design: StoredDesign, index: number) {
  const list = all().filter((d) => d.id !== design.id)
  list.splice(Math.min(index, list.length), 0, design)
  write(list)
}

export function storageSize(): number {
  try {
    return (localStorage.getItem(KEY) ?? "").length
  } catch {
    return 0
  }
}

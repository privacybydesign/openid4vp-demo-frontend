import type { Design } from "./model"
import { parseDesign } from "./model"

// A design in a link: `?design=1.<base64url>`, the design's JSON deflated. The
// "1." is the format, so a link keeps opening after the format changes. Nothing
// is uploaded; the link is the whole design. The built requests are not in it:
// the receiver builds those with their own catalogue.

const PREFIX = "1."

function toBase64Url(bytes: Uint8Array): string {
  let s = ""
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}

function fromBase64Url(text: string): Uint8Array {
  const s = atob(text.replace(/-/g, "+").replace(/_/g, "/"))
  return Uint8Array.from(s, (c) => c.charCodeAt(0))
}

// Through a (de)compression stream, giving up past `max` bytes out: a small link
// can't unpack into something huge.
async function pipe(bytes: Uint8Array, stream: CompressionStream | DecompressionStream, max = Infinity): Promise<Uint8Array | null> {
  const reader = new Blob([bytes as BlobPart]).stream().pipeThrough(stream).getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.length
    if (size > max) {
      await reader.cancel()
      return null
    }
    chunks.push(value)
  }
  const out = new Uint8Array(size)
  let at = 0
  for (const c of chunks) {
    out.set(c, at)
    at += c.length
  }
  return out
}

// The design without anything that only means something in this browser.
export function portable(design: Design): Design {
  const { v, title, description, lookFor, request, setup, copiedFrom } = design
  return { v, title, description, lookFor, request, setup, ...(copiedFrom ? { copiedFrom } : {}) }
}

export async function encodeDesign(design: Design): Promise<string> {
  const json = new TextEncoder().encode(JSON.stringify(portable(design)))
  return PREFIX + toBase64Url((await pipe(json, new CompressionStream("deflate-raw")))!)
}

// Up to 1 MB unpacked: a design is a few kB, so anything bigger isn't one.
const MAX = 1 << 20

export async function decodeDesign(text: string): Promise<Design | null> {
  if (!text.startsWith(PREFIX)) return null
  try {
    const bytes = await pipe(fromBase64Url(text.slice(PREFIX.length)), new DecompressionStream("deflate-raw"), MAX)
    if (!bytes) return null
    return parseDesign(JSON.parse(new TextDecoder().decode(bytes)))
  } catch {
    return null
  }
}

export async function shareUrl(design: Design): Promise<string> {
  const url = new URL(window.location.origin + window.location.pathname)
  url.searchParams.set("design", await encodeDesign(design))
  return url.toString()
}

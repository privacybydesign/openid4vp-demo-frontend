import type { CardId, Values } from "../scenarios/types"
import { CARD_BY_ID } from "../scenarios/cards"

// The claims of a card, in the protocol-neutral terms a design uses: the card's
// value keys from the catalogue ("givenName", "city"). Where each one ends up in a
// source is not written down twice; it is read off the catalogue's own mapping
// functions: change one value, and see which IRMA attribute and which SD-JWT VC
// claim change with it.

export type ClaimPath = (string | number | null)[]

export interface ClaimDef {
  key: string
  label: string
  // The irma-demo attribute, or null when the type lacks it.
  irma: string | null
  // The path in the Veramo SD-JWT VC (VCDM puts it under credentialSubject), or null.
  dcql: ClaimPath | null
}

const MARK = "\u0000design\u0000"

// "givenName" -> "Given name", "over18" -> "Over 18".
export function claimLabel(key: string): string {
  const words = key.replace(/([a-z])([A-Z0-9])/g, "$1 $2").toLowerCase()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

// Every leaf of a JSON value, by path, array positions included.
function leaves(value: unknown, path: ClaimPath = [], out: [ClaimPath, unknown][] = []): [ClaimPath, unknown][] {
  if (Array.isArray(value)) value.forEach((v, i) => leaves(v, [...path, i], out))
  else if (value && typeof value === "object") for (const [k, v] of Object.entries(value)) leaves(v, [...path, k], out)
  else out.push([path, value])
  return out
}

const pathKey = (p: ClaimPath) => JSON.stringify(p)

// Where value `key` ends up in what `map` makes: the first output carrying a marked
// value or, for values the source turns into something else (yes -> true), the
// first that changes with it. Only outputs the card already has count, so a value
// that only renames things (licence categories) maps to nothing. The first is
// the plain one: a licence's expiry date, not every category's that copies it.
// Array positions become null, "any element".
function follows(map: (v: Values) => unknown, values: Values, key: string): ClaimPath | null {
  const before = new Map(leaves(map(values)).map(([p, v]) => [pathKey(p), v]))
  const changed = (v: Values) => leaves(map(v)).filter(([p]) => before.has(pathKey(p)))
  const marked = changed({ ...values, [key]: MARK + values[key] })
  let hit = marked.find(([, v]) => typeof v === "string" && v.includes(MARK))
  if (!hit) {
    const flipped = values[key] === "yes" ? "no" : values[key] === "no" ? "yes" : `${values[key]}x`
    hit = changed({ ...values, [key]: flipped }).find(([p, v]) => before.get(pathKey(p)) !== v)
  }
  return hit ? hit[0].map((s) => (typeof s === "number" ? null : s)) : null
}

const cache = new Map<CardId, ClaimDef[]>()

export function claimsOf(card: CardId): ClaimDef[] {
  const hit = cache.get(card)
  if (hit) return hit
  const def = CARD_BY_ID[card]
  const claims = Object.keys(def.values).map((key) => ({
    key,
    label: claimLabel(key),
    irma: def.irma ? (follows(def.irma.attributes, def.values, key)?.[0] as string | undefined) ?? null : null,
    dcql: def.veramo ? follows(def.veramo.data, def.values, key) : null,
  }))
  cache.set(card, claims)
  return claims
}

export function claimOf(card: CardId, key: string): ClaimDef | undefined {
  return claimsOf(card).find((c) => c.key === key)
}

// What a value becomes in a source: IRMA dates are day-first, SD-JWT VC booleans
// are booleans. Read off the same mapping functions.
export function irmaValue(card: CardId, key: string, attribute: string, value: string): string {
  const def = CARD_BY_ID[card]
  return def.irma!.attributes({ ...def.values, [key]: value })[attribute] ?? value
}

export function dcqlValue(card: CardId, key: string, path: ClaimPath, value: string): unknown {
  const def = CARD_BY_ID[card]
  const found = leaves(def.veramo!.data({ ...def.values, [key]: value })).find(
    ([p]) => pathKey(p.map((s) => (typeof s === "number" ? null : s))) === pathKey(path)
  )
  return found ? found[1] : value
}

import type { CardId, Values } from "../scenarios/types"
import { CARD_BY_ID } from "../scenarios/cards"

// A scenario someone designed in the editor, independent of IRMA and DCQL: a tree
// of cards and "one of" groups, in the catalogue's own terms. compile.ts turns it
// into a Scenario with a native request per protocol. Stored in this browser
// (store.ts) and shareable as a link (share.ts).

export interface ClaimRule {
  // any: just disclose it; is: it must have this value; oneof: one of these
  // values (comma-separated; IRMA can only require the first).
  mode: "any" | "is" | "oneof"
  value: string
}

export interface CardBlock {
  id: string
  type: "card"
  card: CardId
  // Keyed by the catalogue's value key. None: ask for the card itself.
  claims: Record<string, ClaimRule>
  // DCQL `multiple`: the wallet may share several of this card.
  multiple?: boolean
}

// Several cards that go together, as one option of a "one of": DCQL's option with
// several credential ids, IRMA's inner con with several credentials.
export interface AllBlock {
  id: string
  type: "all"
  children: CardBlock[]
}

export type Option = CardBlock | AllBlock

export interface GroupBlock {
  id: string
  type: "one"
  name: string
  // The wallet may share none of the options.
  optional: boolean
  children: Option[]
}

export type Block = CardBlock | GroupBlock

export interface SetupCard {
  id: string
  card: CardId
  // Overrides on the catalogue's example values.
  values: Values
  state?: "revoked" | "expired"
}

export interface Design {
  v: 1
  title: string
  description: string
  lookFor: string[]
  // All of these.
  request: Block[]
  setup: SetupCard[]
  // The built-in scenario this started as a copy of.
  copiedFrom?: string
}

export interface StoredDesign extends Design {
  id: string
  savedAt: number
  origin?: "copy" | "shared"
}

export function newId(prefix: string): string {
  return prefix + Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => b.toString(16).padStart(2, "0")).join("")
}

export function emptyDesign(): Design {
  return { v: 1, title: "Untitled scenario", description: "", lookFor: [], request: [], setup: [] }
}

// The cards of an option: one, or the cards that go together.
export function optionCards(option: Option): CardBlock[] {
  return option.type === "card" ? [option] : option.children
}

// Every card block in the tree, groups' options included.
export function allCards(request: Block[]): CardBlock[] {
  return request.flatMap((b) => (b.type === "card" ? [b] : b.children.flatMap(optionCards)))
}

export function ruleValues(rule: ClaimRule): string[] {
  const values = rule.mode === "is" ? [rule.value.trim()] : rule.value.split(",").map((v) => v.trim())
  return values.filter(Boolean)
}

const isObject = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x)
const str = (x: unknown, fallback = "") => (typeof x === "string" ? x : fallback)
// Own keys only: a link could name "toString", which every object answers to.
const own = (o: object, key: string) => Object.prototype.hasOwnProperty.call(o, key)
const known = (card: unknown): card is CardId => typeof card === "string" && own(CARD_BY_ID, card)

function parseCard(raw: unknown): CardBlock | null {
  if (!isObject(raw) || raw.type !== "card" || !known(raw.card)) return null
  const claims: Record<string, ClaimRule> = {}
  if (isObject(raw.claims)) {
    for (const [key, rule] of Object.entries(raw.claims)) {
      if (!own(CARD_BY_ID[raw.card].values, key) || !isObject(rule)) continue
      const mode = rule.mode === "is" || rule.mode === "oneof" ? rule.mode : "any"
      claims[key] = { mode, value: str(rule.value) }
    }
  }
  return { id: str(raw.id, newId("b")), type: "card", card: raw.card, claims, ...(raw.multiple === true ? { multiple: true } : {}) }
}

function parseOption(raw: unknown): Option | null {
  if (isObject(raw) && raw.type === "all") {
    const children = Array.isArray(raw.children) ? raw.children.map(parseCard).filter((c): c is CardBlock => !!c) : []
    return { id: str(raw.id, newId("a")), type: "all", children }
  }
  return parseCard(raw)
}

function parseBlock(raw: unknown): Block | null {
  if (isObject(raw) && raw.type === "one") {
    const children = Array.isArray(raw.children) ? raw.children.map(parseOption).filter((c): c is Option => !!c) : []
    return { id: str(raw.id, newId("g")), type: "one", name: str(raw.name), optional: raw.optional === true, children }
  }
  return parseCard(raw)
}

function parseSetup(raw: unknown): SetupCard | null {
  if (!isObject(raw) || !known(raw.card)) return null
  const values: Values = {}
  if (isObject(raw.values)) for (const [k, v] of Object.entries(raw.values)) if (typeof v === "string") values[k] = v
  const state = raw.state === "revoked" || raw.state === "expired" ? raw.state : undefined
  return { id: str(raw.id, newId("s")), card: raw.card, values, ...(state ? { state } : {}) }
}

// A design read from storage, a link or a file: rebuilt field by field, keeping
// only cards and claims the catalogue knows, so the editor and the compiler can
// trust it whatever was in the input.
export function parseDesign(raw: unknown): Design | null {
  if (!isObject(raw) || raw.v !== 1 || !Array.isArray(raw.request) || !Array.isArray(raw.setup)) return null
  const d = raw as Partial<Design>
  return {
    v: 1,
    title: str(d.title) || "Untitled scenario",
    description: str(d.description),
    lookFor: Array.isArray(d.lookFor) ? d.lookFor.filter((l) => typeof l === "string") : [],
    request: raw.request.map(parseBlock).filter((b): b is Block => !!b),
    setup: raw.setup.map(parseSetup).filter((s): s is SetupCard => !!s),
    ...(typeof d.copiedFrom === "string" ? { copiedFrom: d.copiedFrom } : {}),
  }
}

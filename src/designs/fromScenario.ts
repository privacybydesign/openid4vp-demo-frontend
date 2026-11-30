import type { CardId, CardInstance, Scenario } from "../scenarios/types"
import { CARD_BY_ID, CARDS, veramoVct, veramoVcdmType } from "../scenarios/cards"
import { walletFor } from "../scenarios/index"
import type { Variant } from "../scenarios/index"
import type { Block, CardBlock, ClaimRule, Design, Option, SetupCard } from "./model"
import { newId } from "./model"
import { claimsOf } from "./claims"

// "Edit a copy" of a built-in scenario: its request read back into blocks, using
// the claim map in reverse. What the editor has no block for is left out, and
// listed, so the copy says what it lost.

export interface Copied {
  design: Design
  lost: string[]
}

const byIrmaCredential = new Map(CARDS.filter((c) => c.irma).map((c) => [c.irma!.credential, c.id]))
const byVct = new Map<string, CardId>()
for (const c of CARDS) {
  if (c.veramo) {
    byVct.set(veramoVct(c), c.id)
    byVct.set(JSON.stringify(veramoVcdmType(c)), c.id)
  }
  if (c.pbdf) byVct.set(c.pbdf.credential, c.id)
}

// The cards of one option: a card, or several that go together.
function asOption(cards: CardBlock[]): Option | null {
  if (cards.length === 0) return null
  return cards.length === 1 ? cards[0] : { id: newId("a"), type: "all", children: cards }
}

const cardBlock = (card: CardId, claims: Record<string, ClaimRule> = {}, multiple = false): CardBlock => ({
  id: newId("b"),
  type: "card",
  card,
  claims,
  ...(multiple ? { multiple: true } : {}),
})

function rule(values: unknown[] | undefined, mode?: "is"): ClaimRule {
  if (!values?.length) return { mode: "any", value: "" }
  const text = values.map((v) => (v === true ? "yes" : v === false ? "no" : String(v)))
  return { mode: mode ?? (text.length > 1 ? "oneof" : "is"), value: text.join(", ") }
}

// --- IRMA -----------------------------------------------------------------------

type IrmaAttribute = string | { type: string; value?: string | null }

function irmaCards(con: IrmaAttribute[], lost: string[]): CardBlock[] {
  const blocks = new Map<string, CardBlock>()
  for (const attr of con) {
    const id = typeof attr === "string" ? attr : attr.type
    const parts = id.split(".")
    const credential = parts.slice(0, 3).join(".")
    const card = byIrmaCredential.get(credential)
    if (!card) {
      lost.push(`${credential}: not in the card catalogue`)
      continue
    }
    const block = blocks.get(credential) ?? cardBlock(card)
    blocks.set(credential, block)
    if (parts.length < 4) continue // the credential itself
    const claim = claimsOf(card).find((c) => c.irma === parts[3])
    if (!claim) {
      lost.push(`${id}: no card value maps to it`)
      continue
    }
    const value = typeof attr === "string" ? undefined : attr.value
    // IRMA dates are day-first; the design keeps the catalogue's form.
    const plain = value && /^\d\d-\d\d-\d{4}$/.test(value) ? value.split("-").reverse().join("-") : value
    block.claims[claim.key] = rule(plain ? [plain] : undefined, "is")
  }
  return [...blocks.values()]
}

function fromIrma(request: Record<string, unknown>, lost: string[]): Block[] {
  if (String(request["@context"]).includes("/issuance/")) lost.push("the cards it issues after disclosing")
  const disclose = (request.disclose ?? []) as IrmaAttribute[][][]
  const blocks: Block[] = []
  for (const discon of disclose) {
    const optional = discon.some((con) => con.length === 0)
    const options = discon.filter((con) => con.length > 0).map((con) => irmaCards(con, lost))
    if (!optional && options.length === 1) {
      blocks.push(...options[0])
      continue
    }
    blocks.push({ id: newId("g"), type: "one", name: "", optional, children: options.map(asOption).filter((o): o is Option => !!o) })
  }
  return blocks
}

// --- DCQL -----------------------------------------------------------------------

interface Query {
  id: string
  meta?: { vct_values?: string[]; type_values?: string[][]; doctype_value?: string }
  claims?: { path: unknown[]; values?: unknown[] }[]
  multiple?: boolean
}

function dcqlCard(q: Query, lost: string[]): CardBlock | null {
  const key = q.meta?.vct_values?.[0] ?? (q.meta?.type_values?.[0] ? JSON.stringify(q.meta.type_values[0]) : undefined)
  const card = key ? byVct.get(key) : undefined
  if (!card) {
    lost.push(`${q.id}: ${q.meta?.doctype_value ? "an mdoc" : "a credential"} the editor has no card for`)
    return null
  }
  const block = cardBlock(card, {}, !!q.multiple)
  for (const c of q.claims ?? []) {
    const path = c.path[0] === "credentialSubject" ? c.path.slice(1) : c.path
    const claim = claimsOf(card).find((d) => d.dcql && JSON.stringify(d.dcql) === JSON.stringify(path))
    if (!claim) {
      lost.push(`${q.id}: claim ${path.join(".")}`)
      continue
    }
    block.claims[claim.key] = rule(c.values)
  }
  return block
}

function fromDcql(query: { credentials?: Query[]; credential_sets?: { options: string[][]; required?: boolean }[] }, lost: string[]): Block[] {
  const cards = new Map<string, CardBlock>()
  for (const q of query.credentials ?? []) {
    const block = dcqlCard(q, lost)
    if (block) cards.set(q.id, block)
  }
  if (!query.credential_sets) return [...cards.values()]
  return query.credential_sets.flatMap((s): Block[] => {
    const optional = s.required === false
    const options = s.options.map((ids) => ids.map((id) => cards.get(id)).filter((b): b is CardBlock => !!b))
    if (!optional && options.length === 1) return options[0]
    return [{ id: newId("g"), type: "one", name: "", optional, children: options.map(asOption).filter((o): o is Option => !!o) }]
  })
}

// --- the copy ---------------------------------------------------------------------

export function copyScenario(scenario: Scenario, variant: Variant): Copied {
  const lost: string[] = []
  const request =
    variant === "irma"
      ? fromIrma(scenario.irma!.request as Record<string, unknown>, lost)
      : fromDcql(scenario.dcql!.query({}) as Parameters<typeof fromDcql>[0], lost)
  const wallet = walletFor(scenario, variant)
  const instances: CardInstance[] = [...wallet.before, ...wallet.during.flatMap((g) => g.cards)]
  if (wallet.during.length) lost.push("which cards are added during the session (they're in the setup now)")
  const setup: SetupCard[] = instances.map((i) => ({ id: newId("s"), card: i.card, values: { ...i.values }, ...(i.state ? { state: i.state } : {}) }))
  for (const b of request) if (b.type === "one" && !b.name) b.name = b.children.map((o) => (o.type === "card" ? [o] : o.children).map((c) => CARD_BY_ID[c.card].name).join(" + ")).join(" or ")
  return {
    design: {
      v: 1,
      title: scenario.title,
      description: scenario.description,
      lookFor: [...scenario.lookFor],
      request,
      setup,
      copiedFrom: scenario.id,
    },
    lost: [...new Set(lost)],
  }
}

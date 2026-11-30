import type { CardInstance, FormatChoice, Scenario } from "../scenarios/types"
import { CARD_BY_ID } from "../scenarios/cards"
import { dcql, icred, irmaDisclosure, set, veramoQ } from "../scenarios/build"
import type { Claim, CredentialSet } from "../scenarios/build"
import type { Block, CardBlock, Design, Option } from "./model"
import { optionCards, ruleValues } from "./model"
import { claimOf, dcqlValue, irmaValue } from "./claims"

// A design, as each protocol says it, exactly or not at all: anything a protocol
// can't express (a card or claim it lacks, a choice of values, several of a
// card) makes that variant unavailable, with every reason listed. No variant
// runs a nearby request in its place.

export interface Built {
  request: object | null
  // Why there is no request; empty when there is one.
  problems: string[]
}

const result = (request: object, problems: string[]): Built => (problems.length ? { request: null, problems } : { request, problems })

type IrmaAttribute = string | { type: string; value: string }

const names = (cards: CardBlock[]) => cards.map((c) => CARD_BY_ID[c.card].name).join(" + ")

function irmaCon(block: CardBlock, problems: string[]): IrmaAttribute[] {
  const def = CARD_BY_ID[block.card]
  if (!def.irma) {
    problems.push(`${def.name} has no irma-demo credential.`)
    return []
  }
  if (block.multiple) problems.push(`${def.name}: IRMA can't ask for several of a card.`)
  const con: IrmaAttribute[] = []
  for (const [key, rule] of Object.entries(block.claims)) {
    const claim = claimOf(block.card, key)
    if (!claim) continue
    if (!claim.irma) {
      problems.push(`${def.name}: ${claim.label} isn't in irma-demo.`)
      continue
    }
    const type = `${def.irma.credential}.${claim.irma}`
    const values = rule.mode === "any" ? [] : ruleValues(rule)
    if (values.length > 1) problems.push(`${def.name}: IRMA can require one value of ${claim.label}, not a choice of ${values.length}.`)
    con.push(values.length ? { type, value: irmaValue(block.card, key, claim.irma, values[0]) } : type)
  }
  // Nothing asked of it: the credential itself.
  return con.length ? con : [icred(block.card)]
}

function emptyProblem(block: Block): string | null {
  if (block.type === "card") return null
  if (block.children.length === 0) return `“${block.name || "One of"}” has no options yet.`
  return block.children.some((o) => o.type === "all" && o.children.length === 0) ? `“${block.name || "One of"}” has an All of without cards.` : null
}

// One option as an inner con: its cards' attributes together. IRMA allows at most
// one credential type in a con that isn't a singleton.
function irmaOption(option: Option, problems: string[]): IrmaAttribute[] {
  const cards = optionCards(option)
  const con = cards.flatMap((c) => irmaCon(c, problems))
  const nonSingletons = [...new Set(cards.filter((c) => CARD_BY_ID[c.card].irma && !CARD_BY_ID[c.card].irma!.singleton).map((c) => c.card))]
  if (nonSingletons.length > 1) {
    problems.push(`${names(cards)}: an IRMA option may hold only one card that isn't a singleton (${nonSingletons.map((c) => CARD_BY_ID[c].name).join(", ")}).`)
  }
  return con
}

export function buildIrma(design: Design): Built {
  if (design.request.length === 0) return { request: null, problems: ["Nothing is asked yet."] }
  const problems: string[] = []
  const disclose: IrmaAttribute[][][] = []
  for (const block of design.request) {
    const empty = emptyProblem(block)
    if (empty) problems.push(empty)
    const cons = (block.type === "card" ? [block] : block.children).map((o) => irmaOption(o, problems))
    disclose.push(block.type === "one" && block.optional ? [[], ...cons] : cons)
  }
  return result(irmaDisclosure(disclose), [...new Set(problems)])
}

function dcqlCredential(block: CardBlock, id: string, formats: FormatChoice, problems: string[]): object | null {
  const def = CARD_BY_ID[block.card]
  if (!def.veramo) {
    problems.push(`${def.name} has no Veramo credential.`)
    return null
  }
  const claims: Claim[] = []
  for (const [key, rule] of Object.entries(block.claims)) {
    const claim = claimOf(block.card, key)
    if (!claim) continue
    if (!claim.dcql) {
      problems.push(`${def.name}: ${claim.label} isn't in its SD-JWT VC.`)
      continue
    }
    const path = claim.dcql
    const values = rule.mode === "any" ? [] : ruleValues(rule)
    claims.push(values.length ? { path, values: values.map((v) => dcqlValue(block.card, key, path, v)) } : { path })
  }
  return veramoQ(id, block.card, claims, formats, { multiple: block.multiple, noClaims: claims.length === 0 })
}

// The query for the operator's formats.
export function buildDcql(design: Design, formats: FormatChoice = {}): Built {
  if (design.request.length === 0) return { request: null, problems: ["Nothing is asked yet."] }
  const problems: string[] = []
  const used = new Map<string, number>()
  const idFor = (block: CardBlock) => {
    const n = (used.get(block.card) ?? 0) + 1
    used.set(block.card, n)
    return n === 1 ? block.card : `${block.card}_${n}`
  }
  const credentials: object[] = []
  const sets: CredentialSet[] = []
  for (const block of design.request) {
    const empty = emptyProblem(block)
    if (empty) problems.push(empty)
    const options = (block.type === "card" ? [block] : block.children).map((option) =>
      optionCards(option).map((card) => {
        const id = idFor(card)
        const query = dcqlCredential(card, id, formats, problems)
        if (query) credentials.push(query)
        return id
      })
    )
    sets.push(set(options, !(block.type === "one" && block.optional)))
  }
  // Only cards, each required: the plain list says it; credential sets add nothing.
  const plain = design.request.every((b) => b.type === "card")
  return result(dcql(credentials, plain ? undefined : sets), [...new Set(problems)])
}

export function designScenarioId(id: string): string {
  return `mine:${id}`
}

// A design as a scenario the scenario page can run. DCQL goes to the Veramo
// verifier, which can ask for every card the editor offers, in both formats.
export function compileDesign(design: Design, id: string): Scenario {
  const irma = buildIrma(design)
  const dcqlBuilt = buildDcql(design)
  const before: CardInstance[] = design.setup.map((s) => {
    const values = Object.fromEntries(Object.entries(s.values).filter(([k, v]) => v !== CARD_BY_ID[s.card].values[k]))
    return { card: s.card, ...(Object.keys(values).length ? { values } : {}), ...(s.state ? { state: s.state } : {}) }
  })
  return {
    id: designScenarioId(id),
    group: "mine",
    title: design.title,
    description: design.description,
    prototypeFrame: "",
    wallet: { before, during: [], absent: [] },
    ...(irma.request ? { irma: { request: irma.request, status: "native" as const } } : {}),
    ...(dcqlBuilt.request
      ? {
          dcql: {
            source: "veramo" as const,
            query: (formats: FormatChoice) => buildDcql(design, formats).request!,
            during: "upFront" as const,
            status: "native" as const,
          },
        }
      : {}),
    unavailable: {
      ...(irma.request ? {} : { irma: irma.problems.join(" ") }),
      ...(dcqlBuilt.request ? {} : { dcql: dcqlBuilt.problems.join(" ") }),
    },
    expected: "",
    lookFor: design.lookFor.filter((l) => l.trim()),
  }
}

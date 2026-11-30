import type { FormatChoice, VeramoFormat } from "./scenarios/types"
import type { SessionOptions } from "./scenarios/run"
import { defaultOptions } from "./scenarios/run"
import type { Variant } from "./scenarios/index"
import { findScenario } from "./scenarios/index"
import type { LinkForm } from "./walletLink"

// Where the tool is, as kept in the URL. The Playground keeps its own URL
// (`?tab=…`, unchanged from before scenarios existed), so any link with `tab` in it
// lands on the Playground: old links still work.

export type Route =
  | { view: "scenario"; scenario: string }
  // One of my scenarios, run on the scenario page; and the same one in the editor.
  // The run page's URL carries the design too (`data`), so it can be copied as a
  // link, and runs in a browser that doesn't have it (Yivi's in-app one).
  | { view: "mine"; id: string; data?: string }
  | { view: "editor"; id: string }
  // A design someone shared: `?design=1.…`, the design itself.
  | { view: "shared"; data: string }
  | { view: "cards" }
  | { view: "coverage" }
  | { view: "playground" }

export interface UrlState {
  route: Route
  variant?: Variant
  formats: FormatChoice
  options: SessionOptions
  linkForm: LinkForm
}

const LINK_FORMS: LinkForm[] = ["scheme", "universal", "universal-staging"]
// open.staging.yivi.app: the scenarios run against staging.
export const DEFAULT_LINK_FORM: LinkForm = "universal-staging"

export function readUrl(search = window.location.search): UrlState {
  const p = new URLSearchParams(search)
  const linkParam = p.get("link") as LinkForm | null
  const linkForm = linkParam && LINK_FORMS.includes(linkParam) ? linkParam : DEFAULT_LINK_FORM
  const defaults = defaultOptions()
  const options: SessionOptions = {
    kind: p.get("kind") === "sign" ? "sign" : defaults.kind,
    pairing: p.get("pairing") === "on",
    returnTo: (["none", "website", "inapp", "email", "phone"] as const).find((r) => r === p.get("return")) ?? defaults.returnTo,
    prefix: p.get("prefix") === "did:web" ? "did:web" : defaults.prefix,
    transport: p.get("via") === "dcapi" ? "dcapi" : defaults.transport,
  }
  const formats: FormatChoice = {}
  for (const pair of (p.get("fmt") ?? "").split(",").filter(Boolean)) {
    const [card, format] = pair.split(":")
    if (format === "sd" || format === "vcdm") formats[card as keyof FormatChoice] = format as VeramoFormat
  }

  let route: Route
  if (p.has("tab") || p.get("view") === "playground") route = { view: "playground" }
  else if (p.get("mine")) route = { view: "mine", id: p.get("mine")!, data: p.get("design") ?? undefined }
  else if (p.get("design")) route = { view: "shared", data: p.get("design")! }
  else if (p.get("edit")) route = { view: "editor", id: p.get("edit")! }
  else if (p.get("view") === "cards") route = { view: "cards" }
  else if (p.has("scenario") && findScenario(p.get("scenario")!)) route = { view: "scenario", scenario: p.get("scenario")! }
  else route = { view: "coverage" }

  const variantParam = p.get("variant")
  const variant = variantParam === "irma" || variantParam === "dcql" ? variantParam : undefined
  return { route, variant, formats, options, linkForm }
}

export function writeUrl(state: UrlState, push: boolean) {
  if (state.route.view === "playground") return // the Playground writes its own
  const p = new URLSearchParams()
  const r = state.route
  if (r.view === "scenario" || r.view === "mine" || r.view === "shared") {
    if (r.view === "scenario") p.set("scenario", r.scenario)
    else if (r.view === "mine") {
      p.set("mine", r.id)
      if (r.data) p.set("design", r.data)
    } else p.set("design", r.data)
    if (state.variant) p.set("variant", state.variant)
    const fmt = Object.entries(state.formats).filter(([, f]) => f === "vcdm")
    if (fmt.length) p.set("fmt", fmt.map(([c, f]) => `${c}:${f}`).join(","))
  } else if (r.view === "editor") {
    p.set("edit", r.id)
  } else {
    p.set("view", state.route.view)
  }
  const o = state.options
  const defaults = defaultOptions()
  if (o.kind !== defaults.kind) p.set("kind", o.kind)
  if (o.pairing) p.set("pairing", "on")
  if (o.returnTo !== defaults.returnTo) p.set("return", o.returnTo)
  if (o.prefix !== defaults.prefix) p.set("prefix", o.prefix)
  if (o.transport !== defaults.transport) p.set("via", o.transport)
  if (state.linkForm !== DEFAULT_LINK_FORM) p.set("link", state.linkForm)
  const url = `?${p}`
  if (url === window.location.search) return
  if (push) window.history.pushState(null, "", url)
  else window.history.replaceState(null, "", url)
}

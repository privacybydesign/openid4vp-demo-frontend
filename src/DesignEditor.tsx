import { useEffect, useMemo, useState } from "react"
import type { DragEvent, ReactNode } from "react"
import type { CardId } from "./scenarios/types"
import { CARD_BY_ID, CARDS, veramoConfigurationId, veramoVct } from "./scenarios/cards"
import type { CardDef } from "./scenarios/cards"
import type { AllBlock, Block, CardBlock, ClaimRule, Design, GroupBlock, StoredDesign } from "./designs/model"
import { newId, optionCards, ruleValues } from "./designs/model"
import { claimsOf } from "./designs/claims"
import { buildDcql, buildIrma } from "./designs/compile"
import { deleteDesign, createDesign, restoreDesign, saveDesign, storageSize, useDesigns } from "./designs/store"
import { portable, shareUrl } from "./designs/share"
import type { Route } from "./route"
import Modal from "./Modal"
import JsonView from "./JsonView"
import { Hint, Segmented, SmallButton, Tag } from "./ui"

// The scenario editor: a design as blocks on the left, the IRMA and DCQL requests
// it makes on the right. Every change is saved in this browser as it is made.

export interface Toast {
  text: string
  undo?: () => void
}

interface DesignEditorProps {
  stored: StoredDesign
  onNavigate: (route: Route) => void
  onToast: (toast: Toast) => void
  // Set right after "Edit a copy" of a built-in: what the copy is of, and what it lost.
  copied?: { from: string; lost: string[] }
  onDismissCopied: () => void
}

// Where a picked card goes: the top level, the wallet setup, a group (its id), or
// in place of a card ("swap:" and its id).
type PickTarget = "root" | "setup" | string

function formatsOf(c: CardDef): string {
  return [
    c.irma && "Idemix",
    (c.veramo || c.pbdf) && "SD-JWT VC",
    c.veramo && "VCDM",
    c.eudi?.some((e) => e.format === "mdoc") && "mdoc",
  ]
    .filter(Boolean)
    .join(" · ")
}

function sourcesOf(c: CardDef): { format: string; id: string }[] {
  return [
    ...(c.irma ? [{ format: "Idemix", id: c.irma.credential }] : []),
    ...(c.veramo ? [{ format: "SD-JWT VC", id: `${veramoConfigurationId(c, "sd")} · ${veramoVct(c)}` }] : []),
    ...(c.veramo ? [{ format: "VCDM", id: veramoConfigurationId(c, "vcdm") }] : []),
    ...(c.pbdf ? [{ format: "SD-JWT VC", id: `${c.pbdf.credential} (pbdf-staging)` }] : []),
    ...(c.eudi ?? []).map((e) => ({ format: e.format, id: `${e.configurationId} (EUDI issuer)` })),
  ]
}

function chips(b: CardBlock): string[] {
  const out = Object.entries(b.claims).map(([key, rule]) => {
    const label = claimsOf(b.card).find((c) => c.key === key)?.label ?? key
    return rule.mode === "any" || !rule.value.trim() ? label : `${label} ${rule.mode === "is" ? "=" : "∈"} ${rule.value}`
  })
  if (!out.length) out.push("The card itself")
  if (b.multiple) out.push("several allowed")
  return out
}

function gaps(b: CardBlock): string {
  const out = Object.keys(b.claims).flatMap((key) => {
    const c = claimsOf(b.card).find((x) => x.key === key)
    if (!c) return []
    if (!c.irma && CARD_BY_ID[b.card].irma) return [`${c.label} isn't in irma-demo`]
    if (!c.dcql && CARD_BY_ID[b.card].veramo) return [`${c.label} isn't in the SD-JWT VC`]
    return []
  })
  if (!CARD_BY_ID[b.card].irma) out.push("no IRMA credential")
  if (!CARD_BY_ID[b.card].veramo) out.push("no Veramo credential")
  if (Object.values(b.claims).some((r) => r.mode === "oneof" && ruleValues(r).length > 1)) out.push("IRMA can't take a choice of values")
  if (b.multiple) out.push("IRMA can't ask for several")
  return out.join(" · ")
}

// Anything in the tree: a card, a "one of", or an "all of" inside one.
type Node = CardBlock | GroupBlock | AllBlock

interface Located {
  list: Node[]
  index: number
  block: Node
  // What it sits in: nothing (the top level), a "one of", or an "all of".
  parent: GroupBlock | AllBlock | null
}

// Where a block is: its list, position and parent, at any depth.
function locate(request: Block[], id: string): Located | null {
  const walk = (list: Node[], parent: Located["parent"]): Located | null => {
    for (let i = 0; i < list.length; i++) {
      const b = list[i]
      if (b.id === id) return { list, index: i, block: b, parent }
      if (b.type !== "card") {
        const hit = walk(b.children, b)
        if (hit) return hit
      }
    }
    return null
  }
  return walk(request, null)
}

const nodeName = (n: Node) => (n.type === "card" ? CARD_BY_ID[n.card].name : n.type === "one" ? n.name || "Group" : "Cards that go together")

// Where a dragged block will land.
const DropLine = ({ on }: { on: boolean }) => <div aria-hidden="true" className={`h-[3px] rounded-full ${on ? "bg-[#00508a]" : "bg-transparent"}`} />

const pathText = (path: (string | number | null)[]) => `[${path.map((p) => (p === null ? "null" : `"${p}"`)).join(", ")}]`

const Grip = () => (
  <svg aria-hidden="true" width="10" height="14" viewBox="0 0 10 14" className="shrink-0 fill-[#8a8888]">
    {[2.5, 7, 11.5].flatMap((y) => [2.5, 7.5].map((x) => <circle key={`${x}${y}`} cx={x} cy={y} r="1.3" />))}
  </svg>
)

export default function DesignEditor({ stored, onNavigate, onToast, copied, onDismissCopied }: DesignEditorProps) {
  const designs = useDesigns()
  const design: Design = stored
  const [section, setSection] = useState<"request" | "setup" | "notes">("request")
  const [panel, setPanel] = useState<"irma" | "dcql">("irma")
  const [openCard, setOpenCard] = useState<string | null>(null)
  const [picker, setPicker] = useState<PickTarget | null>(null)
  const [query, setQuery] = useState("")
  const [menuOpen, setMenuOpen] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [shareOpen, setShareOpen] = useState(false)
  const [openRows, setOpenRows] = useState<Record<string, boolean>>({})
  const [drag, setDrag] = useState<string | null>(null)
  const [over, setOver] = useState<string | null>(null)

  const irma = useMemo(() => buildIrma(design), [design])
  const dcql = useMemo(() => buildDcql(design), [design])

  const update = (change: (d: Design) => void) => {
    const next = structuredClone(design)
    change(next)
    saveDesign(stored.id, next)
  }

  // --- blocks ---------------------------------------------------------------------

  const addCard = (card: CardId) => {
    const target = picker
    setPicker(null)
    if (target === "setup") {
      update((d) => d.setup.push({ id: newId("s"), card, values: {} }))
      return
    }
    if (target?.startsWith("swap:")) {
      swap(target.slice(5), card)
      return
    }
    const first = claimsOf(card).find((c) => c.irma || c.dcql)
    const block: CardBlock = { id: newId("b"), type: "card", card, claims: first ? { [first.key]: { mode: "any", value: "" } } : {} }
    update((d) => {
      if (target === "root") d.request.push(block)
      else {
        const box = locate(d.request, target!)?.block
        if (box && box.type !== "card") (box.children as CardBlock[]).push(block)
      }
    })
    setOpenCard(block.id)
  }

  // Another card in the same place. Claims both cards have (given name, birth date)
  // keep their values; the rest go.
  const swap = (id: string, card: CardId) => {
    const at = locate(design.request, id)
    if (!at || at.block.type !== "card" || at.block.card === card) return
    const from = at.block
    const keys = new Set(claimsOf(card).map((c) => c.key))
    const kept = Object.entries(from.claims).filter(([k]) => keys.has(k))
    const first = claimsOf(card).find((c) => c.irma || c.dcql)
    update((d) => {
      const b = locate(d.request, id)!.block as CardBlock
      b.card = card
      b.claims = kept.length ? Object.fromEntries(kept) : first ? { [first.key]: { mode: "any", value: "" } } : {}
    })
    const dropped = Object.keys(from.claims).length - kept.length
    onToast({
      text: `${CARD_BY_ID[from.card].name} swapped for ${CARD_BY_ID[card].name}${dropped ? `; ${dropped} claim${dropped === 1 ? "" : "s"} it doesn't have dropped` : ""}`,
      undo: () => saveDesign(stored.id, design),
    })
  }

  const move = (id: string, by: -1 | 1) =>
    update((d) => {
      const at = locate(d.request, id)
      if (!at) return
      const to = at.index + by
      if (to < 0 || to >= at.list.length) return
      const [b] = at.list.splice(at.index, 1)
      at.list.splice(to, 0, b)
    })

  const remove = (id: string) => {
    const at = locate(design.request, id)
    update((d) => {
      const here = locate(d.request, id)
      if (here) here.list.splice(here.index, 1)
    })
    setOpenCard(null)
    if (at) onToast({ text: `${nodeName(at.block)} removed`, undo: () => saveDesign(stored.id, design) })
  }

  // A top-level card into a new "one of"; an option card into a new "all of".
  const wrap = (id: string) =>
    update((d) => {
      const at = locate(d.request, id)
      if (!at || at.block.type !== "card") return
      if (!at.parent) at.list.splice(at.index, 1, { id: newId("g"), type: "one", name: `${CARD_BY_ID[at.block.card].name} or …`, optional: false, children: [at.block] })
      else if (at.parent.type === "one") at.list.splice(at.index, 1, { id: newId("a"), type: "all", children: [at.block] })
    })

  // Drag and drop: onto a block puts it before that block, onto a box adds it to
  // the box, below the last block moves it to the end. Where things may go:
  // a card anywhere; an "all of" only as an option of a "one of"; a "one of" only
  // at the top level.
  const drop = (target: string) => {
    const id = drag
    setDrag(null)
    setOver(null)
    if (!id || id === target || target === `into:${id}`) return
    update((d) => {
      const from = locate(d.request, id)
      if (!from) return
      const kind = from.block.type
      const intoId = target.startsWith("into:") ? target.slice(5) : null
      const box = intoId ? locate(d.request, intoId) : null
      const before = !intoId && target !== "end" ? locate(d.request, target) : null
      // Where it would end up: the box it goes into, or the parent of what it goes before.
      const parent = box ? box.block : before ? before.parent : null
      if (box && box.block.type === "card") return
      if (kind === "one" && parent) return
      if (kind === "all" && parent?.type !== "one") return
      // Not into itself.
      if (from.block.type !== "card" && parent && locate([from.block as Block], parent.id)) return
      from.list.splice(from.index, 1)
      if (intoId) {
        const into = locate(d.request, intoId)!.block as GroupBlock | AllBlock
        ;(into.children as Node[]).push(from.block)
      } else if (target === "end") d.request.push(from.block as Block)
      else {
        const at = locate(d.request, target)
        at?.list.splice(at.index, 0, from.block)
      }
    })
  }
  const dropProps = (target: string) => ({
    onDragOver: (e: DragEvent) => {
      e.preventDefault()
      e.stopPropagation()
      if (over !== target) setOver(target)
    },
    onDrop: (e: DragEvent) => {
      e.preventDefault()
      e.stopPropagation()
      drop(target)
    },
  })
  const dragProps = (id: string) => ({
    draggable: true,
    onDragStart: (e: DragEvent) => {
      e.stopPropagation()
      e.dataTransfer.effectAllowed = "move"
      e.dataTransfer.setData("text/plain", id)
      setDrag(id)
    },
    onDragEnd: () => {
      setDrag(null)
      setOver(null)
    },
    ...dropProps(id),
  })

  const cardButton = (b: CardBlock) => {
    const def = CARD_BY_ID[b.card]
    const warn = gaps(b)
    return (
      <button
        type="button"
        onClick={() => setOpenCard(b.id)}
        className="w-full text-left flex flex-col gap-1.5 px-3 py-2.5 rounded-lg border border-[#E6E1DD] bg-white hover:border-[#00508a] cursor-grab"
      >
        <span className="flex items-center gap-2 flex-wrap">
          <Grip />
          <span className="text-[14.5px] font-bold text-[#484747]">{def.name}</span>
          <span className="text-[12px] text-[#6b6969]">{formatsOf(def)}</span>
        </span>
        <span className="flex flex-wrap gap-1">
          {chips(b).map((c) => (
            <span key={c} className="inline-flex items-center h-6 px-2 rounded-md bg-[#EFEBE8] text-[12.5px] font-semibold text-[#484747]">
              {c}
            </span>
          ))}
        </span>
        {warn && <span className="text-[12.5px] text-[#7a5212]">{warn}</span>}
      </button>
    )
  }

  const group = (g: GroupBlock) => {
    const dropping = !!drag && drag !== g.id && over === `into:${g.id}`
    return (
      <div
        {...dropProps(`into:${g.id}`)}
        className={`flex flex-col gap-2 p-2.5 rounded-lg border ${dropping ? "border-[#00508a] bg-[#DCEBF5]" : "border-[#CFE4EF] bg-[#F3F8FB]"}`}
      >
        <div className="flex items-center flex-wrap gap-2">
          <Grip />
          <span className="inline-flex items-center h-6 px-2.5 rounded-full bg-[#00508a] text-white text-[12px] font-bold">One of</span>
          <input
            aria-label="Group name"
            value={g.name}
            onChange={(e) => update((d) => ((d.request.find((b) => b.id === g.id) as GroupBlock).name = e.target.value))}
            className="flex-[1_1_140px] min-w-0 min-h-8 px-2 rounded-md border border-[#D7E6EF] bg-white text-[14px] font-semibold"
          />
          <label className="flex items-center gap-1.5 min-h-8 text-[13px] cursor-pointer">
            <input
              type="checkbox"
              checked={g.optional}
              onChange={() => update((d) => ((d.request.find((b) => b.id === g.id) as GroupBlock).optional = !g.optional))}
              className="w-4 h-4 accent-[#00508a]"
            />
            Optional
          </label>
          <button type="button" aria-label={`Move ${g.name || "group"} up`} onClick={() => move(g.id, -1)} className="w-8 h-8 rounded-md bg-transparent border-0 cursor-pointer text-[#484747]">↑</button>
          <button type="button" aria-label={`Move ${g.name || "group"} down`} onClick={() => move(g.id, 1)} className="w-8 h-8 rounded-md bg-transparent border-0 cursor-pointer text-[#484747]">↓</button>
          <button type="button" aria-label={`Remove ${g.name || "group"}`} onClick={() => remove(g.id)} className="w-8 h-8 rounded-md bg-transparent border-0 cursor-pointer text-[#a8172f]">✕</button>
        </div>
        {g.children.length === 0 && (
          <p className="m-0 p-2.5 text-center text-[13px] text-[#6b6969] border border-dashed border-[#8DB7D2] rounded-md">Drop a card here, or add one</p>
        )}
        {g.children.map((k, j) => (
          <div key={k.id} {...dragProps(k.id)} className={`flex flex-col gap-1.5 ${drag === k.id ? "opacity-40" : ""}`}>
            <DropLine on={!!drag && drag !== k.id && over === k.id} />
            {j > 0 && <span className="pl-3 text-[12px] font-bold tracking-wider uppercase text-[#00508a]">or</span>}
            {k.type === "card" ? cardButton(k) : allBox(k)}
          </div>
        ))}
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setPicker(g.id)}
            className="min-h-9 px-3 rounded-md border border-dashed border-[#8DB7D2] bg-white text-[#00508a] text-[13px] font-semibold cursor-pointer"
          >
            + Card as an option
          </button>
          <button
            type="button"
            onClick={() => {
              const id = newId("a")
              update((d) => (locate(d.request, g.id)!.block as GroupBlock).children.push({ id, type: "all", children: [] }))
              setPicker(id)
            }}
            className="min-h-9 px-3 rounded-md border border-dashed border-[#8DB7D2] bg-white text-[#00508a] text-[13px] font-semibold cursor-pointer"
          >
            + All of as an option
          </button>
        </div>
      </div>
    )
  }

  // An option of several cards, all of which the wallet shares.
  const allBox = (a: AllBlock) => {
    const dropping = !!drag && drag !== a.id && over === `into:${a.id}`
    return (
      <div
        {...dropProps(`into:${a.id}`)}
        className={`flex flex-col gap-1.5 p-2.5 rounded-lg border ${dropping ? "border-[#484747] bg-[#EFEBE8]" : "border-[#D7D2CD] bg-[#FBFAF9]"}`}
      >
        <div className="flex items-center flex-wrap gap-2">
          <Grip />
          <span className="inline-flex items-center h-6 px-2.5 rounded-full bg-[#484747] text-white text-[12px] font-bold">All of</span>
          <span className="flex-1 min-w-0 text-[13px] text-[#6b6969]">These cards together</span>
          <button type="button" aria-label="Move these cards up" onClick={() => move(a.id, -1)} className="w-8 h-8 rounded-md bg-transparent border-0 cursor-pointer text-[#484747]">↑</button>
          <button type="button" aria-label="Move these cards down" onClick={() => move(a.id, 1)} className="w-8 h-8 rounded-md bg-transparent border-0 cursor-pointer text-[#484747]">↓</button>
          <button type="button" aria-label="Remove these cards" onClick={() => remove(a.id)} className="w-8 h-8 rounded-md bg-transparent border-0 cursor-pointer text-[#a8172f]">✕</button>
        </div>
        {a.children.length === 0 && (
          <p className="m-0 p-2.5 text-center text-[13px] text-[#6b6969] border border-dashed border-[#B9B3AE] rounded-md">Drop cards here, or add them</p>
        )}
        {a.children.map((k, j) => (
          <div key={k.id} {...dragProps(k.id)} className={`flex flex-col gap-1.5 ${drag === k.id ? "opacity-40" : ""}`}>
            <DropLine on={!!drag && drag !== k.id && over === k.id} />
            {j > 0 && <span className="pl-3 text-[12px] font-bold tracking-wider uppercase text-[#8a8888]">and</span>}
            {cardButton(k)}
          </div>
        ))}
        <button
          type="button"
          onClick={() => setPicker(a.id)}
          className="self-start min-h-9 px-3 rounded-md border border-dashed border-[#B9B3AE] bg-white text-[#484747] text-[13px] font-semibold cursor-pointer"
        >
          + Card
        </button>
      </div>
    )
  }

  // --- the card overlay -------------------------------------------------------------

  const open = openCard ? locate(design.request, openCard) : null
  const openBlock = open?.block.type === "card" ? open.block : null
  const setRule = (key: string, rule: ClaimRule | null) =>
    update((d) => {
      const b = locate(d.request, openBlock!.id)!.block as CardBlock
      if (rule) b.claims[key] = rule
      else delete b.claims[key]
    })

  const cardOverlay = openBlock && (() => {
    const def = CARD_BY_ID[openBlock.card]
    return (
      <div className="flex flex-col max-h-[85dvh]">
        <div className="shrink-0 flex items-center justify-between flex-wrap gap-2 px-5 max-md:px-4 pt-4 pb-3 border-b border-[#EFEBE8]">
          <h2 id="card-title" className="text-xl font-bold text-[#484747] m-0">{def.name}</h2>
          <div className="flex items-center flex-wrap gap-1">
            <SmallButton variant="ghost" onClick={() => setPicker(`swap:${openBlock.id}`)}>Change card</SmallButton>
            <SmallButton variant="ghost" onClick={() => move(openBlock.id, -1)}>Up</SmallButton>
            <SmallButton variant="ghost" onClick={() => move(openBlock.id, 1)}>Down</SmallButton>
            {!open!.parent && <SmallButton variant="ghost" onClick={() => wrap(openBlock.id)}>Wrap in One of</SmallButton>}
            {open!.parent?.type === "one" && <SmallButton variant="ghost" onClick={() => wrap(openBlock.id)}>Wrap in All of</SmallButton>}
            <SmallButton variant="ghost" onClick={() => remove(openBlock.id)}>Remove</SmallButton>
            <button type="button" className="btn-secondary py-1.5 px-4 text-sm ml-1" onClick={() => setOpenCard(null)}>Done</button>
          </div>
        </div>
        <div className="min-h-0 flex flex-col gap-4 p-5 max-md:p-4 overflow-y-auto overscroll-contain">
          <div className="flex flex-col gap-1 p-3 rounded-md bg-[#FBFAF9] border border-[#EFEBE8]">
            <span className="text-[12px] font-bold text-[#6b6969]">Card “{def.id}” comes as</span>
            {sourcesOf(def).map((s) => (
              <div key={s.id} className="flex gap-3 text-[12.5px]">
                <span className="w-20 shrink-0 font-semibold">{s.format}</span>
                <span className="font-mono text-[11.5px] text-[#5f5d5d] break-all">{s.id}</span>
              </div>
            ))}
          </div>
          <div className="flex flex-col gap-0.5">
            <span className="text-[13px] text-[#6b6969] pb-1">Claims to ask for · none asks for the card itself</span>
            {claimsOf(def.id).map((c) => {
              const rule = openBlock.claims[c.key]
              const values = rule ? ruleValues(rule) : []
              const fallback = def.values[c.key]
              const note = !rule
                ? ""
                : !c.irma && !c.dcql
                  ? "Neither protocol has it: neither can run this scenario."
                  : !c.irma
                    ? "Not in irma-demo: IRMA can't run this scenario."
                    : !c.dcql
                      ? "Not in the SD-JWT VC: DCQL can't run this scenario."
                      : rule.mode === "oneof" && values.length > 1
                        ? `IRMA can require one value, not a choice: only DCQL can run this.`
                        : rule.mode !== "any" && values.length && !values.includes(fallback)
                          ? `The wallet's default (${fallback}) doesn't match: change it under Wallet setup to make it count.`
                          : ""
              return (
                <div key={c.key} className={`flex flex-col gap-2 px-2.5 py-2 rounded-md ${rule ? "bg-[#F3F8FB]" : ""}`}>
                  <label className="flex items-start gap-2.5 text-[14px] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={!!rule}
                      onChange={() => setRule(c.key, rule ? null : { mode: "any", value: "" })}
                      className="w-[18px] h-[18px] mt-0.5 accent-[#00508a]"
                    />
                    <span className="flex flex-col gap-0.5 min-w-0">
                      <span>
                        <span className="font-semibold">{c.label}</span> <span className="text-[12.5px] text-[#6b6969]">· wallet default {fallback || "—"}</span>
                      </span>
                      <span className="font-mono text-[11px] text-[#6b6969] break-all">
                        IRMA {c.irma ? `${def.irma!.credential.split(".").pop()}.${c.irma}` : "—"} · DCQL {c.dcql ? pathText(c.dcql) : "—"}
                      </span>
                    </span>
                  </label>
                  {rule && (
                    <div className="flex flex-col gap-2 pl-7">
                      <Segmented<ClaimRule["mode"]>
                        label={`Value of ${c.label}`}
                        value={rule.mode}
                        onChange={(mode) => setRule(c.key, { mode, value: mode === "any" ? rule.value : rule.value || fallback || "" })}
                        options={[
                          { id: "any", label: "Any value" },
                          { id: "is", label: "Must be" },
                          { id: "oneof", label: "One of" },
                        ]}
                      />
                      {rule.mode !== "any" && (
                        <input
                          aria-label={rule.mode === "oneof" ? `${c.label} values, comma-separated` : `${c.label} value`}
                          value={rule.value}
                          placeholder={rule.mode === "oneof" ? "Utrecht, Rijnstad" : fallback}
                          onChange={(e) => setRule(c.key, { ...rule, value: e.target.value })}
                          className="min-h-9 px-2.5 rounded-md border border-[#D7D2CD] bg-white text-[13.5px]"
                        />
                      )}
                      {note && <span className="text-[12.5px] text-[#7a5212]">{note}</span>}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
          <label className="flex items-start gap-2.5 pt-3 border-t border-[#EFEBE8] text-[14px] cursor-pointer">
            <input
              type="checkbox"
              checked={!!openBlock.multiple}
              onChange={() => update((d) => {
                const b = locate(d.request, openBlock.id)!.block as CardBlock
                if (b.multiple) delete b.multiple
                else b.multiple = true
              })}
              className="w-[18px] h-[18px] mt-0.5 accent-[#00508a]"
            />
            <span className="flex flex-col gap-0.5">
              <span className="font-semibold">The wallet may share several of this card</span>
              <span className="font-mono text-[11px] text-[#6b6969]">DCQL "multiple": true{openBlock.multiple ? " · IRMA has no such flag: only DCQL can run this" : ""}</span>
            </span>
          </label>
        </div>
      </div>
    )
  })()

  // --- setup ----------------------------------------------------------------------

  const fillSetup = () => {
    const have = new Set(design.setup.map((s) => s.card))
    // Every top-level card, and the first option of each required "one of".
    const add = design.request
      .flatMap((b) => (b.type === "card" ? [b.card] : b.optional || !b.children[0] ? [] : optionCards(b.children[0]).map((c) => c.card)))
      .filter((c) => !have.has(c) && have.add(c))
    if (!add.length) {
      onToast({ text: "The wallet already has every required card" })
      return
    }
    update((d) => d.setup.push(...add.map((card) => ({ id: newId("s"), card, values: {} }))))
  }

  const setupRow = (s: Design["setup"][number], i: number) => {
    const def = CARD_BY_ID[s.card]
    const values = { ...def.values, ...s.values }
    const isOpen = !!openRows[s.id]
    const edited = Object.entries(s.values).some(([k, v]) => v !== def.values[k])
    const setRow = (change: (row: Design["setup"][number]) => void) => update((d) => change(d.setup.find((x) => x.id === s.id)!))
    return (
      <div key={s.id} className={`flex flex-col gap-2.5 py-2.5 ${i ? "border-t border-[#EFEBE8]" : ""}`}>
        <div className="flex items-center flex-wrap gap-3">
          <button
            type="button"
            aria-expanded={isOpen}
            onClick={() => setOpenRows((o) => ({ ...o, [s.id]: !o[s.id] }))}
            className="flex-[1_1_220px] min-w-0 flex flex-col items-start gap-0.5 p-0 bg-transparent border-0 text-left cursor-pointer"
          >
            <span className="text-[14.5px] font-bold text-[#484747]">
              {def.name} <span className="font-normal text-[#6b6969]">{isOpen ? "▾" : "▸"}</span>
            </span>
            <span className="text-[13px] text-[#6b6969]">
              {Object.values(values).slice(0, 3).join(" · ")}
              {edited ? " · edited" : ""}
            </span>
          </button>
          <Segmented<"valid" | "expired" | "revoked">
            label={`State of ${def.name}`}
            value={s.state ?? "valid"}
            onChange={(state) => setRow((row) => (state === "valid" ? delete row.state : (row.state = state)))}
            options={[
              { id: "valid", label: "Valid" },
              { id: "expired", label: "Expired" },
              { id: "revoked", label: "Revoked" },
            ]}
          />
          <button
            type="button"
            aria-label={`Remove ${def.name}`}
            onClick={() => update((d) => (d.setup = d.setup.filter((x) => x.id !== s.id)))}
            className="w-9 h-9 rounded-md bg-transparent border-0 cursor-pointer text-[#6b6969]"
          >
            ✕
          </button>
        </div>
        {isOpen && (
          <>
            <div className="grid gap-2.5 grid-cols-[repeat(auto-fit,minmax(160px,1fr))]">
              {Object.keys(def.values).map((k) => {
                const changed = s.values[k] !== undefined && s.values[k] !== def.values[k]
                return (
                  <label key={k} className="flex flex-col gap-1 text-[12.5px] text-[#6b6969]">
                    {claimsOf(def.id).find((c) => c.key === k)?.label ?? k}
                    <input
                      value={values[k]}
                      onChange={(e) => setRow((row) => (row.values[k] = e.target.value))}
                      className={`min-h-9 px-2.5 rounded-md border text-[13.5px] text-[#484747] ${changed ? "border-[#00508a] bg-[#F3F8FB]" : "border-[#D7D2CD] bg-white"}`}
                    />
                  </label>
                )
              })}
            </div>
            <Hint>Pre-filled from the card catalogue; a changed value is outlined and kept in the design.</Hint>
          </>
        )}
      </div>
    )
  }

  // --- the page -------------------------------------------------------------------

  const built = panel === "irma" ? irma : dcql
  const tag = (b: typeof irma) =>
    b.request ? <Tag tone="green">Ready</Tag> : <Tag tone="red">Can't run</Tag>
  const runnable = !!(irma.request || dcql.request)
  const q = query.toLowerCase()
  const pickable = CARDS.filter((c) =>
    [c.name, c.id, c.irma?.credential, c.veramo && veramoConfigurationId(c, "sd"), c.veramo?.vct].some((t) => t && t.toLowerCase().includes(q))
  )

  const duplicate = () => {
    setMenuOpen(false)
    const copy = createDesign({ ...structuredClone(design), title: `${design.title} (copy)` })
    onNavigate({ view: "editor", id: copy.id })
    onToast({ text: "Duplicated: you're now editing the copy" })
  }

  const download = () => {
    setMenuOpen(false)
    const url = URL.createObjectURL(new Blob([JSON.stringify(portable(design), null, 2)], { type: "application/json" }))
    const a = document.createElement("a")
    a.href = url
    a.download = `${design.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "scenario"}.json`
    a.click()
    URL.revokeObjectURL(url)
  }

  const doDelete = () => {
    setConfirmDelete(false)
    const index = designs.findIndex((d) => d.id === stored.id)
    const gone = deleteDesign(stored.id)
    if (!gone) return
    const next = designs.filter((d) => d.id !== stored.id)[Math.min(index, designs.length - 2)]
    onNavigate(next ? { view: "editor", id: next.id } : { view: "coverage" })
    onToast({
      text: `Deleted “${gone.design.title}”`,
      undo: () => {
        restoreDesign(gone.design, gone.index)
        onNavigate({ view: "editor", id: gone.design.id })
      },
    })
  }

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-col gap-1 min-w-0 flex-[1_1_360px]">
          <label htmlFor="design-title" className="text-[12px] font-semibold uppercase tracking-wide text-[#6b6969]">
            My scenario
          </label>
          <input
            id="design-title"
            value={design.title}
            onChange={(e) => update((d) => (d.title = e.target.value))}
            className="w-full max-w-xl min-h-11 px-2.5 -ml-2.5 rounded-md border border-[#E6E1DD] bg-white text-[22px] font-bold text-[#484747]"
          />
          <span className="text-[13px] text-[#6b6969]">✓ Saved in this browser</span>
        </div>
        <div className="relative flex flex-wrap gap-2">
          <button type="button" className="btn-secondary py-2 px-4 text-sm" onClick={() => setShareOpen(true)}>
            Share link
          </button>
          <button
            type="button"
            aria-label="More for this scenario"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((m) => !m)}
            className="btn-secondary py-2 px-3 text-sm"
          >
            ⋯
          </button>
          <button type="button" className="btn-primary py-2 px-5 text-sm disabled:opacity-50" disabled={!runnable} onClick={() => onNavigate({ view: "mine", id: stored.id })}>
            Run scenario
          </button>
          {menuOpen && (
            <div role="menu" className="absolute z-10 top-12 right-0 w-56 p-1.5 flex flex-col bg-white border border-[#E6E1DD] rounded-lg shadow-lg">
              <button type="button" role="menuitem" onClick={duplicate} className="min-h-10 px-3 rounded-md bg-transparent border-0 text-left text-[14px] cursor-pointer hover:bg-[#F5F2EF]">
                Duplicate
              </button>
              <button type="button" role="menuitem" onClick={download} className="min-h-10 px-3 rounded-md bg-transparent border-0 text-left text-[14px] cursor-pointer hover:bg-[#F5F2EF]">
                Download .json
              </button>
              <div className="h-px my-1 bg-[#EFEBE8]" />
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false)
                  setConfirmDelete(true)
                }}
                className="min-h-10 px-3 rounded-md bg-transparent border-0 text-left text-[14px] font-semibold text-[#a8172f] cursor-pointer hover:bg-[#F6DCDF]"
              >
                Delete…
              </button>
            </div>
          )}
        </div>
      </div>

      {copied && (
        <div role="status" className="flex flex-wrap items-start gap-3 px-4 py-3 rounded-lg bg-[#E8F3F9] border border-[#CFE4EF] text-[13.5px] leading-5">
          <div className="flex-[1_1_320px] min-w-0 flex flex-col gap-1">
            <span>
              Copied from the built-in scenario <strong>“{copied.from}”</strong> and saved under My scenarios. Your changes go to this copy; the built-in stays as it is.
            </span>
            {copied.lost.length > 0 && <span className="text-[#7a5212]">Not carried over: {copied.lost.join("; ")}.</span>}
          </div>
          <button type="button" aria-label="Dismiss" onClick={onDismissCopied} className="w-9 h-9 rounded-md bg-transparent border-0 cursor-pointer">
            ✕
          </button>
        </div>
      )}

      <div role="tablist" aria-label="Scenario parts" className="flex gap-1 border-b border-[#E6E1DD]">
        {(
          [
            ["request", "Request"],
            ["setup", `Wallet setup · ${design.setup.length}`],
            ["notes", "Notes"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={section === id}
            onClick={() => setSection(id)}
            className={`min-h-11 px-4 bg-transparent border-0 border-b-[3px] text-[14.5px] font-semibold cursor-pointer ${
              section === id ? "border-[#E12747] text-[#484747]" : "border-transparent text-[#6b6969]"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="flex flex-wrap gap-6 items-start">
        <section aria-label="Editor" className="flex-[3_1_480px] min-w-0 flex flex-col gap-3">
          {section === "request" && (
            <>
              <Hint>What the verifier asks. Click a card to set its claims and values; drag blocks to reorder them, or a card into or out of a group.</Hint>
              <div className="flex flex-col gap-2 p-3 bg-white border border-[#E6E1DD] rounded-lg">
                <div className="flex items-center gap-2.5 px-1 pb-1.5">
                  <span className="inline-flex items-center h-6 px-2.5 rounded-full bg-[#484747] text-white text-[12px] font-bold">All of</span>
                  <span className="text-[13px] text-[#6b6969]">The wallet shares every block below</span>
                </div>
                {design.request.length === 0 && (
                  <p className="m-0 p-4 text-center text-[14px] text-[#6b6969] border border-dashed border-[#D7D2CD] rounded-lg">Nothing asked yet. Add a card, or a group of options.</p>
                )}
                {design.request.map((b, i) => (
                  <div key={b.id} {...dragProps(b.id)} className={`flex flex-col gap-2 ${drag === b.id ? "opacity-40" : ""}`}>
                    <DropLine on={!!drag && drag !== b.id && over === b.id} />
                    {i > 0 && <span className="pl-3 text-[12px] font-bold tracking-wider uppercase text-[#8a8888]">and</span>}
                    {b.type === "card" ? cardButton(b) : group(b)}
                  </div>
                ))}
                <div {...dropProps("end")} className="h-3.5 flex items-center">
                  <DropLine on={!!drag && over === "end"} />
                </div>
                <div className="flex flex-wrap gap-2">
                  <button type="button" onClick={() => setPicker("root")} className="min-h-10 px-3.5 rounded-md border border-dashed border-[#B9B3AE] bg-white text-[13.5px] font-semibold cursor-pointer">
                    + Card
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const id = newId("g")
                      update((d) => d.request.push({ id, type: "one", name: "Pick one", optional: false, children: [] }))
                      setPicker(id)
                    }}
                    className="min-h-10 px-3.5 rounded-md border border-dashed border-[#B9B3AE] bg-white text-[13.5px] font-semibold cursor-pointer"
                  >
                    + One of
                  </button>
                </div>
              </div>
            </>
          )}

          {section === "setup" && (
            <>
              <div className="flex items-center justify-between gap-3 flex-wrap">
                <Hint>The cards the wallet holds before the session, with their values. Run issues them in the format you pick there.</Hint>
                <SmallButton onClick={fillSetup}>Fill from the request</SmallButton>
              </div>
              <div className="flex flex-col px-4 py-1 bg-white border border-[#E6E1DD] rounded-lg">
                {design.setup.length === 0 && <p className="m-0 py-4 text-[14px] text-[#6b6969]">An empty wallet. Add cards, or fill them from the request.</p>}
                {design.setup.map(setupRow)}
              </div>
              <button type="button" onClick={() => setPicker("setup")} className="self-start min-h-10 px-3.5 rounded-md border border-dashed border-[#B9B3AE] bg-white text-[13.5px] font-semibold cursor-pointer">
                + Card in the wallet
              </button>
            </>
          )}

          {section === "notes" && (
            <div className="flex flex-col gap-4 p-4 bg-white border border-[#E6E1DD] rounded-lg">
              <label className="flex flex-col gap-1 text-[13px] text-[#6b6969]">
                Description
                <textarea
                  rows={3}
                  value={design.description}
                  onChange={(e) => update((d) => (d.description = e.target.value))}
                  className="px-3 py-2.5 rounded-md border border-[#D7D2CD] text-[14px] text-[#484747] resize-y"
                />
              </label>
              <div className="flex flex-col gap-2">
                <span className="text-[13px] text-[#6b6969]">What to look for</span>
                {design.lookFor.map((l, i) => (
                  <div key={i} className="flex items-center gap-2">
                    <input
                      aria-label={`Look for ${i + 1}`}
                      value={l}
                      onChange={(e) => update((d) => (d.lookFor[i] = e.target.value))}
                      className="flex-1 min-w-0 min-h-10 px-3 rounded-md border border-[#D7D2CD] text-[14px]"
                    />
                    <button type="button" aria-label={`Remove look for ${i + 1}`} onClick={() => update((d) => d.lookFor.splice(i, 1))} className="w-9 h-9 rounded-md bg-transparent border-0 cursor-pointer text-[#6b6969]">
                      ✕
                    </button>
                  </div>
                ))}
                <button type="button" onClick={() => update((d) => d.lookFor.push(""))} className="self-start min-h-9 px-3 rounded-md border border-dashed border-[#B9B3AE] bg-white text-[13px] font-semibold cursor-pointer">
                  + Something to look for
                </button>
              </div>
            </div>
          )}
          <span className="font-mono text-[11.5px] text-[#8a8888]">
            localStorage · sessionTool.designs · {designs.length} {designs.length === 1 ? "design" : "designs"} · {(storageSize() / 1024).toFixed(1)} kB
          </span>
        </section>

        <aside aria-label="Built requests" className="flex-[2_1_400px] min-w-0 flex flex-col bg-white border border-[#E6E1DD] rounded-lg overflow-hidden">
          <div role="tablist" aria-label="Protocol" className="flex border-b border-[#E6E1DD]">
            {(["irma", "dcql"] as const).map((p) => (
              <button
                key={p}
                type="button"
                role="tab"
                aria-selected={panel === p}
                onClick={() => setPanel(p)}
                className={`flex-1 min-h-12 flex items-center justify-center gap-2 bg-transparent border-0 border-b-[3px] text-[14px] font-bold cursor-pointer ${
                  panel === p ? "border-[#E12747]" : "border-transparent"
                }`}
              >
                {p === "irma" ? "IRMA" : "DCQL · Veramo"} {tag(p === "irma" ? irma : dcql)}
              </button>
            ))}
          </div>
          <div className="flex flex-col gap-1.5 px-4 py-3 border-b border-[#EFEBE8] text-[13px] leading-5">
            {built.request ? (
              <span className="text-[#00703a]">Everything in the blocks fits this protocol.</span>
            ) : (
              <>
                <span className="font-semibold text-[#a8172f]">{panel === "irma" ? "IRMA" : "DCQL"} can't run this scenario:</span>
                {built.problems.map((n) => (
                  <span key={n} className="text-[#a8172f]">
                    {n}
                  </span>
                ))}
              </>
            )}
          </div>
          {built.request && (
            <div className="p-2">
              <JsonView value={built.request} maxHeight="520px" label={panel === "irma" ? "IRMA request" : "DCQL query"} />
            </div>
          )}
        </aside>
      </div>

      <Modal open={!!openBlock} onClose={() => setOpenCard(null)} labelledBy="card-title" className="w-[min(44rem,94vw)] bg-white overflow-hidden max-md:w-full max-md:max-w-full max-md:mb-0 max-md:rounded-b-none">
        {cardOverlay}
      </Modal>

      <Modal open={picker !== null} onClose={() => setPicker(null)} labelledBy="picker-title" className="w-[min(40rem,94vw)] bg-white overflow-hidden max-md:w-full max-md:max-w-full max-md:mb-0 max-md:rounded-b-none">
        {/* On a phone a sheet from the bottom: the search stays put and only the list scrolls. */}
        <div className="flex flex-col gap-3 p-5 max-md:p-4 h-[min(40rem,85dvh)] max-md:h-[85dvh]">
          <div className="flex items-center justify-between gap-3">
            <h2 id="picker-title" className="text-lg font-bold text-[#484747] m-0">
              {picker === "setup"
                ? "Add a card to the wallet"
                : picker === "root"
                  ? "Ask for a card"
                  : picker?.startsWith("swap:") && openBlock
                    ? `Swap ${CARD_BY_ID[openBlock.card].name} for`
                    : picker && locate(design.request, picker)?.block.type === "all"
                      ? "Add a card to go with the others"
                      : "Add a card as an option"}
            </h2>
            <SmallButton onClick={() => setPicker(null)}>Cancel</SmallButton>
          </div>
          <input
            type="search"
            aria-label="Find a card"
            placeholder="Find a card, credential id or vct"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="shrink-0 min-h-10 px-3 rounded-md border border-[#D7D2CD] text-[14px] max-md:text-[16px]"
          />
          <div className="flex-1 min-h-0 flex flex-col gap-1 overflow-y-auto overscroll-contain -mx-1 px-1">
            {pickable.map((c) => (
              <button
                key={c.id}
                type="button"
                disabled={picker?.startsWith("swap:") && openBlock?.card === c.id}
                onClick={() => addCard(c.id)}
                className="shrink-0 w-full min-w-0 flex flex-col items-start gap-0.5 min-h-11 px-3 py-2.5 rounded-md border border-[#EFEBE8] bg-white text-left cursor-pointer hover:bg-[#F5F2EF] disabled:opacity-50 disabled:cursor-default"
              >
                <span className="flex items-baseline gap-2 flex-wrap">
                  <span className="text-[14.5px] font-bold text-[#484747]">{c.name}</span>
                  {picker?.startsWith("swap:") && openBlock?.card === c.id && <span className="text-[12px] text-[#6b6969]">current</span>}
                  <span className="text-[12px] text-[#6b6969]">{formatsOf(c)}</span>
                </span>
                <span className="w-full font-mono text-[11.5px] text-[#6b6969] truncate">
                  {[c.irma?.credential, c.veramo && veramoConfigurationId(c, "sd"), c.eudi?.find((e) => e.format === "mdoc")?.configurationId].filter(Boolean).join(" · ")}
                </span>
              </button>
            ))}
            {pickable.length === 0 && <Hint>No card matches.</Hint>}
          </div>
        </div>
      </Modal>

      <Modal open={confirmDelete} onClose={() => setConfirmDelete(false)} labelledBy="delete-title" className="w-[min(29rem,94vw)] bg-white">
        <div className="flex flex-col gap-3.5 p-6">
          <h2 id="delete-title" className="text-[19px] font-bold text-[#484747] m-0">
            Delete “{design.title}”?
          </h2>
          <p className="m-0 text-[14px] leading-[21px] text-[#484747]">It's only stored in this browser, so it's gone from here. Share links you sent still open it, as their own copy.</p>
          <div className="flex justify-end gap-2">
            <button type="button" className="btn-secondary py-2 px-4 text-sm" onClick={() => setConfirmDelete(false)}>
              Keep it
            </button>
            <button type="button" className="py-2 px-4 rounded-md border-0 bg-[#a8172f] text-white text-sm font-bold cursor-pointer" onClick={doDelete}>
              Delete
            </button>
          </div>
        </div>
      </Modal>

      <ShareDialog open={shareOpen} onClose={() => setShareOpen(false)} design={design} />
    </div>
  )
}

function ShareDialog({ open, onClose, design }: { open: boolean; onClose: () => void; design: Design }) {
  const [withValues, setWithValues] = useState(true)
  const [withNotes, setWithNotes] = useState(true)
  const [url, setUrl] = useState("")
  const [copied, setCopied] = useState(false)

  const shared = useMemo<Design>(
    () => ({
      ...design,
      setup: withValues ? design.setup : design.setup.map((s) => ({ ...s, values: {} })),
      ...(withNotes ? {} : { description: "", lookFor: [] }),
    }),
    [design, withValues, withNotes]
  )
  useEffect(() => {
    if (!open) return
    let live = true
    shareUrl(shared).then((u) => live && setUrl(u))
    return () => {
      live = false
    }
  }, [open, shared])

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      // Clipboard refused: the link is selectable in the field.
    }
  }

  const row = (checked: boolean, onChange: (v: boolean) => void, label: ReactNode) => (
    <label className="flex items-start gap-2.5 text-[14px] cursor-pointer">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="w-[18px] h-[18px] mt-0.5 accent-[#00508a]" />
      <span>{label}</span>
    </label>
  )

  return (
    <Modal open={open} onClose={onClose} labelledBy="share-title" className="w-[min(36rem,94vw)] bg-white">
      <div className="flex flex-col gap-4 p-6">
        <div className="flex items-center justify-between gap-3">
          <h2 id="share-title" className="text-xl font-bold text-[#484747] m-0">
            Share “{design.title}”
          </h2>
          <button type="button" className="btn-secondary py-1.5 px-4 text-sm" onClick={onClose}>
            Done
          </button>
        </div>
        <p className="m-0 text-[14px] leading-[21px] text-[#484747]">
          The whole design is in the link; nothing is uploaded. Whoever opens it can run it right away and save their own copy.
        </p>
        <div className="flex gap-2">
          <input readOnly aria-label="Share link" value={url} onFocus={(e) => e.target.select()} className="flex-1 min-w-0 min-h-11 px-3 rounded-md border border-[#D7D2CD] bg-[#FBFAF9] font-mono text-[12.5px]" />
          <button type="button" className="btn-primary py-2 px-4 text-sm" onClick={copy} disabled={!url}>
            {copied ? "Copied" : "Copy link"}
          </button>
        </div>
        <Hint>{url ? `${(url.length / 1024).toFixed(1)} kB link` : "Building the link…"}</Hint>
        {row(withValues, setWithValues, <>Wallet setup values <span className="block text-[12.5px] text-[#6b6969]">Leave them out if they hold real names or numbers</span></>)}
        {row(withNotes, setWithNotes, "Description and what to look for")}
      </div>
    </Modal>
  )
}

import { useEffect, useMemo, useRef, useState } from "react"
import "./App.css"
import Sidebar from "./Sidebar"
import ScenarioPage from "./ScenarioPage"
import CoveragePage from "./CoveragePage"
import CardCatalogue from "./CardCatalogue"
import Playground from "./Playground"
import DesignEditor from "./DesignEditor"
import type { Toast } from "./DesignEditor"
import { compileDesign } from "./designs/compile"
import { copyScenario } from "./designs/fromScenario"
import { decodeDesign, encodeDesign, portable } from "./designs/share"
import { createDesign, useDesigns } from "./designs/store"
import type { Design } from "./designs/model"
import { encodeRequestParam } from "./requestParam"
import { findScenario } from "./scenarios/index"
import type { Variant } from "./scenarios/index"
import type { FormatChoice } from "./scenarios/types"
import type { SessionOptions } from "./scenarios/run"
import { readUrl, writeUrl } from "./route"
import { SmallButton } from "./ui"
import { isPhone } from "./scenarios/run"
import type { Route } from "./route"
import type { LinkForm } from "./walletLink"

// The shell: the scenario sidebar on the left, and one of the scenario page, the
// coverage overview, the card catalogue or the Playground (the old tabs) on the
// right. Session options, Veramo formats and the link form are kept across
// scenarios, and in the URL.
// The views that run a scenario on the scenario page: a built-in, one of mine, a shared one.
function isRun(route: Route): boolean {
  return route.view === "scenario" || route.view === "mine" || route.view === "shared"
}

export default function App() {
  const initial = readUrl()
  const [route, setRoute] = useState<Route>(initial.route)
  const [variantChoice, setVariantChoice] = useState<Variant | undefined>(initial.variant)
  const [formats, setFormats] = useState<FormatChoice>(initial.formats)
  const [options, setOptions] = useState<SessionOptions>(initial.options)
  const [linkForm, setLinkForm] = useState<LinkForm>(initial.linkForm)
  // Bumped to remount the Playground when a scenario hands it a request, so it
  // re-reads its state from the URL.
  const [playgroundKey, setPlaygroundKey] = useState(0)
  // On a phone the scenario list is a screen of its own, and where the tool opens.
  const [menuOpen, setMenuOpen] = useState(() => isPhone() && !isRun(initial.route) && initial.route.view !== "editor")

  const designs = useDesigns()
  const stored = route.view === "mine" || route.view === "editor" ? designs.find((d) => d.id === route.id) : undefined
  // A shared link's design, once unpacked; null when the link holds none.
  const [shared, setShared] = useState<{ data: string; design: Design | null } | null>(null)
  // A shared link, or one of mine opened in a browser that doesn't have it: run
  // the design the URL carries.
  const sharedData = route.view === "shared" ? route.data : route.view === "mine" && !stored ? (route.data ?? null) : null
  useEffect(() => {
    if (!sharedData) return
    let live = true
    decodeDesign(sharedData).then((design) => live && setShared({ data: sharedData, design }))
    return () => {
      live = false
    }
  }, [sharedData])
  const sharedDesign = shared && shared.data === sharedData ? shared.design : undefined
  // The run page's URL gets the design as it is now, so the address bar is a link.
  const mineRoute = route.view === "mine" ? route : null
  useEffect(() => {
    if (!mineRoute || !stored) return
    let live = true
    encodeDesign(stored).then((data) => {
      if (live && data !== mineRoute.data) setRoute({ view: "mine", id: mineRoute.id, data })
    })
    return () => {
      live = false
    }
  }, [mineRoute, stored])
  const savedCopy = sharedDesign ? designs.find((d) => JSON.stringify(portable(d)) === JSON.stringify(portable(sharedDesign))) : undefined

  const scenario = useMemo(() => {
    if (route.view === "scenario") return findScenario(route.scenario)
    if (route.view === "mine" && stored) return compileDesign(stored, stored.id)
    // Under its own id, so a session it started is picked up again after Yivi.
    if (route.view === "mine" && sharedDesign) return compileDesign(sharedDesign, route.id)
    if (route.view === "shared" && sharedDesign) return compileDesign(sharedDesign, "shared")
    return undefined
  }, [route, stored, sharedDesign])
  const variant: Variant = scenario
    ? variantChoice && scenario[variantChoice]
      ? variantChoice
      : scenario.irma
        ? "irma"
        : "dcql"
    : "irma"

  useEffect(() => {
    writeUrl({ route, variant: scenario ? variant : undefined, formats, options, linkForm }, false)
  }, [route, variant, scenario, formats, options, linkForm])

  useEffect(() => {
    const onPop = () => {
      const s = readUrl()
      setRoute(s.route)
      setVariantChoice(s.variant)
    }
    window.addEventListener("popstate", onPop)
    return () => window.removeEventListener("popstate", onPop)
  }, [])

  const navigate = (next: Route) => {
    setMenuOpen(false)
    if (next.view === "playground") {
      window.history.pushState(null, "", "?view=playground")
      setPlaygroundKey((k) => k + 1)
    } else {
      writeUrl({ route: next, variant: undefined, formats, options, linkForm }, true)
    }
    setRoute(next)
    setVariantChoice(undefined)
  }

  // Messages at the bottom of the screen, some with Undo.
  const [toast, setToast] = useState<Toast | null>(null)
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const showToast = (t: Toast) => {
    clearTimeout(toastTimer.current)
    setToast(t)
    toastTimer.current = setTimeout(() => setToast(null), 8000)
  }
  // Right after "Edit a copy": which built-in, and what didn't carry over.
  const [copied, setCopied] = useState<{ id: string; from: string; lost: string[] } | null>(null)

  const editCopy = () => {
    if (!scenario) return
    const { design, lost } = copyScenario(scenario, variant)
    const copy = createDesign(design, "copy")
    setCopied({ id: copy.id, from: scenario.title, lost })
    navigate({ view: "editor", id: copy.id })
  }

  const saveShared = (thenEdit: boolean) => {
    if (!sharedDesign) return
    const copy = savedCopy && !thenEdit ? savedCopy : createDesign(sharedDesign, "shared")
    navigate(thenEdit ? { view: "editor", id: copy.id } : { view: "mine", id: copy.id })
    if (copy !== savedCopy) showToast({ text: `Saved “${copy.title}” under My scenarios` })
  }

  const sharedBanner = (route.view === "shared" || (route.view === "mine" && !stored)) && sharedDesign && (
    <div role="status" className="flex flex-wrap items-center gap-3 px-4 py-3 rounded-lg bg-[#E8F3F9] border border-[#CFE4EF] shrink-0">
      <div className="flex-[1_1_260px] min-w-0 flex flex-col gap-0.5">
        <span className="text-[14.5px] font-bold text-[#484747]">A shared scenario</span>
        <span className="text-[13px] text-[#484747]">
          {savedCopy ? "You saved this one before." : "Not in your list yet. Run it as it is, or keep a copy to change."}
        </span>
      </div>
      <button type="button" className="py-2 px-4 rounded-md border-0 bg-[#00508a] text-white text-sm font-bold cursor-pointer" onClick={() => saveShared(false)}>
        {savedCopy ? "Open yours" : "Save to My scenarios"}
      </button>
      <button type="button" className="py-2 px-3 bg-transparent border-0 text-[#00508a] text-sm font-semibold cursor-pointer" onClick={() => saveShared(true)}>
        Edit a copy
      </button>
    </div>
  )

  const missing = (title: string, body: string) => (
    <div className="flex flex-col items-start gap-3 max-w-xl p-6 mt-6 bg-white border border-[#E6E1DD] rounded-lg">
      <h1 className="text-xl font-bold text-[#484747] m-0">{title}</h1>
      <p className="m-0 text-[14px] leading-[21px] text-[#5f5d5d]">{body}</p>
    </div>
  )

  const openInPlayground = (v: Variant, body: string) => {
    const tab = v === "irma" ? "irma-verifier" : scenario?.dcql?.source === "veramo" ? "veramo-verifier" : "eudi-verifier"
    const p = new URLSearchParams({ tab, request: encodeRequestParam(body) })
    if (tab === "veramo-verifier" && options.prefix === "did:web") p.set("prefix", "did:web")
    p.set("link", linkForm)
    window.history.pushState(null, "", `?${p}`)
    setPlaygroundKey((k) => k + 1)
    setRoute({ view: "playground" })
  }

  return (
    <div className="h-full flex flex-col">
      <header className="bg-white border-b border-[#CFE4EF] flex items-center px-4 py-3 gap-4 shrink-0">
        <img src="/yivi-logo.svg" alt="Yivi" className="h-9" />
        <h1 className="text-lg font-bold text-[#484747] m-0">Session Tool</h1>
      </header>
      <div className="flex-1 min-h-0 flex flex-col md:flex-row">
        <aside
          id="scenario-sidebar"
          className={`${menuOpen ? "block max-md:flex-1" : "hidden"} md:block md:w-80 shrink-0 bg-white md:border-r border-[#E6E1DD] overflow-y-auto`}
        >
          <Sidebar key={route.view === "scenario" ? route.scenario : route.view} route={route} onNavigate={navigate} />
        </aside>
        <main className={`flex-1 min-w-0 min-h-0 ${menuOpen ? "max-md:hidden" : ""} ${route.view === "playground" ? "flex flex-col px-3 py-4 md:px-6" : route.view === "editor" ? "flex flex-col overflow-y-auto px-4 py-6 md:px-8" : `flex flex-col overflow-y-auto xl:overflow-hidden px-4 py-6 md:px-8 ${isRun(route) ? "max-xl:pb-0" : ""}`}`}>
          {isRun(route) && scenario && !scenario.irma && !scenario.dcql && (
            <div className="flex flex-col items-start gap-3 max-w-xl p-6 mt-6 bg-white border border-[#E6E1DD] rounded-lg">
              <h1 className="text-xl font-bold text-[#484747] m-0">{scenario.title}</h1>
              <p className="m-0 text-[14px] leading-[21px] text-[#5f5d5d]">There's nothing to run yet: {scenario.unavailable.irma ?? scenario.unavailable.dcql}</p>
              {stored && <SmallButton onClick={() => navigate({ view: "editor", id: stored.id })}>Edit scenario</SmallButton>}
            </div>
          )}
          {route.view === "mine" && !stored && !route.data && missing("Not in this browser", "This scenario isn't stored in this browser. My scenarios live in the browser they were made in; a share link moves one to another.")}
          {route.view === "editor" && !stored && missing("Not in this browser", "This scenario isn't stored in this browser, or it was deleted.")}
          {sharedData && shared?.data === sharedData && !sharedDesign && missing("Not a scenario", "This link doesn't hold a scenario this tool can read.")}
          {route.view === "editor" && stored && (
            <DesignEditor
              key={stored.id}
              stored={stored}
              onNavigate={navigate}
              onToast={showToast}
              copied={copied?.id === stored.id ? copied : undefined}
              onDismissCopied={() => setCopied(null)}
            />
          )}
          {isRun(route) && scenario && (scenario.irma || scenario.dcql) && (
            <ScenarioPage
              key={`${scenario.id}-${variant}`}
              scenario={scenario}
              variant={variant}
              onVariant={setVariantChoice}
              formats={formats}
              onFormats={setFormats}
              options={options}
              onOptions={setOptions}
              linkForm={linkForm}
              onLinkForm={setLinkForm}
              onOpenInPlayground={openInPlayground}
              onBackToList={() => setMenuOpen(true)}
              onEdit={route.view === "mine" && stored ? () => navigate({ view: "editor", id: stored.id }) : route.view === "scenario" ? editCopy : undefined}
              editLabel={route.view === "mine" ? "Edit scenario" : "Edit a copy"}
              banner={sharedBanner}
            />
          )}
          {!isRun(route) && (
            <button
              type="button"
              onClick={() => setMenuOpen(true)}
              className="md:hidden self-start shrink-0 min-h-10 p-0 mb-2 bg-transparent border-0 text-[15px] font-semibold text-[#00508a] cursor-pointer"
            >
              ‹ Scenarios
            </button>
          )}
          {route.view === "coverage" && <CoveragePage onNavigate={navigate} />}
          {route.view === "cards" && <CardCatalogue linkForm={linkForm} onLinkForm={setLinkForm} />}
          {route.view === "playground" && <Playground key={playgroundKey} />}
        </main>
      </div>
      {toast && (
        <div role="status" className="fixed z-50 left-1/2 bottom-6 -translate-x-1/2 flex items-center gap-4 pl-4 pr-2 py-2 rounded-lg bg-[#484747] text-white text-[14px] shadow-lg max-w-[94vw]">
          <span>{toast.text}</span>
          {toast.undo && (
            <button
              type="button"
              className="min-h-9 px-3 rounded-md border-0 bg-white text-[#484747] text-[13.5px] font-bold cursor-pointer"
              onClick={() => {
                toast.undo!()
                setToast(null)
              }}
            >
              Undo
            </button>
          )}
          <button type="button" aria-label="Dismiss" className="w-8 h-8 rounded-md border-0 bg-transparent text-white cursor-pointer" onClick={() => setToast(null)}>
            ✕
          </button>
        </div>
      )}
    </div>
  )
}

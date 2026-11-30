import { describe, expect, test } from "vitest"
import { SCENARIOS } from "../scenarios/index"
import { buildDcql, buildIrma, compileDesign } from "./compile"
import { copyScenario } from "./fromScenario"
import type { Design, GroupBlock } from "./model"
import { parseDesign } from "./model"

const hotel: Design = {
  v: 1,
  title: "Hotel",
  description: "",
  lookFor: [],
  request: [
    { id: "b1", type: "card", card: "email", claims: { email: { mode: "any", value: "" } } },
    {
      id: "g1",
      type: "one",
      name: "ID",
      optional: false,
      children: [
        { id: "b2", type: "card", card: "passport", claims: { documentNumber: { mode: "any", value: "" }, expiryDate: { mode: "is", value: "2031-03-12" } } },
        { id: "b3", type: "card", card: "driving", claims: { documentNumber: { mode: "any", value: "" } } },
      ],
    },
    { id: "b4", type: "card", card: "address", claims: { city: { mode: "oneof", value: "Utrecht, Rijnstad" } }, multiple: true },
    { id: "g2", type: "one", name: "", optional: true, children: [{ id: "b5", type: "card", card: "phone", claims: {} }] },
  ],
  setup: [{ id: "s1", card: "address", values: { city: "Utrecht" }, state: "expired" }],
}

// The same, with only what IRMA can say: one required value, one of each card.
const exact: Design = {
  ...hotel,
  request: hotel.request.map((b) =>
    b.type === "card" && b.card === "address" ? { id: b.id, type: "card", card: "address", claims: { city: { mode: "is", value: "Utrecht" } } } : b
  ),
}

describe("compile", () => {
  test("IRMA: groups become discons, optional ones get an empty con, dates go day-first", () => {
    const built = buildIrma(exact)
    expect(built.request).toEqual({
      "@context": "https://irma.app/ld/request/disclosure/v2",
      disclose: [
        [["irma-demo.sidn-pbdf.email.email"]],
        [
          ["irma-demo.nijmegen.travelDocument.number", { type: "irma-demo.nijmegen.travelDocument.expirydate", value: "12-03-2031" }],
          ["irma-demo.pbdf.drivinglicence.documentNumber"],
        ],
        [[{ type: "irma-demo.gemeente.address.city", value: "Utrecht" }]],
        [[], ["irma-demo.sidn-pbdf.mobilenumber"]],
      ],
    })
    expect(built.problems).toEqual([])
  })

  test("IRMA refuses what it can't say, with every reason, instead of running something close", () => {
    const built = buildIrma(hotel)
    expect(built.request).toBeNull()
    expect(built.problems.some((n) => n.includes("not a choice of 2"))).toBe(true)
    expect(built.problems.some((n) => n.includes("several"))).toBe(true)
    const s = compileDesign(hotel, "x")
    expect(s.irma).toBeUndefined()
    expect(s.dcql).toBeTruthy()
    expect(s.unavailable.irma).toContain("not a choice")
  })

  test("DCQL refuses a claim the SD-JWT VC lacks", () => {
    const built = buildDcql({ ...exact, request: [{ id: "m", type: "card", card: "address", claims: { municipality: { mode: "any", value: "" } } }] })
    expect(built.request).toBeNull()
    expect(built.problems[0]).toContain("Municipality")
  })

  test("DCQL: credential sets per block, values, multiple, VCDM paths under credentialSubject", () => {
    const q = buildDcql(hotel, { address: "vcdm" }).request as { credentials: Record<string, unknown>[]; credential_sets: unknown[] }
    expect(q.credential_sets).toEqual([{ options: [["email"]] }, { options: [["passport"], ["driving"]] }, { options: [["address"]] }, { options: [["phone"]], required: false }])
    const address = q.credentials.find((c) => c.id === "address")!
    expect(address.multiple).toBe(true)
    expect(address.claims).toEqual([{ path: ["credentialSubject", "locality"], values: ["Utrecht", "Rijnstad"] }])
    expect(q.credentials.find((c) => c.id === "phone")!.claims).toBeUndefined()
  })

  test("a design becomes a runnable scenario with its setup", () => {
    const s = compileDesign(exact, "x")
    expect(s.id).toBe("mine:x")
    expect(s.irma && s.dcql).toBeTruthy()
    expect(s.wallet.before).toEqual([{ card: "address", values: { city: "Utrecht" }, state: "expired" }])
  })

  test("an empty design has no variant", () => {
    const s = compileDesign({ ...hotel, request: [] }, "x")
    expect(s.irma).toBeUndefined()
    expect(s.unavailable.irma).toBeTruthy()
  })
})

describe("copies of the built-ins", () => {
  test("every built-in variant copies without throwing, and compiles again", () => {
    for (const s of SCENARIOS) {
      for (const v of ["irma", "dcql"] as const) {
        if (!s[v]) continue
        const { design } = copyScenario(s, v)
        expect(parseDesign(JSON.parse(JSON.stringify(design)))).not.toBeNull()
        compileDesign(design, "copy")
      }
    }
  })

  test("an IRMA copy round-trips", () => {
    const { design } = copyScenario({ ...SCENARIOS[0], irma: { request: buildIrma(exact).request!, status: "native" } }, "irma")
    expect(buildIrma(design).request).toEqual(buildIrma(exact).request)
  })
})

describe("parsing", () => {
  test("drops unknown cards and claims, keeps the rest", () => {
    const d = parseDesign({ v: 1, request: [{ type: "card", card: "toString", claims: {} }, { type: "card", card: "email", claims: { email: { mode: "is", value: "a" }, __proto__x: {} } }], setup: [] })!
    expect(d.request).toHaveLength(1)
    expect(Object.keys((d.request[0] as { claims: object }).claims)).toEqual(["email"])
  })
})

describe("options of several cards", () => {
  const together: Design = {
    v: 1,
    title: "",
    description: "",
    lookFor: [],
    request: [
      {
        id: "g",
        type: "one",
        name: "",
        optional: false,
        children: [
          { id: "p", type: "card", card: "passport", claims: {} },
          { id: "a", type: "all", children: [{ id: "x", type: "card", card: "personal", claims: {} }, { id: "y", type: "card", card: "address", claims: {} }] },
          { id: "b", type: "all", children: [{ id: "e", type: "card", card: "email", claims: {} }, { id: "f", type: "card", card: "phone", claims: {} }] },
        ],
      },
    ],
    setup: [],
  }

  test("DCQL: an all-of option lists every card", () => {
    const q = buildDcql(together).request as { credential_sets: { options: string[][] }[] }
    expect(q.credential_sets[0].options).toEqual([["passport"], ["personal", "address"], ["email", "phone"]])
  })

  // Without the option IRMA can't hold.
  const singletons: Design = { ...together, request: [{ ...(together.request[0] as GroupBlock), children: (together.request[0] as GroupBlock).children.slice(0, 2) }] }

  test("IRMA: an all-of option is one con", () => {
    const disclose = (buildIrma(singletons).request as { disclose: unknown[][][] }).disclose
    expect(disclose[0]).toEqual([["irma-demo.nijmegen.travelDocument"], ["irma-demo.gemeente.personalData", "irma-demo.gemeente.address"]])
  })

  test("IRMA refuses an option with two non-singleton cards", () => {
    const built = buildIrma(together)
    expect(built.request).toBeNull()
    expect(built.problems.some((n) => n.includes("Email address + Mobile number"))).toBe(true)
  })

  test("a copy keeps an option of several cards together", () => {
    const { design } = copyScenario({ ...SCENARIOS[0], irma: { request: buildIrma(singletons).request!, status: "native" } }, "irma")
    const group = design.request[0] as { children: { type: string }[] }
    expect(group.children.map((c) => c.type)).toEqual(["card", "all"])
  })
})

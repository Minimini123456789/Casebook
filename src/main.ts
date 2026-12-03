// Casebook: the case board's people, gossip and town map in a tab of its own. Read only: every change (a suspect's
// status, notes, the timeline, accusing) is made on the case board in Mystery. The data comes from this app's plugin
// (plugins/casebook), which reads Roleplay's case files through the read grant and builds the player's view with the
// same code the Vertep board uses, so it fits any case file.
import "./app.css";

type Group = "victim" | "suspect" | "town";
interface Field { label: string; text: string }
interface Relation { name: string; label: string; id: string }
interface Person { id: string; name: string; aliases: string[]; group: Group; summary: string; fields: Field[]; relations: Relation[] }
interface BoardPerson {
  id: string; name: string; status: string; note: string; claim: string; met?: boolean; linkedClues: number
  reads?: { at: number; suspicious: boolean; tell: string; context: string }[]
  talks?: { at: number; day: number; time: string; text: string }[]
}
interface Clue { id: string; name: string; text: string; place: string; spot: string; links: string[] }
interface Source { id: string; name: string; kind: "person" | "place" }
interface Rumour { id: string; name: string; says: string; start?: boolean; sighting?: boolean; time?: string; place?: string; about: string; from: string; important: boolean; asClue: boolean; confirmed: boolean; truth?: string; fromIds: Source[]; aboutIds: string[] }
interface Link { key: string; a: string; b: string; labels: string[] }
interface View {
  people: BoardPerson[]; clues: Clue[]; difficulty: string; accusations: number
  timeline?: { id: string; time: string; text: string; locked?: boolean }[]
  victim: { id: string; name: string; found: string }
  ended: null | { result: string; grade?: "full" | "motive" | "clue" | "name"; solution: { killer: string; motive: string; method: string; time: string } }
}
interface CaseData { view: View; people: Person[]; places: { id: string; name: string }[]; gossip: Rumour[]; links: Link[]; world: string; title: string }
interface ClueRow {
  id: string; name: string; text: string; place: string; spot: string; found: boolean; how: string; extra: boolean; image: null | { key: string; at: number; from?: string }
  /** where a drawn picture is set, from the case file: the place, the spot and the World's description of the place */
  drawPlace?: string; drawSpot?: string; look?: string
  /** the case file's Picture line: what to draw, when the author wrote one */
  picture?: string
}
interface BoardSpot { x: number; y: number; r: number }
interface Board { items: Record<string, BoardSpot>; off: string[]; strings: [string, string][] }
interface CaseRow { chatId: string; title: string; file: string; world: string; difficulty: string; phase: string; ended: boolean; at: number }

const API = "/v1/apps/casebook";
const root = document.getElementById("app")!;

const st: {
  cases: CaseRow[] | null; chatId: string; data: CaseData | null; error: string
  tab: "board" | "people" | "night" | "gossip" | "map" | "clues"; selected: string; filter: string; loading: boolean; at: number
  clues: ClueRow[] | null; author: boolean; thumbs: Map<string, string>; busyClue: string; clueError: string; drawing: string
  /** clues waiting to be drawn, in order (the one being drawn is `drawing`) */
  queue: string[]; drawErrors: string[]
  pictureStyle: null | { style: string; custom: boolean; fallback: string }; styleOpen: boolean; styleSaving: boolean
  /** the style box's text while it is being edited (kept across redraws) */
  styleDraft: string | null
  /** this case's corkboard (null until read), its zoom and whether the tray of cards not pinned is open */
  board: Board | null; zoom: number; tray: boolean
} = { board: null, zoom: 1, tray: false, drawing: "", queue: [], drawErrors: [], pictureStyle: null, styleOpen: false, styleSaving: false, styleDraft: null, cases: null, chatId: "", data: null, error: "", tab: "people", selected: "", filter: "", loading: false, at: 0, clues: null, author: false, thumbs: new Map(), busyClue: "", clueError: "" }

const remember = (k: string, v?: string): string => {
  try {
    if (v !== undefined) localStorage.setItem("casebook." + k, v)
    return localStorage.getItem("casebook." + k) ?? ""
  } catch { return v ?? "" }
}
st.chatId = remember("chat")
st.tab = (remember("tab") as typeof st.tab) || "board"
st.zoom = Math.min(1.4, Math.max(0.4, Number(remember("zoom")) || 1))
st.author = remember("author") === "1"

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!)

async function get<T>(path: string): Promise<T> {
  const r = await fetch(API + path)
  const b = await r.json().catch(() => ({})) as T & { error?: string }
  if (!r.ok || (b as { error?: string }).error) throw new Error((b as { error?: string }).error || `Casebook could not load (${r.status})`)
  return b
}

async function send<T>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch(API + path, { method, headers: { "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) })
  const b = await r.json().catch(() => ({})) as T & { error?: string }
  if (!r.ok || (b as { error?: string }).error) throw new Error((b as { error?: string }).error || `Casebook could not save (${r.status})`)
  return b
}

async function loadClues() {
  if (!st.chatId) { st.clues = null; return }
  const r = await get<{ clues: ClueRow[] }>(`/casebook/clues?chatId=${encodeURIComponent(st.chatId)}&author=${st.author ? "1" : "0"}`)
  st.clues = r.clues
  // thumbnails of the attached pictures, read once per version
  await Promise.all(r.clues.filter((c) => c.image && !st.thumbs.has(c.image.key + "@" + c.image.at)).map(async (c) => {
    try {
      const t = await get<{ dataUrl?: string }>(`/casebook/clue-image?chatId=${encodeURIComponent(st.chatId)}&clueId=${encodeURIComponent(c.id)}`)
      if (t.dataUrl) st.thumbs.set(c.image!.key + "@" + c.image!.at, t.dataUrl)
    } catch { /* shown without a thumbnail */ }
  }))
}

/** A picture made small enough to keep and to send: at most 1280 px on its longest side, as JPEG. */
function shrink(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const fr = new FileReader()
    fr.onerror = () => reject(new Error("The file could not be read."))
    fr.onload = () => {
      const img = new Image()
      img.onerror = () => reject(new Error("That file is not a picture this browser can open."))
      img.onload = () => {
        const max = 1280
        const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight))
        const c = document.createElement("canvas")
        c.width = Math.max(1, Math.round(img.naturalWidth * k))
        c.height = Math.max(1, Math.round(img.naturalHeight * k))
        const g = c.getContext("2d")
        if (!g) { reject(new Error("This browser cannot shrink pictures.")); return }
        g.fillStyle = "#000"; g.fillRect(0, 0, c.width, c.height)
        g.drawImage(img, 0, 0, c.width, c.height)
        resolve(c.toDataURL("image/jpeg", 0.88))
      }
      img.src = String(fr.result)
    }
    fr.readAsDataURL(file)
  })
}

async function attach(clueId: string, file: File) {
  st.busyClue = clueId; st.clueError = ""; draw()
  try {
    const dataUrl = await shrink(file)
    await send("POST", "/casebook/clue-image", { chatId: st.chatId, clueId, dataUrl })
    await loadClues()
  } catch (e) { st.clueError = e instanceof Error ? e.message : String(e) }
  finally { st.busyClue = ""; draw() }
}

// ---------- drawing a clue picture with the image model ----------
/** A spot out in the open; anything else is taken to be inside a room (desks, counters, pews, cabinets). */
const OUTDOOR = /\b(yard|schoolyard|path|graveyard|churchyard|outside|outdoors|snow|porch|step|steps|street|road|harbour|harbor|quay|pier|dock|jetty|garden|field|beach|shore|forest|woods|trail|tracks?|square|bridge)\b/i
const lower = (t: string) => (/^(the|a|an|under|behind|beside|inside|on|in|by|near|at)\b/i.test(t) ? t.charAt(0).toLowerCase() + t.slice(1) : t)

/** What the picture shows: the case file's Picture line when the author wrote one, else the clue's own text (with its
 *  name in front when the text does not already say what the thing is). Same rule as the chat (clue-art.tsx). */
function clueThing(c: ClueRow): string {
  const pic = (c.picture || "").trim()
  if (pic) return pic.replace(/[.\s]+$/, "")
  const name = c.name.trim()
  const text = c.text.trim().replace(/[.\s]+$/, "")
  const head = (name.toLowerCase().match(/[a-zæøåäöü]{3,}/g) || []).pop() || ""
  if (!text) return lower(name)
  return head && text.toLowerCase().includes(head) ? text : `${lower(name)}: ${text}`
}

/** The picture prompt, the same shape the chat uses: the object first as a close-up still life, then a short soft
 *  backdrop of the spot and place from the case file (indoors or out), then a plain-scene line, then the clue style.
 *  Positive words only: image models read "no text" as "text". */
export function cluePrompt(c: ClueRow, style: string): string {
  const spot = lower((c.drawSpot || c.spot || "").trim())
  const place = lower((c.drawPlace || c.place || "").trim())
  const where = spot && place ? `${spot} in ${place}` : spot || place
  const outdoors = OUTDOOR.test(`${spot} ${place}`)
  return [
    `A close-up of ${clueThing(c)}, just as it was found and left: seen at a slight angle, ordinary and a little untidy, with the wear, smudges and dust of real use, simply lying where it was.`,
    where
      ? outdoors
        ? `Behind it, soft and out of focus: ${where}, outdoors.`
        : `Behind it, soft and out of focus: the inside of ${where}, an interior with its walls, floor and furniture, lit from within.`
      : "",
    "Only the object and its surroundings: an empty, quiet scene with plain, unmarked surfaces.",
    `Style: ${style.trim() || "a painting"}`,
  ].filter(Boolean).join(" ")
}

/** Draw one clue with Mystery's image model and the clue style, and keep the result as its picture. */
async function drawOne(clueId: string): Promise<void> {
  const c = st.clues?.find((x) => x.id === clueId)
  if (!c) return
  try {
    const img = await get<{ enabled: boolean; prefix: string; negative: string; model: string }>("/casebook/image-style")
    const look = await get<{ style: string }>("/casebook/picture-style").then((r) => r.style).catch(() => img.prefix)
    let prompt = cluePrompt(c, look)
    if (img.negative.trim()) prompt += `\n(Avoid: ${img.negative.trim()})`
    const r = await fetch("/v1/images", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ prompt, aspect: "square", ...(img.model ? { model: img.model } : {}) }) })
    const b = await r.json().catch(() => ({})) as { url?: string; error?: string }
    if (!r.ok || !b.url) throw new Error(r.status === 503 ? "No image model is set up. Pick one under Image Generation in Mystery's settings." : b.error || "The picture could not be drawn.")
    const pic = await fetch(b.url)
    if (!pic.ok) throw new Error("The drawn picture could not be read.")
    const dataUrl = await shrink(await pic.blob())
    await send("POST", "/casebook/clue-image", { chatId: st.chatId, clueId, dataUrl })
    await loadClues()
  } catch (e) { st.drawErrors = [...st.drawErrors, `${c.name}: ${e instanceof Error ? e.message : String(e)}`] }
}

/** The drawing line: press every sparkle you like, they are drawn one after another (one image model, one at a time). */
function queueDraw(clueId: string) {
  if (st.drawing === clueId) return
  if (st.queue.includes(clueId)) st.queue = st.queue.filter((x) => x !== clueId) // pressed again: out of the line
  else st.queue = [...st.queue, clueId]
  draw()
  void runQueue()
}
let running = false
async function runQueue() {
  if (running) return
  running = true
  try {
    while (st.queue.length) {
      const next = st.queue[0]!
      st.queue = st.queue.slice(1)
      st.drawing = next
      draw()
      await drawOne(next)
      st.drawing = ""
      draw()
    }
  } finally { running = false; st.drawing = ""; draw() }
}

async function loadStyle() {
  try { st.pictureStyle = await get<{ style: string; custom: boolean; fallback: string }>("/casebook/picture-style") } catch { /* shown without */ }
}
async function saveStyle(style: string) {
  st.styleSaving = true; draw()
  try { st.pictureStyle = await send<{ style: string; custom: boolean; fallback: string }>("PUT", "/casebook/picture-style", { style }); st.styleDraft = null }
  catch (e) { st.clueError = e instanceof Error ? e.message : String(e) }
  finally { st.styleSaving = false; draw() }
}

async function detach(clueId: string) {
  st.busyClue = clueId; st.clueError = ""; draw()
  try {
    await send("DELETE", `/casebook/clue-image?chatId=${encodeURIComponent(st.chatId)}&clueId=${encodeURIComponent(clueId)}`)
    await loadClues()
  } catch (e) { st.clueError = e instanceof Error ? e.message : String(e) }
  finally { st.busyClue = ""; draw() }
}

async function load(quiet = false) {
  if (st.loading) return
  st.loading = true
  if (!quiet) draw()
  try {
    const { cases } = await get<{ cases: CaseRow[] }>("/casebook/cases")
    st.cases = cases
    if (!cases.some((c) => c.chatId === st.chatId)) st.chatId = cases[0]?.chatId ?? ""
    remember("chat", st.chatId)
    st.data = st.chatId ? await get<CaseData>("/casebook/view?chatId=" + encodeURIComponent(st.chatId)) : null
    await loadClues().catch((e) => { st.clueError = e instanceof Error ? e.message : String(e) })
    if (!st.pictureStyle) await loadStyle()
    // the corkboard: read once per case; clues and rumours that turned up since get a spot of their own
    if (st.chatId && boardChat !== st.chatId) { st.board = null; await loadBoard().catch((e) => { st.clueError = e instanceof Error ? e.message : String(e) }); boardChat = st.chatId }
    else if (st.board && st.data && placeNew(st.data)) saveBoard()
    st.error = ""
    st.at = Date.now()
  } catch (e) {
    st.error = e instanceof Error ? e.message : String(e)
  } finally {
    st.loading = false
    draw()
  }
}

// ---------- pieces ----------
const STATUS: Record<string, string> = { suspect: "Suspect", "ruled-out": "Ruled out", unknown: "Unknown" }
const GROUP_LABEL: Record<Group, string> = { victim: "Victim", suspect: "Suspect", town: "Townsfolk" }

function chip(id: string, name: string, kind: "person" | "place" = "person") {
  return kind === "person" && id
    ? `<button class="chip" data-person="${esc(id)}">${esc(name)}</button>`
    : `<span class="chip chip-place">${esc(name)}</span>`
}

function personName(id: string) {
  return st.data?.people.find((p) => p.id === id)?.name ?? id
}

function rumoursOf(id: string) {
  const g = st.data?.gossip ?? []
  return { from: g.filter((r) => r.fromIds.some((s) => s.id === id)), about: g.filter((r) => r.aboutIds.includes(id)) }
}

function rumourLine(r: Rumour) {
  const flags = [r.start && "Known from the start", r.important && "Important", r.asClue && "Taken as a clue", r.confirmed && "Confirmed", r.truth && `Truth: ${r.truth}`].filter(Boolean)
  return `<li class="rumour">
    <div class="rumour-head"><span class="rumour-name">${esc(r.name)}</span>${flags.map((f) => `<span class="flag">${esc(f)}</span>`).join("")}</div>
    <p class="says">“${esc(r.says)}”</p>
    <div class="row"><span class="k">From</span>${r.fromIds.length ? r.fromIds.map((s) => chip(s.id, s.name, s.kind)).join("") : `<span class="muted">${esc(r.from)}</span>`}</div>
    <div class="row"><span class="k">About</span>${r.aboutIds.length ? r.aboutIds.map((id) => chip(id, personName(id))).join("") : `<span class="muted">${esc(r.about || "—")}</span>`}</div>
  </li>`
}

function card(p: Person) {
  const b = st.data!.view.people.find((x) => x.id === p.id)
  const g = rumoursOf(p.id)
  const clues = st.data!.view.clues.filter((c) => c.links.includes(p.id))
  const status = b ? STATUS[b.status] ?? "Unknown" : ""
  const sel = st.selected === p.id
  return `<article class="card card-${p.group} ${sel ? "sel" : ""}" id="p-${esc(p.id)}" data-card="${esc(p.id)}">
    <header class="card-head">
      <h3>${esc(p.name)}</h3>
      <div class="badges">
        <span class="badge badge-${p.group}">${GROUP_LABEL[p.group]}</span>
        ${b && b.status !== "unknown" ? `<span class="badge status-${esc(b.status)}">${esc(status)}</span>` : ""}
        ${b && b.met === false ? `<span class="badge badge-dim">Not met yet</span>` : ""}
      </div>
    </header>
    ${p.summary ? `<p class="summary">${esc(p.summary)}</p>` : ""}
    ${p.fields.length ? `<dl class="fields">${p.fields.map((f) => `<dt>${esc(f.label)}</dt><dd>${esc(f.text)}</dd>`).join("")}</dl>` : ""}
    ${p.relations.length ? `<div class="block"><h4>Relationships</h4><ul class="rels">${p.relations.map((r) => `<li>${r.id ? chip(r.id, r.name) : `<span class="chip chip-place">${esc(r.name)}</span>`}${r.label ? `<span class="rel-label">${esc(r.label)}</span>` : ""}</li>`).join("")}</ul></div>` : ""}
    ${b && (b.reads?.length || b.talks?.length || clues.length || b.note || b.claim) ? `<div class="block known"><h4>What you know</h4>
      ${b.claim ? `<p><span class="k">Says</span> ${esc(b.claim)}</p>` : ""}
      ${(b.talks ?? []).slice().reverse().map((t) => `<p class="talk"><span class="k">Talk${t.day ? ` · Day ${t.day}` : ""}${t.time ? ` · ~${esc(t.time)}` : ""}</span> ${esc(t.text)}</p>`).join("")}
      ${(b.reads ?? []).slice().reverse().map((r) => `<p class="${r.suspicious ? "read-bad" : "read-ok"}"><span class="k">Read: ${r.suspicious ? "suspicious" : "nothing unusual"}</span>${r.suspicious && r.tell ? ` ${esc(r.tell)}` : ""}${r.context ? ` <span class="muted">(while: “${esc(r.context)}”)</span>` : ""}</p>`).join("")}
      ${clues.length ? `<p><span class="k">Linked clues</span> ${clues.map((c) => `<span class="chip chip-clue">${esc(c.name)}</span>`).join("")}</p>` : ""}
      ${b.note ? `<p><span class="k">Your note</span> ${esc(b.note)}</p>` : ""}
    </div>` : ""}
    ${g.from.length || g.about.length ? `<div class="block"><h4>Gossip</h4>
      ${g.about.length ? `<p class="k">Said about ${esc(p.name.split(" ")[0])}</p><ul class="rumours">${g.about.map(rumourLine).join("")}</ul>` : ""}
      ${g.from.length ? `<p class="k">Heard from ${esc(p.name.split(" ")[0])}</p><ul class="rumours">${g.from.map(rumourLine).join("")}</ul>` : ""}
    </div>` : ""}
  </article>`
}

function peopleTab(d: CaseData) {
  const q = st.filter.trim().toLowerCase()
  const match = (p: Person) => !q || [p.name, ...p.aliases, p.summary, ...p.fields.map((f) => f.text)].join(" ").toLowerCase().includes(q)
  const sec = (title: string, list: Person[], note = "") => list.length
    ? `<section class="group"><h2>${esc(title)} <span class="count">${list.length}</span></h2>${note ? `<p class="muted small">${esc(note)}</p>` : ""}<div class="cards">${list.map(card).join("")}</div></section>`
    : ""
  const by = (g: Group) => d.people.filter((p) => p.group === g && match(p))
  return `<div class="toolbar"><input class="search" id="filter" placeholder="Find a person…" value="${esc(st.filter)}" aria-label="Find a person"></div>
    ${sec("Victim", by("victim"))}
    ${sec("Suspects", by("suspect"), "The case board's suspects. Mark them on the case board in Mystery.")}
    ${sec("The town", by("town"), "Everyone else in the World.")}
    ${!d.people.some(match) ? `<p class="empty">Nobody matches “${esc(st.filter)}”.</p>` : ""}`
}

function gossipTab(d: CaseData) {
  if (!d.gossip.length) return `<p class="empty">No gossip heard yet. Rumours turn up when their source is in the scene.</p>`
  const people = d.people.filter((p) => { const g = rumoursOf(p.id); return g.from.length || g.about.length })
  const unlinked = d.gossip.filter((r) => !r.aboutIds.length && !r.fromIds.some((s) => s.kind === "person"))
  return `<p class="muted small">Gossip is not evidence: it may be true, false or twisted. Each rumour is filed under who it came from and who it is about.</p>
    <div class="gossip-grid">
      ${people.map((p) => { const g = rumoursOf(p.id); return `<section class="gcard">
        <h3>${chip(p.id, p.name)} <span class="badge badge-${p.group}">${GROUP_LABEL[p.group]}</span></h3>
        ${g.about.length ? `<p class="k">About them · ${g.about.length}</p><ul class="rumours">${g.about.map(rumourLine).join("")}</ul>` : ""}
        ${g.from.length ? `<p class="k">From them · ${g.from.length}</p><ul class="rumours">${g.from.map(rumourLine).join("")}</ul>` : ""}
      </section>` }).join("")}
      ${unlinked.length ? `<section class="gcard"><h3>Places and the town</h3><ul class="rumours">${unlinked.map(rumourLine).join("")}</ul></section>` : ""}
    </div>`
}

/** Where everyone was: one row per suspect across the night. The day as everyone saw it (Today), who could vouch for
 *  them (Sleeps), their own story and what came out in talks; then the sightings the watchers have told, by the clock.
 *  Only what the player has: claims once told, sightings once heard. */
function nightTab(d: CaseData) {
  const field = (id: string, label: string) => d.people.find((p) => p.id === id)?.fields.find((f) => f.label.toLowerCase() === label)?.text ?? ""
  const facts = (d.view.timeline ?? []).filter((t) => t.locked)
  const seen = d.gossip.filter((g) => g.sighting).sort((a, b) => nightMin(a.time) - nightMin(b.time))
  const rows = [d.view.victim, ...d.view.people].filter(Boolean)
  return `<p class="muted small">Where each person says they were, who can vouch for them, and what the watchers saw. Fixed hours come from the day everyone saw; the night is what you can find out.</p>
    ${facts.length ? `<section class="gcard night-facts"><h3>Known facts</h3><ul class="rumours">${facts.map((f) => `<li><b>${esc(f.time || "")}</b> ${esc(f.text)}</li>`).join("")}</ul></section>` : ""}
    <div class="night-table" role="table">
      <div class="night-row night-head" role="row"><span role="columnheader">Person</span><span role="columnheader">The day (fixed)</span><span role="columnheader">Sleeps · who can vouch</span><span role="columnheader">Their story</span></div>
      ${rows.map((p) => {
        const bp = d.view.people.find((x) => x.id === p.id)
        const victim = p.id === d.view.victim.id
        const story = victim ? "the victim" : bp?.claim ? esc(bp.claim) : `<span class="muted">not told yet</span>`
        const talks = (bp?.talks ?? []).slice(-2).map((t) => `<div class="small muted">Talk${t.time ? " " + esc(t.time) : ""}: ${esc(t.text)}</div>`).join("")
        return `<div class="night-row" role="row"><span role="cell">${chip(p.id, p.name)}</span><span role="cell" class="small">${esc(field(p.id, "today")) || `<span class="muted">not written</span>`}</span><span role="cell" class="small">${esc(field(p.id, "sleeps")) || `<span class="muted">not known</span>`}</span><span role="cell" class="small">${story}${talks}</span></div>`
      }).join("")}
    </div>
    <section class="gcard"><h3>Seen in the night</h3>${seen.length ? `<ul class="rumours">${seen.map((g) => `<li><b>${esc(g.time || "")}</b> at ${esc(g.place || g.about)}: “${esc(g.says)}” <span class="muted">${esc(g.from)}</span></li>`).join("")}</ul>` : `<p class="muted small">Nothing yet. People with a view of the night (a window over the square, a barn door) tell what they saw when you talk to them.</p>`}</section>`
}
/** Minutes after noon, so a night runs in order: 22:00 before 00:40 before 03:00. */
function nightMin(t?: string) {
  const m = /(\d{1,2}):(\d{2})/.exec(t ?? "")
  if (!m) return 9999
  const x = Number(m[1]) * 60 + Number(m[2])
  return (x + 12 * 60) % (24 * 60)
}

function mapTab(d: CaseData) {
  const ids = new Set<string>()
  for (const l of d.links) { ids.add(l.a); ids.add(l.b) }
  const nodes = d.people.filter((p) => ids.has(p.id) || p.group !== "town")
  if (nodes.length < 2) return `<p class="empty">The World's records name no relationships between people yet.</p>`
  // a ring: the victim at the top, then suspects, then the town, so the case's people sit together
  const order = [...nodes.filter((p) => p.group === "victim"), ...nodes.filter((p) => p.group === "suspect"), ...nodes.filter((p) => p.group === "town")]
  const W = 900, H = 640, cx = W / 2, cy = H / 2 + 6, R = Math.min(W, H) / 2 - 90
  const pos = new Map(order.map((p, i) => {
    const a = -Math.PI / 2 + (i / order.length) * Math.PI * 2
    return [p.id, { x: cx + R * Math.cos(a), y: cy + R * Math.sin(a), a }]
  }))
  const sel = st.selected
  const edges = d.links.filter((l) => pos.has(l.a) && pos.has(l.b)).map((l) => {
    const A = pos.get(l.a)!, B = pos.get(l.b)!
    const on = sel && (l.a === sel || l.b === sel)
    const dim = sel && !on
    const mx = (A.x + B.x) / 2 + (cx - (A.x + B.x) / 2) * 0.18, my = (A.y + B.y) / 2 + (cy - (A.y + B.y) / 2) * 0.18
    // the label sits near the other person, so the labels of one person's ties spread out instead of piling up
    const far = l.a === sel ? B : A, near = l.a === sel ? A : B
    const lx = 0.32 * near.x + 0.68 * far.x + (mx - (A.x + B.x) / 2) * 0.4, ly = 0.32 * near.y + 0.68 * far.y + (my - (A.y + B.y) / 2) * 0.4 + 16
    return `<g class="edge ${on ? "on" : ""} ${dim ? "dim" : ""}">
      <path d="M${A.x.toFixed(1)},${A.y.toFixed(1)} Q${mx.toFixed(1)},${my.toFixed(1)} ${B.x.toFixed(1)},${B.y.toFixed(1)}"><title>${esc(personName(l.a))} — ${esc(personName(l.b))}: ${esc(l.labels.join("; "))}</title></path>
      ${on ? `<text x="${lx.toFixed(1)}" y="${ly.toFixed(1)}" class="edge-label">${esc(l.labels.join(" · ").slice(0, 46))}</text>` : ""}
    </g>`
  }).join("")
  const dots = order.map((p) => {
    const P = pos.get(p.id)!
    const right = Math.cos(P.a) >= -0.01
    const lx = P.x + (right ? 16 : -16), anchor = right ? "start" : "end"
    const dim = sel && sel !== p.id && !d.links.some((l) => (l.a === sel && l.b === p.id) || (l.b === sel && l.a === p.id))
    return `<g class="node node-${p.group} ${sel === p.id ? "sel" : ""} ${dim ? "dim" : ""}" data-person="${esc(p.id)}" tabindex="0" role="button" aria-label="${esc(p.name)}">
      <circle cx="${P.x.toFixed(1)}" cy="${P.y.toFixed(1)}" r="${p.group === "town" ? 8 : 11}"></circle>
      <text x="${lx.toFixed(1)}" y="${(P.y + 4).toFixed(1)}" text-anchor="${anchor}">${esc(p.name)}</text>
    </g>`
  }).join("")
  const picked = sel ? d.people.find((p) => p.id === sel) : null
  return `<div class="map-wrap">
    <div class="map">
      <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Who is tied to whom">${edges}${dots}</svg>
      <div class="legend"><span><i class="dot dot-victim"></i>Victim</span><span><i class="dot dot-suspect"></i>Suspect</span><span><i class="dot dot-town"></i>Townsfolk</span><span class="muted">From the World's “Relationships” lines. Click a person.</span></div>
    </div>
    <aside class="map-side">${picked ? card(picked) : `<p class="empty">Pick someone on the map to see their card.</p>`}</aside>
  </div>`
}

function cluesTab() {
  const list = st.clues ?? []
  const cardOf = (c: ClueRow) => {
    const thumb = c.image ? st.thumbs.get(c.image.key + "@" + c.image.at) : ""
    const busy = st.busyClue === c.id
    const drawing = st.drawing === c.id
    const inLine = st.queue.indexOf(c.id)
    return `<article class="clue ${c.found ? "" : "clue-hidden"}">
      <div class="clue-pic">${drawing ? `<span class="muted small drawing">Drawing…</span>` : inLine >= 0 ? `<span class="muted small">Waiting to be drawn (${inLine + 1} in line)</span>` : thumb ? `<img src="${esc(thumb)}" alt="Picture for ${esc(c.name)}">` : c.image ? `<span class="muted small">${c.image.from === "saved" ? "Picture drawn in the chat" : "Picture attached"}</span>` : `<span class="muted small">No picture: drawn by the image model when found</span>`}</div>
      <div class="clue-body">
        <header class="card-head"><h3>${esc(c.name)}</h3><div class="badges">
          <span class="badge ${c.found ? "badge-suspect" : "badge-dim"}">${c.found ? "Found" : "Not found yet"}</span>
          ${c.extra ? `<span class="badge" title="Made by the case writer for this game">This game only</span>` : ""}
        </div></header>
        <p class="summary">${esc(c.text)}</p>
        ${c.place || c.spot ? `<p class="small muted">${esc([c.spot, c.place].filter(Boolean).join(" · "))}</p>` : ""}
        <div class="clue-actions">
          <label class="btn ${busy ? "disabled" : ""}">${busy ? "Saving…" : c.image ? "Replace picture" : "+ Picture"}<input type="file" accept="image/*" data-attach="${esc(c.id)}" hidden ${busy ? "disabled" : ""}></label>
          ${c.image ? `<button class="btn btn-quiet" data-detach="${esc(c.id)}" ${busy ? "disabled" : ""}>Remove</button>` : ""}
        </div>
      </div>
      <button class="ai-draw ${drawing ? "on" : inLine >= 0 ? "queued" : ""}" data-draw="${esc(c.id)}" ${busy || drawing ? "disabled" : ""} title="${drawing ? "Drawing the picture…" : inLine >= 0 ? "In line to be drawn: press again to take it out" : c.image ? "Draw a new picture with the image model (replaces this one)" : "Draw a picture with the image model"}" aria-label="Draw a picture of ${esc(c.name)} with the image model">${inLine >= 0 ? `<span class="ai-num">${inLine + 1}</span>` : ""}
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 3l1.6 4.4L16 9l-4.4 1.6L10 15l-1.6-4.4L4 9l4.4-1.6z"/><path d="M18 13l.9 2.1L21 16l-2.1.9L18 19l-.9-2.1L15 16l2.1-.9z"/><path d="M18 2.5l.6 1.4 1.4.6-1.4.6L18 6.5l-.6-1.4-1.4-.6 1.4-.6z"/></svg>
      </button>
    </article>`
  }
  return `<div class="toolbar clue-bar">
      <label class="switch"><input type="checkbox" id="author" ${st.author ? "checked" : ""}> Author mode: show every clue in the case <span class="spoiler">spoilers</span></label>
    </div>
    ${st.drawing || st.queue.length ? `<div class="draw-line"><span>Drawing ${esc(st.clues?.find((x) => x.id === st.drawing)?.name ?? "…")}${st.queue.length ? ` · ${st.queue.length} waiting` : ""}</span>${st.queue.length ? `<button class="btn btn-quiet" id="clear-line">Clear the line</button>` : ""}</div>` : ""}
    ${st.drawErrors.length ? `<div class="notice">Not drawn: ${st.drawErrors.map(esc).join("; ")} <button class="btn btn-quiet" id="clear-errors">OK</button></div>` : ""}
    <details class="style-box" ${st.styleOpen ? "open" : ""}>
      <summary>Picture style${st.pictureStyle && !st.pictureStyle.custom ? " (default)" : ""}</summary>
      <p class="muted small">How every clue picture looks, here and in the chat. Describe the look only (paint, palette, light), not a place or the weather: those pull every picture outdoors.</p>
      <textarea id="style-text" rows="3">${esc(st.styleDraft ?? st.pictureStyle?.style ?? "")}</textarea>
      <div class="clue-actions">
        <button class="btn" id="style-save" ${st.styleSaving ? "disabled" : ""}>${st.styleSaving ? "Saving…" : "Save style"}</button>
        ${st.pictureStyle?.custom ? `<button class="btn btn-quiet" id="style-reset">Back to the default</button>` : ""}
      </div>
    </details>
    <p class="muted small">A picture attached here is posted in the chat when the clue is found, in place of a drawn one. Case-file clues keep their picture for every game of this case, even if the case is imported again; the case writer's extra clues keep it for this game only.</p>
    ${st.clueError ? `<div class="notice">${esc(st.clueError)}</div>` : ""}
    ${list.length ? `<div class="clue-grid">${list.map(cardOf).join("")}</div>` : `<p class="empty">${st.author ? "This case has no clues." : "No clues found yet. Turn on Author mode to attach pictures before you play."}</p>`}`
}

function closed(v: View) {
  if (!v.ended) return ""
  const s = v.ended.solution
  const grade = { full: "Solved and fully proved.", motive: "Solved: right killer and motive, but the key clue did not prove it.", clue: "Solved: right killer and the clue held, but the motive was wrong.", name: "Solved on a hunch: right killer, wrong motive and clue." }
  const said = v.ended.result === "solved" ? grade[v.ended.grade ?? "full"] : "The killer got away."
  return `<section class="closed"><h2>Case closed</h2><p>${esc(said)}</p>
    <dl class="fields"><dt>Killer</dt><dd>${esc(s.killer)}</dd><dt>Motive</dt><dd>${esc(s.motive)}</dd><dt>Method</dt><dd>${esc(s.method)}</dd><dt>When</dt><dd>${esc(s.time)}</dd></dl></section>`
}

// ---------- the page ----------
// ---------- the corkboard ----------
const CORK_W = 2600
const CORK_H = 1700
const ITEM_W: Record<string, number> = { p: 184, c: 168, g: 164 }
type BoardCard = { key: string; kind: "p" | "c" | "g"; html: string; title: string }

/** Every card the case can put on the board: the victim, the suspects and the rest of the town, the clues found so far
 *  and the rumours heard. Only what the board shows in Mystery: never a clue not found yet. */
function boardCards(d: CaseData): BoardCard[] {
  const out: BoardCard[] = []
  const byId = new Map(d.view.people.map((p) => [p.id, p]))
  for (const p of d.people) {
    const b = byId.get(p.id)
    const stamp = p.group === "victim" ? `<span class="stamp-ink stamp-red">Deceased</span>`
      : b?.status === "suspect" ? `<span class="stamp-ink stamp-red">Suspect</span>`
      : b?.status === "ruled out" || b?.status === "ruled-out" ? `<span class="stamp-ink stamp-green">Ruled out</span>`
      : p.group === "suspect" ? `<span class="stamp-ink">Person of interest</span>` : ""
    out.push({
      key: "p:" + p.id, kind: "p", title: p.name,
      html: `<div class="file-tab">${p.group === "victim" ? "Victim" : p.group === "suspect" ? "Suspect" : "Townsfolk"}</div>
        <div class="mug" aria-hidden="true">${esc(initials(p.name))}</div>
        <h4>${esc(p.name)}</h4>
        ${p.summary ? `<p class="file-line">${esc(clip(p.summary, 90))}</p>` : ""}
        ${b && b.met === false ? `<p class="file-line pencil">not met yet</p>` : ""}
        ${stamp}`,
    })
  }
  const pics = new Map((st.clues ?? []).map((c) => [c.id, c]))
  for (const c of d.view.clues) {
    const row = pics.get(c.id)
    const thumb = row?.image ? st.thumbs.get(row.image.key + "@" + row.image.at) : ""
    out.push({
      key: "c:" + c.id, kind: "c", title: c.name,
      html: `<div class="photo">${thumb ? `<img src="${esc(thumb)}" alt="" draggable="false">` : `<span>${esc(c.name)}</span>`}</div>
        <p class="caption">${esc(c.name)}</p>
        <p class="tag-line">${esc([c.spot, c.place].filter(Boolean).join(" · "))}</p>`,
    })
  }
  for (const r of d.gossip) {
    out.push({
      key: "g:" + r.id, kind: "g", title: r.name,
      html: `<p class="note-head">${esc(r.name)}${r.important ? " !" : ""}</p><p class="note-text">“${esc(clip(r.says, 110))}”</p>${r.from ? `<p class="note-from">— ${esc(clip(r.from, 40))}</p>` : ""}`,
    })
  }
  return out
}
const initials = (n: string) => n.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("")
const clip = (t: string, n: number) => (t.length > n ? t.slice(0, n - 1).trimEnd() + "…" : t)
/** A card goes on the board by itself the first time: the victim, the suspects, clues and rumours. Townsfolk wait in
 *  the tray until you pin them. */
const startsOnBoard = (d: CaseData, key: string) => {
  if (!key.startsWith("p:")) return true
  const p = d.people.find((x) => "p:" + x.id === key)
  return !!p && p.group !== "town"
}

/** Give every card that has no spot yet one: people along the top, clues in the middle, rumours below. */
function placeNew(d: CaseData): boolean {
  const b = st.board!
  let changed = false
  const next = { p: 0, c: 0, g: 0 }
  const taken = (k: "p" | "c" | "g") => Object.keys(b.items).filter((x) => x.startsWith(k + ":")).length
  for (const k of ["p", "c", "g"] as const) next[k] = taken(k)
  for (const card of boardCards(d)) {
    if (b.items[card.key] || b.off.includes(card.key)) continue
    if (!startsOnBoard(d, card.key)) { b.off.push(card.key); changed = true; continue }
    const i = next[card.kind]++
    const perRow = card.kind === "p" ? 11 : 12
    const top = card.kind === "p" ? 60 : card.kind === "c" ? 470 : 1180
    const rowH = card.kind === "p" ? 330 : card.kind === "c" ? 300 : 240
    b.items[card.key] = {
      x: 60 + (i % perRow) * (card.kind === "p" ? 220 : 205) + (Math.floor(i / perRow) % 2) * 40,
      y: top + Math.floor(i / perRow) * rowH + ((i * 37) % 30),
      r: Math.round((((i * 53) % 9) - 4) * 0.8 * 10) / 10,
    }
    changed = true
  }
  return changed
}

async function loadBoard() {
  if (!st.chatId) return
  const r = await get<{ board: Board }>("/casebook/board?chatId=" + encodeURIComponent(st.chatId))
  st.board = r.board
  if (st.data && placeNew(st.data)) saveBoard()
}
let saveTimer: number | undefined
let boardChat = ""
function saveBoard() {
  if (!st.board || !st.chatId) return
  window.clearTimeout(saveTimer)
  const chatId = st.chatId
  const board = st.board
  saveTimer = window.setTimeout(() => {
    void send("PUT", "/casebook/board?chatId=" + encodeURIComponent(chatId), { chatId, board }).catch((e) => { st.clueError = e instanceof Error ? e.message : String(e); draw() })
  }, 350)
}

const pinOf = (key: string) => {
  const it = st.board?.items[key]
  return it ? { x: it.x + (ITEM_W[key[0]!] ?? 170) / 2, y: it.y + 9 } : null
}
/** Red wool between two pins: a little slack, so it hangs. */
function woolPath(a: { x: number; y: number }, b: { x: number; y: number }) {
  const mx = (a.x + b.x) / 2
  const my = (a.y + b.y) / 2 + Math.min(70, Math.hypot(b.x - a.x, b.y - a.y) * 0.08)
  return `M${a.x},${a.y} Q${mx},${my} ${b.x},${b.y}`
}
function woolSvg(): string {
  const b = st.board
  if (!b) return ""
  const on = (k: string) => !!b.items[k] && !b.off.includes(k)
  return b.strings.filter(([a, c]) => on(a) && on(c)).map(([a, c]) => {
    const p = pinOf(a)!, q = pinOf(c)!
    const mx = (p.x + q.x) / 2, my = (p.y + q.y) / 2 + Math.min(70, Math.hypot(q.x - p.x, q.y - p.y) * 0.08) / 2
    return `<g class="strand"><path class="wool" d="${woolPath(p, q)}"/><path class="wool-fibre" d="${woolPath(p, q)}"/>
      <circle class="knot" cx="${mx}" cy="${my}" r="7" data-cut="${esc(a + "|" + c)}"><title>Cut this wool</title></circle></g>`
  }).join("")
}
function redrawWool() {
  const svg = document.getElementById("wool-strands")
  if (svg) svg.innerHTML = woolSvg()
}

function boardTab(d: CaseData) {
  if (!st.board) return `<p class="empty">Opening the board…</p>`
  const b = st.board
  const cards = boardCards(d)
  const on = cards.filter((c) => b.items[c.key] && !b.off.includes(c.key))
  const off = cards.filter((c) => b.off.includes(c.key) || !b.items[c.key])
  const z = st.zoom
  return `<div class="board-tools">
      <span class="hint">Drag a card to move it. Drag from its pin to another card for red wool; click the knot on a strand to cut it. Double-click a card to open it.</span>
      <span class="tools-right">
        <button class="btn btn-quiet" data-zoom="-1" aria-label="Zoom out">−</button>
        <span class="zoom-val">${Math.round(z * 100)}%</span>
        <button class="btn btn-quiet" data-zoom="1" aria-label="Zoom in">+</button>
        <button class="btn btn-quiet" id="tray-toggle">${st.tray ? "Hide" : "Show"} the tray${off.length ? ` (${off.length})` : ""}</button>
        <button class="btn btn-quiet" id="board-tidy" title="Put every card back in its first place; the wool stays">Tidy up</button>
      </span>
    </div>
    <div class="board-wrap ${st.tray ? "with-tray" : ""}">
      <div class="cork-wrap" id="cork-wrap"><div class="cork-size" style="width:${CORK_W * z}px;height:${CORK_H * z}px">
        <div class="cork" id="cork" style="width:${CORK_W}px;height:${CORK_H}px;transform:scale(${z})">
          ${on.map((c) => {
            const it = b.items[c.key]!
            return `<div class="pin-item kind-${c.kind}" data-key="${esc(c.key)}" style="left:${it.x}px;top:${it.y}px;width:${ITEM_W[c.kind]}px;--rot:${it.r}deg" title="${esc(c.title)}">
              <span class="pin" data-pin="${esc(c.key)}" title="Drag to another card to tie red wool"></span>
              <button class="unpin" data-unpin="${esc(c.key)}" title="Take off the board" aria-label="Take ${esc(c.title)} off the board">×</button>
              ${c.html}
            </div>`
          }).join("")}
          <svg class="wool-layer" width="${CORK_W}" height="${CORK_H}" viewBox="0 0 ${CORK_W} ${CORK_H}"><g id="wool-strands">${woolSvg()}</g><path id="wool-draft" class="wool" d=""/></svg>
        </div>
      </div></div>
      ${st.tray ? `<aside class="tray"><h3>Not on the board</h3>${off.length ? off.map((c) => `<button class="tray-item kind-${c.kind}" data-add="${esc(c.key)}">${c.kind === "p" ? "File" : c.kind === "c" ? "Photo" : "Note"} · ${esc(c.title)}</button>`).join("") : `<p class="muted small">Everything is pinned.</p>`}</aside>` : ""}
    </div>`
}

// dragging: a card (move) or a pin (wool); pointer coordinates are turned into the cork's own, unscaled ones
let drag: null
  | { kind: "move"; key: string; el: HTMLElement; sx: number; sy: number; ox: number; oy: number; moved: boolean }
  | { kind: "wool"; from: string } = null
function corkPoint(e: PointerEvent) {
  const cork = document.getElementById("cork")!
  const r = cork.getBoundingClientRect()
  return { x: (e.clientX - r.left) / st.zoom, y: (e.clientY - r.top) / st.zoom }
}
root.addEventListener("pointerdown", (e) => {
  if (st.tab !== "board" || !st.board || e.button !== 0) return
  const t = e.target as HTMLElement
  const pin = t.closest<HTMLElement>("[data-pin]")
  if (pin) {
    e.preventDefault()
    drag = { kind: "wool", from: pin.dataset.pin! }
    document.body.classList.add("tying")
    return
  }
  if (t.closest("button, a, input")) return
  const el = t.closest<HTMLElement>(".pin-item")
  if (!el) return
  const key = el.dataset.key!
  const it = st.board.items[key]
  if (!it) return
  e.preventDefault()
  drag = { kind: "move", key, el, sx: e.clientX, sy: e.clientY, ox: it.x, oy: it.y, moved: false }
  el.classList.add("lifted")
})
window.addEventListener("pointermove", (e) => {
  if (!drag || !st.board) return
  if (drag.kind === "move") {
    const dx = (e.clientX - drag.sx) / st.zoom, dy = (e.clientY - drag.sy) / st.zoom
    if (!drag.moved && Math.hypot(dx, dy) < 3) return
    drag.moved = true
    const w = ITEM_W[drag.key[0]!] ?? 170
    const it = st.board.items[drag.key]!
    it.x = Math.round(Math.min(CORK_W - w, Math.max(0, drag.ox + dx)))
    it.y = Math.round(Math.min(CORK_H - 60, Math.max(0, drag.oy + dy)))
    drag.el.style.left = it.x + "px"
    drag.el.style.top = it.y + "px"
    redrawWool()
  } else {
    const a = pinOf(drag.from)
    const p = corkPoint(e)
    const path = document.getElementById("wool-draft")
    if (a && path) path.setAttribute("d", woolPath(a, p))
  }
})
window.addEventListener("pointerup", (e) => {
  if (!drag || !st.board) return
  const d = drag
  drag = null
  document.body.classList.remove("tying")
  if (d.kind === "move") {
    d.el.classList.remove("lifted")
    if (d.moved) saveBoard()
    return
  }
  document.getElementById("wool-draft")?.setAttribute("d", "")
  const under = document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null
  const target = under?.closest<HTMLElement>(".pin-item")?.dataset.key
  if (!target || target === d.from) return
  const exists = st.board.strings.some(([a, c]) => (a === d.from && c === target) || (a === target && c === d.from))
  if (!exists) { st.board.strings.push([d.from, target]); redrawWool(); saveBoard() }
})
root.addEventListener("dblclick", (e) => {
  if (st.tab !== "board") return
  const key = (e.target as HTMLElement).closest<HTMLElement>(".pin-item")?.dataset.key
  if (!key) return
  const id = key.slice(2)
  if (key.startsWith("p:")) { st.tab = "people"; st.selected = id; remember("tab", st.tab); draw(); document.getElementById("p-" + id)?.scrollIntoView({ behavior: "smooth", block: "center" }) }
  else if (key.startsWith("c:")) { st.tab = "clues"; remember("tab", st.tab); draw() }
  else { st.tab = "gossip"; remember("tab", st.tab); draw() }
})

function draw() {
  // a card or a strand in the hand: the page is drawn again when it is let go
  if (drag) return
  const d = st.data
  const cases = st.cases ?? []
  const keepFocus = document.activeElement?.id === "filter"
  const caret = keepFocus ? (document.activeElement as HTMLInputElement).selectionStart : null
  root.innerHTML = `
  <div class="shell">
    <header class="top">
      <div class="brand"><span class="stamp">CASEBOOK</span>${d ? `<span class="sub">${esc(d.world || d.title)} · ${esc(d.view.difficulty)}${d.view.ended ? " · closed" : ""}</span>` : ""}</div>
      <div class="controls">
        ${cases.length > 1 ? `<select id="case" aria-label="Which case">${cases.map((c) => `<option value="${esc(c.chatId)}" ${c.chatId === st.chatId ? "selected" : ""}>${esc(c.title)}${c.world ? " — " + esc(c.world) : ""}${c.ended ? " (closed)" : ""}</option>`).join("")}</select>` : ""}
        <button id="refresh" class="btn" ${st.loading ? "disabled" : ""}>${st.loading ? "Loading…" : "Refresh"}</button>
      </div>
    </header>
    ${d ? `<nav class="tabs" role="tablist">
      ${(["board", "people", "night", "gossip", "clues", "map"] as const).map((t) => `<button role="tab" aria-selected="${st.tab === t}" data-tab="${t}" class="tab ${st.tab === t ? "on" : ""}">${t === "board" ? "Board" : t === "people" ? `People <span class="count">${d.people.length}</span>` : t === "night" ? "Whereabouts" : t === "gossip" ? `Gossip <span class="count">${d.gossip.length}</span>` : t === "clues" ? `Clues <span class="count">${d.view.clues.length}</span>` : "Town map"}</button>`).join("")}
    </nav>` : ""}
    <main class="body ${st.tab === "board" ? "body-board" : ""}">
      ${st.error ? `<div class="notice">${esc(st.error)}</div>` : ""}
      ${!st.error && st.cases && !cases.length ? `<p class="empty">No case is running yet. Start one from the Case tab in a Mystery chat, then come back here.</p>` : ""}
      ${!st.error && !st.cases ? `<p class="empty">Opening the casebook…</p>` : ""}
      ${d ? closed(d.view) + (st.tab === "board" ? boardTab(d) : st.tab === "people" ? peopleTab(d) : st.tab === "night" ? nightTab(d) : st.tab === "gossip" ? gossipTab(d) : st.tab === "clues" ? cluesTab() : mapTab(d)) : ""}
    </main>
    <footer class="foot">Changes to the case are made on the case board in Mystery; Casebook keeps only your corkboard and the pictures you attach${st.at ? ` · updated ${new Date(st.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : ""}</footer>
  </div>`
  if (keepFocus) {
    const f = document.getElementById("filter") as HTMLInputElement | null
    if (f) { f.focus(); if (caret !== null) f.setSelectionRange(caret, caret) }
  }
}

root.addEventListener("click", (e) => {
  const t = e.target as HTMLElement
  const tab = t.closest<HTMLElement>("[data-tab]")
  if (tab) { st.tab = tab.dataset.tab as typeof st.tab; remember("tab", st.tab); draw(); return }
  if (t.closest("#refresh")) { void load(); return }
  const cut = t.closest<SVGElement>("[data-cut]")
  if (cut && st.board) { const [a, c] = cut.dataset.cut!.split("|"); st.board.strings = st.board.strings.filter(([x, y]) => !((x === a && y === c) || (x === c && y === a))); redrawWool(); saveBoard(); return }
  const unpin = t.closest<HTMLElement>("[data-unpin]")
  if (unpin && st.board) { const k = unpin.dataset.unpin!; if (!st.board.off.includes(k)) st.board.off.push(k); saveBoard(); draw(); return }
  const add = t.closest<HTMLElement>("[data-add]")
  if (add && st.board) {
    const k = add.dataset.add!
    st.board.off = st.board.off.filter((x) => x !== k)
    // pinned where you are looking
    const wrap = document.getElementById("cork-wrap")
    const x = wrap ? (wrap.scrollLeft + 80) / st.zoom : 60, y = wrap ? (wrap.scrollTop + 80) / st.zoom : 60
    st.board.items[k] = { x: Math.round(x), y: Math.round(y), r: 0 }
    saveBoard(); draw(); return
  }
  if (t.closest("#tray-toggle")) { st.tray = !st.tray; draw(); return }
  if (t.closest("#board-tidy") && st.board && st.data) {
    if (!window.confirm("Put every card back in its first place? The red wool stays.")) return
    st.board.items = {}; st.board.off = []; placeNew(st.data); saveBoard(); draw(); return
  }
  const zb = t.closest<HTMLElement>("[data-zoom]")
  if (zb) { st.zoom = Math.min(1.4, Math.max(0.4, Math.round((st.zoom + Number(zb.dataset.zoom) * 0.1) * 10) / 10)); remember("zoom", String(st.zoom)); draw(); return }
  const dr = t.closest<HTMLElement>("[data-draw]")
  if (dr) { queueDraw(dr.dataset.draw!); return }
  if (t.closest("#clear-line")) { st.queue = []; draw(); return }
  if (t.closest("#clear-errors")) { st.drawErrors = []; draw(); return }
  if (t.closest("#style-save")) { st.styleOpen = true; void saveStyle((document.getElementById("style-text") as HTMLTextAreaElement | null)?.value ?? ""); return }
  if (t.closest("#style-reset")) { st.styleOpen = true; void saveStyle(""); return }
  if (t.closest(".style-box summary")) { st.styleOpen = !st.styleOpen; return }
  const det = t.closest<HTMLElement>("[data-detach]")
  if (det) { void detach(det.dataset.detach!); return }
  const person = t.closest<HTMLElement>("[data-person]")
  if (person) {
    const id = person.dataset.person!
    st.selected = st.selected === id && st.tab === "map" ? "" : id
    if (st.tab === "gossip") { st.tab = "people"; remember("tab", st.tab) }
    draw()
    if (st.tab === "people") document.getElementById("p-" + id)?.scrollIntoView({ behavior: "smooth", block: "center" })
  }
})
root.addEventListener("keydown", (e) => {
  const node = (e.target as HTMLElement).closest<HTMLElement>("g[data-person]")
  if (node && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); node.dispatchEvent(new MouseEvent("click", { bubbles: true })) }
  if (e.key === "Escape" && st.selected) { st.selected = ""; draw() }
})
root.addEventListener("change", (e) => {
  const t = e.target as HTMLElement
  if (t.id === "author") {
    st.author = (t as HTMLInputElement).checked; remember("author", st.author ? "1" : "0")
    void loadClues().catch((e) => { st.clueError = e instanceof Error ? e.message : String(e) }).finally(draw)
    return
  }
  const att = (t as HTMLInputElement).dataset?.attach
  if (att) { const f = (t as HTMLInputElement).files?.[0]; if (f) void attach(att, f); return }
  if (t.id === "case") { st.board = null; boardChat = ""; st.chatId = (t as HTMLSelectElement).value; remember("chat", st.chatId); st.selected = ""; void load() }
})
root.addEventListener("input", (e) => {
  if ((e.target as HTMLElement).id === "style-text") { st.styleDraft = (e.target as HTMLTextAreaElement).value; return }
  const t = e.target as HTMLInputElement
  if (t.id === "filter") { st.filter = t.value; draw() }
})
// the board changes while you play in Mystery: read again when this tab comes back into view
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") void load(true) })
window.addEventListener("focus", () => { if (Date.now() - st.at > 3000) void load(true) })

draw()
void load()

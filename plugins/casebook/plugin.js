// Casebook plugin: built from Roleplay's Cases plugin (read-only use) + plugin-src/casebook.js. Do not edit; run build.sh.
/**
 * Cases: murder mysteries on top of World (Molfar Vertep, local plugin).
 *
 * World keeps the public world: people, places and groups as records. A case file adds the mystery layer to the
 * records of one saved world (by record id, never a copy): each person's marks, weak point and tells, each place's
 * hiding spots, the clues, the gossip and the rules. When a case starts in a chat, code builds a hidden case from it:
 * the victim, the killer, the meaning of every clue, where each clue lies, who lies about what. One model call (the
 * case writer) adds the prose: motive, method, the night's timeline, each person's cover story. The solution is locked
 * for the whole game; the story model only ever gets the slice of it the scene needs, through `llmRequest`.
 * The player is the investigator and never sees the solution until the case ends.
 *
 * No dice: Search finds what is in the spot named, Press cracks a lie only with evidence that contradicts it, Read them
 * always shows the tell of someone who lies. The only way to lose is wrong accusations.
 *
 * Independent of every other system. It reads (never writes) the Dashboard's newest snapshot for the place and who is
 * present, and the chat's World records for names. It writes the World library only when importing a case text.
 *
 * Files (fs root = the app's data/):
 *   cases/config.json              { v: 1, model }   the case writer's model ("" = the chat's model, else the app's)
 *   cases/files/<fileId>.json      the case file: the mystery layer of one saved world (cleanFile below)
 *   cases/state/<chatId>.json      the running case of a chat (cleanState below); holds the solution
 *
 * Routes (under /v1/apps/roleplay/):
 *   GET    /cases/files                     { files: [row] }
 *   GET    /cases/file?id=                  { file, world: { id, name, records } | null }
 *   PUT    /cases/file  {file}              save (create when no id); { file }
 *   DELETE /cases/file?id=                  { ok }
 *   POST   /cases/import {text, name?}      a case text (the authoring format) → a saved world + a case file; { fileId, worldId, warnings }
 *   POST   /cases/check {fileId}            what a case built from this file would look like: { ok, problems, killers }
 *   GET    /cases/config | PUT {model}
 *   POST   /cases/start {chatId, fileId, difficulty?}   build the case (two-phase: one case-writer call); { ok, view }
 *   GET    /cases/state?chatId=             the player's view (never the solution before the end)
 *   POST   /cases/action {chatId, kind, npc?, spot?, evidence?}   search | question | press | read | leave
 *   PUT    /cases/board {chatId, op, ...}   the player's own marks and notes
 *   POST   /cases/accuse {chatId, suspect, motive, clue}
 *   POST   /cases/toggle {chatId, on}       pause or resume the case notes
 *   POST   /cases/mystery {chatId, on}      Mystery mode: the chat's prompt switches for the other systems (MYSTERY_KEYS)
 *   DELETE /cases/state?chatId=             drop the chat's case
 */

// ==== BEGIN GENERATED: src/lib/chat-store.js (bun scripts/sync-chat-store.ts) ====
/**
 * A chat's transcript on disk (Molfar.Vertep#537). Pasted into every plugin that reads or writes transcripts by
 * `bun scripts/sync-chat-store.ts`: edit this file, run the script, commit all. No imports, no host calls but `fsx`.
 *
 * - One copy of the chosen text. A line keeps `text`; `swipes[swipe]` is stored as null when it is the same text, and a
 *   message with one version stores no `swipes` at all. A greeting keeps both, since its swipes are raw (`{{user}}`) and
 *   `text` is expanded. Reading puts the full shape back, so every reader sees what it always saw.
 * - Pieces. A chat of more than CHAT_TAIL_MAX messages (or CHAT_TAIL_CHARS of lines) keeps its older messages in closed
 *   parts, `chats/<id>.parts/<n>.jsonl`, and only the live tail `chats/<id>.jsonl` is rewritten on a send. A part is
 *   rewritten only when a message in it changed. The meta lists the parts (`transcript.parts`) and carries what the
 *   chat list shows (`count`, `preview`, `hasUser`), so the list reads no transcript.
 * - Read on touch. `chats/<id>.parts/index.json` keeps the light fields of every message in the parts (id, swipe, role,
 *   name, flags: everything but CHAT_HEAVY). A read gives the tail's messages whole and the parts' messages as stand-ins
 *   with those fields; the first read or write of a heavy field (`text`, `swipes`, `extra`, ...) of one of them reads its
 *   part and fills every message of that part. A reader that needs only the message keys, or only the newest messages,
 *   never reads an old part. A save leaves a part alone when none of its stand-ins was touched.
 * - Order. A save that changes the set of parts writes the new parts and the index, then the meta, then the tail, then
 *   the meta again, and removes the parts no longer listed last. A reader that comes in between sees a message twice
 *   (once in a part, once in the old tail), never a hole; the reader keeps one copy of each id, the newer file's. The
 *   index is trusted for a part only when its `rev` is the one the meta lists.
 */

const CHAT_TAIL_MAX = 200;
const CHAT_PART_MSGS = 100;
// JS characters of lines: at most about three bytes each, so a part stays well under the engine's 4 MB write cap
const CHAT_PART_CHARS = 600000;
const CHAT_TAIL_CHARS = 900000;
/** The fields a stand-in leaves in its part until something touches them. */
const CHAT_HEAVY = ["text", "swipes", "extra", "translation", "attachments", "directions", "reasoning", "mes", "parts", "tools"];

const chatTailPath = (id) => "chats/" + id + ".jsonl";
const chatMetaPath = (id) => "chats/" + id + ".meta.json";
const chatPartsDir = (id) => "chats/" + id + ".parts";
const chatPartPath = (id, n) => chatPartsDir(id) + "/" + n + ".jsonl";
const chatIndexPath = (id) => chatPartsDir(id) + "/index.json";

const chatIsObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const chatHasId = (m) => m.id !== undefined && m.id !== null && m.id !== "";
const CHAT_HEAVY_SET = new Set(CHAT_HEAVY);
// what a read leaves on its array (not enumerable, so it never reaches JSON): the file texts it read, so a save of the
// same array rewrites only the files whose text changed without reading them again
const CHAT_READ = "__chatRead";
// what a stand-in carries until it is filled (not enumerable): { view, n, pos, row, len }
const CHAT_STUB = "__chatStub";
const CHAT_LOST = "__chatLost";
// where a message of a closed part came from (not enumerable, kept after a fill): { n, pos, rev }
const CHAT_FROM = "__chatFrom";
const chatSame = (a, b) => a === b || (typeof a === "object" && typeof b === "object" && JSON.stringify(a) === JSON.stringify(b));

/** A message as it is kept on disk: the chosen text once. `m` is not changed. */
function chatPack(m) {
  if (!chatIsObj(m) || typeof m.text !== "string" || !Array.isArray(m.swipes) || !Number.isInteger(m.swipe)) return m;
  if (m.swipes[m.swipe] !== m.text) return m;
  const o = Object.assign({}, m);
  if (m.swipes.length === 1 && m.swipe === 0) delete o.swipes;
  else {
    o.swipes = m.swipes.slice();
    o.swipes[m.swipe] = null;
  }
  return o;
}

/** A line as read back, in its full shape (changed in place and returned). */
function chatUnpack(m) {
  if (!chatIsObj(m) || typeof m.text !== "string" || !Number.isInteger(m.swipe)) return m;
  if (!Array.isArray(m.swipes)) {
    if (m.swipe === 0) m.swipes = [m.text];
  } else if (m.swipes[m.swipe] === null) m.swipes[m.swipe] = m.text;
  return m;
}

/** The parts the meta lists: [{n, count, first, last, user, rev}]. */
function chatPartsOf(meta) {
  const t = chatIsObj(meta) && chatIsObj(meta.transcript) ? meta.transcript : null;
  if (!t || !Array.isArray(t.parts)) return [];
  return t.parts.filter((p) => chatIsObj(p) && Number.isInteger(p.n) && p.n > 0);
}

function chatReadMeta(fsx, id) {
  try {
    const m = JSON.parse(fsx.read(chatMetaPath(id)));
    return chatIsObj(m) ? m : null;
  } catch {
    return null;
  }
}

/** Part numbers on disk, for a meta that does not say (one written before parts, or rebuilt by hand). */
function chatPartsOnDisk(fsx, id) {
  let names = [];
  try {
    names = fsx.list(chatPartsDir(id)) || [];
  } catch {
    return [];
  }
  return names
    .map((f) => /^([1-9][0-9]*)\.jsonl$/.exec(f))
    .filter(Boolean)
    .map((x) => Number(x[1]))
    .sort((a, b) => a - b);
}

/** The messages of one file's text, in full shape; lines that do not parse are left out. */
function chatParseLines(s) {
  const out = [];
  for (const line of s.split("\n")) {
    if (!line.trim()) continue;
    let m;
    try {
      m = JSON.parse(line);
    } catch {
      continue;
    }
    if (chatIsObj(m)) out.push(chatUnpack(m));
  }
  return out;
}

/**
 * What the engine reported for the chosen versions of some messages (`extra.usage`): how many had a usage, tokens in
 * and out, tokens read from the provider's cache, and the cost of those whose cost is known (as the page counts it: a
 * `costTotal` of 0 with tokens is not a known cost). Kept per part in the index, so the page's chat totals need no old
 * part.
 */
function chatUseOf(msgs, into) {
  const u = into || { n: 0, tin: 0, tout: 0, cached: 0, cost: 0, costN: 0 };
  for (const m of msgs) {
    const x = chatIsObj(m) && chatIsObj(m.extra) ? m.extra.usage : null;
    if (!chatIsObj(x)) continue;
    const i = Number(x.input) || 0;
    const o = Number(x.output) || 0;
    u.n++;
    u.tin += i;
    u.tout += o;
    u.cached += Number(x.cacheRead) || 0;
    if (x.costTotal != null && !(x.costTotal === 0 && i + o > 0)) {
      u.cost += Number(x.costTotal) || 0;
      u.costN++;
    }
  }
  return u;
}
const chatUseAdd = (u, v) => {
  for (const k of ["n", "tin", "tout", "cached", "cost", "costN"]) u[k] += Number(v[k]) || 0;
  return u;
};

/**
 * The usage totals (see chatUseOf) of the first `k` messages of a read: a whole part from its index entry, the rest
 * message by message. The page adds these to what it counts in the messages it holds.
 */
function chatUseBefore(msgs, k) {
  const read = msgs && msgs[CHAT_READ];
  const index = (read && read.index) || {};
  const u = chatUseOf([]);
  let i = 0;
  while (i < k) {
    const o = chatIsObj(msgs[i]) ? msgs[i][CHAT_FROM] : null;
    const e = o && o.pos === 0 ? index[o.n] : null;
    const len = e && chatIsObj(e.use) ? e.rows.length : 0;
    const end = len ? msgs[i + len - 1] : null;
    const eo = chatIsObj(end) ? end[CHAT_FROM] : null;
    if (len && i + len <= k && eo && eo.n === o.n && eo.pos === len - 1) {
      chatUseAdd(u, e.use);
      i += len;
      continue;
    }
    chatUseOf([msgs[i]], u);
    i++;
  }
  return u;
}

/** A message's light fields, in its key order, heavy ones as 0 (what the index keeps). */
function chatRowOf(m) {
  const row = {};
  for (const k of Object.keys(m)) row[k] = CHAT_HEAVY_SET.has(k) ? 0 : m[k];
  return row;
}

/** One part of a view, read once: its messages by id and by place. */
function chatPartOf(view, n) {
  let p = view.parts.get(n);
  if (p) return p;
  const rel = chatPartPath(view.id, n);
  const s = String(view.fsx.read(rel));
  view.raw[rel] = s;
  const msgs = chatParseLines(s);
  const byId = new Map();
  for (const m of msgs) if (chatHasId(m) && !byId.has(String(m.id))) byId.set(String(m.id), m);
  p = { msgs, byId };
  view.parts.set(n, p);
  return p;
}

/** Fill a stand-in from its part: its heavy fields, and the light ones nobody changed since the read. */
function chatFill(m) {
  const s = m[CHAT_STUB];
  if (!s) return;
  delete m[CHAT_STUB];
  let full = null;
  try {
    const p = chatPartOf(s.view, s.n);
    full = (chatHasId(m) && p.byId.get(String(m.id))) || p.msgs[s.pos] || null;
    if (full && chatHasId(m) && String(full.id) !== String(m.id)) full = null;
  } catch {}
  if (!full) {
    // the part changed or went since the read: find the message in the files as they are now
    try {
      const got = chatCollect(s.view.fsx, s.view.id, chatListed(s.view.fsx, s.view.id, chatReadMeta(s.view.fsx, s.view.id)), null);
      full = got.out.find((x) => chatHasId(x) && chatHasId(m) && String(x.id) === String(m.id)) || null;
    } catch {}
  }
  if (!full) {
    Object.defineProperty(m, CHAT_LOST, { value: true, enumerable: false, configurable: true });
    full = {};
  }
  // only the heavy fields still waiting for their part: one a caller set on the stand-in (a field the message did not
  // have, e.g. a first translation) is the caller's and stays
  for (const k of Object.keys(m)) {
    if (!CHAT_HEAVY_SET.has(k)) continue;
    const d = Object.getOwnPropertyDescriptor(m, k);
    if (!d || !d.get) continue;
    if (k in full) Object.defineProperty(m, k, { value: full[k], writable: true, enumerable: true, configurable: true });
    else delete m[k];
  }
  // a heavy field the read had and the caller deleted stays deleted; one the part gained since the read comes in
  for (const k of Object.keys(full)) {
    if (CHAT_HEAVY_SET.has(k)) {
      if (!(k in m) && !(k in s.row)) m[k] = full[k];
    } else if (!(k in m) ? !(k in s.row) : chatSame(m[k], s.row[k])) m[k] = full[k];
  }
}

/** A stand-in for a message of part `n` at `pos`, from its index row. */
function chatStub(view, n, pos, row, len) {
  const m = {};
  for (const k of Object.keys(row)) {
    if (!CHAT_HEAVY_SET.has(k)) {
      m[k] = row[k];
      continue;
    }
    Object.defineProperty(m, k, {
      enumerable: true,
      configurable: true,
      get() {
        chatFill(m);
        return m[k];
      },
      set(v) {
        chatFill(m);
        m[k] = v;
      },
    });
  }
  Object.defineProperty(m, CHAT_STUB, { value: { view, n, pos, row, len }, enumerable: false, configurable: true });
  return m;
}

/**
 * Where a message of a closed part lies: { n, pos, rev } (its part, its place in it, the part's rev), or null for a
 * message of the tail, one made since the read, or a part without a rev. A part's messages change only with its rev,
 * so whatever is worked out from them once can be kept by (n, rev, pos).
 */
function chatOrigin(m) {
  const o = chatIsObj(m) ? m[CHAT_FROM] : null;
  return o && Number.isInteger(o.rev) ? o : null;
}

/** A stand-in nobody touched: its heavy fields unread and its light fields as the index has them. */
function chatIntact(m, id) {
  const s = chatIsObj(m) ? m[CHAT_STUB] : null;
  if (!s || s.view.id !== id) return null;
  const keys = Object.keys(m);
  const rowKeys = Object.keys(s.row);
  if (keys.length !== rowKeys.length) return null;
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (k !== rowKeys[i]) return null;
    if (CHAT_HEAVY_SET.has(k)) {
      const d = Object.getOwnPropertyDescriptor(m, k);
      if (!d || !d.get) return null;
    } else if (!chatSame(m[k], s.row[k])) return null;
  }
  return s;
}

/** The index of the parts, by number, when it is the one the meta lists: {n: {rev, lens, rows}}. */
function chatTrustedIndex(fsx, id, meta) {
  const parts = chatPartsOf(meta);
  if (!parts.length) return {};
  let ix = null;
  try {
    ix = JSON.parse(fsx.read(chatIndexPath(id)));
  } catch {
    return {};
  }
  if (!chatIsObj(ix) || ix.v !== 1 || !Array.isArray(ix.parts)) return {};
  const out = {};
  for (const p of parts) {
    const e = ix.parts.find((x) => chatIsObj(x) && x.n === p.n);
    if (!e || !Number.isInteger(p.rev) || e.rev !== p.rev || !Array.isArray(e.rows) || e.rows.length !== p.count) continue;
    if (!Array.isArray(e.lens) || e.lens.length !== e.rows.length || !e.rows.every(chatIsObj)) continue;
    out[p.n] = e;
  }
  return out;
}

/** The part numbers to read: the meta's, or those on disk for a meta without the record. */
function chatListed(fsx, id, meta) {
  return chatIsObj(meta) && chatIsObj(meta.transcript) ? chatPartsOf(meta).map((p) => p.n) : chatPartsOnDisk(fsx, id);
}

/** The messages of the listed parts and the tail; parts with a trusted index entry as stand-ins (`index` null: none). */
function chatCollect(fsx, id, nums, index, revs) {
  const view = { fsx, id, raw: {}, parts: new Map(), index: index || {} };
  const from = (m, n, pos) => Object.defineProperty(m, CHAT_FROM, { value: { n, pos, rev: revs ? revs[n] : undefined }, enumerable: false, configurable: true });
  const out = [];
  const at = new Map();
  let missing = false;
  const put = (m) => {
    if (chatHasId(m)) {
      const k = String(m.id);
      // the same message in two files (a save in progress): the later file's copy, at the earlier place
      if (at.has(k)) {
        out[at.get(k)] = m;
        return;
      }
      at.set(k, out.length);
    }
    out.push(m);
  };
  for (const n of nums) {
    const e = index && index[n];
    if (e) {
      e.rows.forEach((row, pos) => put(from(chatStub(view, n, pos, row, e.lens[pos]), n, pos)));
      continue;
    }
    let p;
    try {
      p = chatPartOf(view, n);
    } catch {
      missing = true;
      continue;
    }
    p.msgs.forEach((m, pos) => put(from(m, n, pos)));
  }
  try {
    const s = String(fsx.read(chatTailPath(id)));
    view.raw[chatTailPath(id)] = s;
    for (const m of chatParseLines(s)) put(m);
  } catch {}
  return { out, view, missing };
}

/**
 * The chat's messages in order (the closed parts, then the tail), each in its full shape as far as any reader can
 * tell: a message of a part is read from its file when one of its heavy fields is first touched. Lines that do not
 * parse are left out. `meta` is the chat's meta when the caller has it (undefined: read it here).
 */
function chatMessages(fsx, id, meta) {
  let m = meta === undefined ? chatReadMeta(fsx, id) : meta;
  const revs = (x) => Object.fromEntries(chatPartsOf(x).map((p) => [p.n, p.rev]));
  let got = chatCollect(fsx, id, chatListed(fsx, id, m), chatTrustedIndex(fsx, id, m), revs(m));
  // a listed part went away: a save finished between our two reads; read again by its meta
  if (got.missing) {
    m = chatReadMeta(fsx, id);
    got = chatCollect(fsx, id, chatListed(fsx, id, m), chatTrustedIndex(fsx, id, m), revs(m));
  }
  Object.defineProperty(got.out, CHAT_READ, { value: { id, raw: got.view.raw, index: got.view.index }, enumerable: false });
  return got.out;
}

/** { meta, msgs } of a chat, or null when it has no meta. */
function chatRead(fsx, id) {
  const meta = chatReadMeta(fsx, id);
  if (!meta) return null;
  return { meta, msgs: chatMessages(fsx, id, meta) };
}

/** Which parts of a read were read from their files (for checks and measurements). */
function chatPartsRead(msgs) {
  const r = msgs && msgs[CHAT_READ];
  if (!r) return [];
  return Object.keys(r.raw)
    .map((rel) => /\/([1-9][0-9]*)\.jsonl$/.exec(rel))
    .filter(Boolean)
    .map((x) => Number(x[1]))
    .sort((a, b) => a - b);
}

/** What the chat list shows, from the messages. */
function chatSummaryOf(msgs, count) {
  const last = msgs.length ? msgs[msgs.length - 1] : null;
  return {
    count,
    preview: last && chatIsObj(last) ? String(last.text || "").slice(0, 160) : "",
    hasUser: msgs.some((m) => chatIsObj(m) && m.role === "user"),
  };
}

/**
 * The chat list's numbers for one chat: the meta's own when the tail on disk is the one the meta was written with
 * (`tailSize` is that file's size from fs.stat; null when unknown), else read from the files.
 */
function chatSummary(fsx, id, meta, tailSize) {
  const t = chatIsObj(meta) && chatIsObj(meta.transcript) ? meta.transcript : null;
  if (t && Number.isInteger(t.count) && Number.isInteger(t.tailSize) && t.tailSize === tailSize) {
    return { count: t.count, preview: String(t.preview || ""), hasUser: t.hasUser === true };
  }
  const parts = chatPartsOf(meta);
  if (t && parts.length && parts.every((p) => Number.isInteger(p.count))) {
    // the tail changed behind the meta's back (an older app, a hand edit): the parts' own numbers and the tail
    let lines = [];
    try {
      lines = String(fsx.read(chatTailPath(id))).split("\n").filter((l) => l.trim());
    } catch {}
    let last = null;
    for (let i = lines.length - 1; i >= 0 && !last; i--) {
      try {
        last = JSON.parse(lines[i]);
      } catch {}
    }
    return {
      count: parts.reduce((a, p) => a + p.count, 0) + lines.length,
      preview: last && chatIsObj(last) ? String(last.text || "").slice(0, 160) : "",
      hasUser: parts.some((p) => p.user === true) || lines.some((l) => l.includes('"role":"user"')),
    };
  }
  const msgs = chatMessages(fsx, id, meta);
  return chatSummaryOf(msgs, msgs.length);
}

/** Write `text` to `rel` unless the file already holds it (`raw` = what a read of the same array saw). */
function chatWriteIfChanged(fsx, rel, text, raw) {
  if (raw && Object.prototype.hasOwnProperty.call(raw, rel)) {
    if (raw[rel] === text) return false;
  } else {
    try {
      if (String(fsx.read(rel)) === text) return false;
    } catch {}
  }
  fsx.write(rel, text);
  return true;
}

/**
 * Where the parts of `msgs` fall: [{n, from, to, kept}] (`to` exclusive); the rest is the tail. An old part keeps its
 * number and its place: it ends after its last message, or, when that one is gone, before the first message of what
 * came after it. A part whose end cannot be found runs on into the next one (the next number goes), and an emptied part
 * goes. Messages past the old parts close into new parts, numbered above `top`, while the tail is too long.
 */
function chatPlan(prev, tailFirst, top, msgs, lenOf) {
  let total = 0;
  for (let k = 0; k < msgs.length; k++) total += lenOf(k);
  if (msgs.length <= CHAT_TAIL_MAX && total <= CHAT_TAIL_CHARS) return [];
  const first = new Map();
  msgs.forEach((m, k) => {
    if (chatIsObj(m) && chatHasId(m) && !first.has(String(m.id))) first.set(String(m.id), k);
  });
  const parts = [];
  let at = 0;
  let open = 0;
  for (let i = 0; i < prev.length; i++) {
    const p = prev[i];
    const where = (id) => {
      if (id === undefined || id === null || id === "") return -1;
      const k = first.get(String(id));
      return k === undefined || k < at ? -1 : k;
    };
    let end = -1;
    const j = where(p.last);
    if (j >= 0) end = j + 1;
    else {
      const q = where(i + 1 < prev.length ? prev[i + 1].first : tailFirst);
      if (q >= 0) end = q;
    }
    const n = open || p.n;
    if (end < 0) {
      open = n;
      continue;
    }
    open = 0;
    if (end > at) {
      parts.push({ n, from: at, to: end, kept: true });
      at = end;
    }
  }
  let left = msgs.length - at;
  let chars = 0;
  for (let k = at; k < msgs.length; k++) chars += lenOf(k);
  while (left > CHAT_TAIL_MAX || chars > CHAT_TAIL_CHARS) {
    let end = at;
    let c = 0;
    // at least one message to a part, at least one left in the tail
    while (end < msgs.length - 1 && end - at < CHAT_PART_MSGS && (end === at || c + lenOf(end) <= CHAT_PART_CHARS)) {
      c += lenOf(end);
      end++;
    }
    if (end === at) break;
    parts.push({ n: ++top, from: at, to: end, kept: false });
    left -= end - at;
    chars -= c;
    at = end;
  }
  return parts;
}

/**
 * Save a chat: its parts (only those whose text changed; a part none of whose stand-ins was touched is not even
 * rebuilt), the index, the tail, and the meta (its `transcript` is set here). Throws when a file cannot be written,
 * and when a message of the read could not be found in its part any more (nothing is written then).
 */
function chatSave(fsx, id, meta, msgs) {
  const read = msgs[CHAT_READ];
  const raw = read && read.id === id ? read.raw : null;
  const lines = new Array(msgs.length);
  const stubs = msgs.map((m) => chatIntact(m, id));
  const line = (k) => {
    if (lines[k] === undefined) {
      const m = msgs[k];
      if (chatIsObj(m) && m[CHAT_LOST]) throw new Error("chat " + id + " changed while it was read: a message of the read is gone from its part; nothing was saved");
      lines[k] = JSON.stringify(chatPack(m));
      if (chatIsObj(m) && m[CHAT_LOST]) throw new Error("chat " + id + " changed while it was read: a message of the read is gone from its part; nothing was saved");
    }
    return lines[k];
  };
  const lenOf = (k) => (stubs[k] ? stubs[k].len : line(k).length);
  const known = chatIsObj(meta.transcript);
  const prev = chatPartsOf(meta);
  const prevBy = new Map(prev.map((p) => [p.n, p]));
  // a meta that lost its record (rebuilt by hand) leaves parts on disk it does not name: none is kept, all go
  const onDisk = known ? prev.map((p) => p.n) : chatPartsOnDisk(fsx, id);
  const top = Math.max(0, ...prev.map((p) => p.n), ...onDisk);
  const plan = chatPlan(known ? prev : [], known ? meta.transcript.tailFirst : undefined, top, msgs, lenOf);
  // a part whose stand-ins are all there, untouched and in their place, is the file it was
  const untouched = (p) => {
    const old = prevBy.get(p.n);
    if (!p.kept || !old || old.count !== p.to - p.from || !Number.isInteger(old.rev)) return false;
    for (let k = p.from; k < p.to; k++) if (!stubs[k] || stubs[k].n !== p.n || stubs[k].pos !== k - p.from) return false;
    return true;
  };
  const same = plan.map(untouched);
  // every line that will be written is built before the first write, so a message that went missing stops the save
  const tailFrom = plan.length ? plan[plan.length - 1].to : 0;
  plan.forEach((p, i) => {
    if (!same[i]) for (let k = p.from; k < p.to; k++) line(k);
  });
  for (let k = tailFrom; k < msgs.length; k++) line(k);
  const text = (a, b) => (b > a ? lines.slice(a, b).join("\n") + "\n" : "");
  const listed = [];
  const entries = [];
  // an index entry without the usage totals is written again with them
  let indexOld = false;
  plan.forEach((p, i) => {
    const old = prevBy.get(p.n);
    let rev = old && Number.isInteger(old.rev) ? old.rev : 0;
    if (same[i]) {
      // the entry the stand-ins came from (a copied array of them still knows its read)
      const had = stubs[p.from].view.index ? stubs[p.from].view.index[p.n] : null;
      if (!(had && chatIsObj(had.use))) indexOld = true;
      const use = had && chatIsObj(had.use) ? had.use : chatUseOf(msgs.slice(p.from, p.to));
      entries.push({ n: p.n, rev, lens: stubs.slice(p.from, p.to).map((s) => s.len), rows: stubs.slice(p.from, p.to).map((s) => s.row), use });
    } else {
      const rel = chatPartPath(id, p.n);
      const wrote = p.kept && rev > 0 ? chatWriteIfChanged(fsx, rel, text(p.from, p.to), raw) : (fsx.write(rel, text(p.from, p.to)), true);
      if (wrote || !rev) rev++;
      entries.push({ n: p.n, rev, lens: lines.slice(p.from, p.to).map((l) => l.length), rows: msgs.slice(p.from, p.to).map(chatRowOf), use: chatUseOf(msgs.slice(p.from, p.to)) });
    }
    listed.push({
      n: p.n,
      count: p.to - p.from,
      first: msgs[p.from].id,
      last: msgs[p.to - 1].id,
      user: msgs.slice(p.from, p.to).some((m) => chatIsObj(m) && m.role === "user"),
      rev,
    });
  });
  if (listed.length && (indexOld || !(same.every(Boolean) && listed.length === prev.length && listed.every((p, i) => p.n === prev[i].n)))) {
    chatWriteIfChanged(fsx, chatIndexPath(id), JSON.stringify({ v: 1, parts: entries }), raw);
  }
  const tailFirst = tailFrom < msgs.length && chatIsObj(msgs[tailFrom]) ? msgs[tailFrom].id : undefined;
  const writeMeta = (tailSize) => {
    meta.transcript = { v: 1, ...chatSummaryOf(msgs, msgs.length), tailSize, ...(tailFirst !== undefined ? { tailFirst } : {}), parts: listed };
    fsx.write(chatMetaPath(id), JSON.stringify(meta, null, 2) + "\n");
  };
  const was = new Set(onDisk);
  const keep = new Set(listed.map((p) => p.n));
  // a new part is on record before the tail gives up the messages it holds
  if (listed.some((p) => !was.has(p.n))) writeMeta(null);
  chatWriteIfChanged(fsx, chatTailPath(id), text(tailFrom, msgs.length), raw);
  let tailSize = null;
  try {
    const st = typeof fsx.stat === "function" ? fsx.stat(chatTailPath(id)) : null;
    if (st && Number.isInteger(st.size)) tailSize = st.size;
  } catch {}
  writeMeta(tailSize);
  // a part no longer listed goes last, once nothing points at it
  if (!keep.size) {
    if (onDisk.length) {
      try {
        fsx.remove(chatPartsDir(id));
      } catch {}
    }
  } else {
    for (const n of onDisk) {
      if (keep.has(n)) continue;
      try {
        fsx.remove(chatPartPath(id, n));
      } catch {}
    }
  }
}

/** Remove a chat's transcript: the tail and every part (the meta and other files are the caller's). */
function chatRemove(fsx, id) {
  try {
    fsx.remove(chatTailPath(id));
  } catch {}
  try {
    fsx.remove(chatPartsDir(id));
  } catch {}
}
// ==== END GENERATED: chat-store ====
// ==== Cases ====

const ID = /^[A-Za-z0-9_-]{1,120}$/;
const FILE_ID = /^cf-[a-z0-9]{4,40}$/;
const WORLD_ID = /^w-[a-z0-9]{4,40}$/;
const RECORD_ID = /^[a-z]\d{1,6}$/;
const MODEL_REF = /^\S{1,200}$/;
const OPS = ["send", "next", "swipe"];
const CONFIG_FILE = "cases/config.json";
const FILES_DIR = "cases/files/";
const STATE_DIR = "cases/state/";
const WORLD_LIBRARY = "world/library/";
const WORLD_STATE = "world/state/";

export const DIFFICULTIES = ["low", "medium", "high", "extreme"];
export const CLUE_TYPES = ["object", "trace", "document", "overheard"];
export const TRUTHS = ["random", "true", "false", "twisted"];
export const STATUSES = ["unknown", "suspect", "ruled-out"];
export const ACTIONS = ["search", "question", "press", "read", "leave"];
/** Mystery mode: the chat's prompt switches Cases turns off (the engine's PROMPT_BOARD_OFF_KEYS): the Dashboard's
 *  numbers, statements and journal, every kind of memory, World's events. The World book and the chat history stay. */
export const MYSTERY_KEYS = ["plugin:relations", "plugin:said", "plugin:journal", "plugin:litopys", "plugin:cardmemory", "plugin:cardhabits", "plugin:cardgrowth", "plugin:personamemory", "plugin:worldmemory", "plugin:recollections", "plugin:verbatim", "plugin:world"];

/** What each difficulty changes (the spec's table; generated NPCs are not built yet). */
export const LEVELS = {
  low: { suspects: 3, extraClues: 0, herrings: 1, placeHerrings: 2, accusations: 1, stuck: 6, hint: "place", tells: "obvious", nudge: "spot", flagContradictions: true, lean: true, fate: false },
  medium: { suspects: 4, extraClues: 2, herrings: 2, placeHerrings: 4, accusations: 2, stuck: 10, hint: "person", tells: "clear", nudge: "area", flagContradictions: false, lean: false, fate: true },
  high: { suspects: 5, extraClues: 4, herrings: 3, placeHerrings: 99, accusations: 2, stuck: 15, hint: "direction", tells: "subtle", nudge: "faint", flagContradictions: false, lean: false, fate: true },
  extreme: { suspects: 6, extraClues: 6, herrings: 99, placeHerrings: 99, accusations: 2, stuck: 20, hint: "rare", tells: "very subtle", nudge: "none", flagContradictions: false, lean: false, fate: true },
};

const NAME_MAX = 80;
const TEXT_MAX = 600;
const LIST_MAX = 40;
const CLUES_MAX = 80;
/** A clue's "when": what the evidence itself tells about time ("made after the snow stopped, so after about 01:00"). */
const WHEN_MAX = 200;
const GOSSIP_MAX = 60;
const LOG_KEEP = 60;
const NOTE_MAX = 400;
const MIN_SUSPECTS = 3;
const MIN_CLUES = 8;
const MIN_WEAPONS = 5;
const MIN_REAL = 2;
const DEFENSIVE_REPLIES = 3;
const WRITER_TOKENS = 6000;

const isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const arr = (v) => (Array.isArray(v) ? v : []);
const str = (v) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "");
const text = (v) => (typeof v === "string" ? v.replace(/\r\n/g, "\n").trim() : "");
const cut = (s, n) => (s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s);
const num = (v, d = 0) => (Number.isFinite(v) ? v : d);
const uniq = (list) => [...new Set(list)];
export const keyOf = (m) => m.id + "#" + (Number.isFinite(m.swipe) ? m.swipe : 0);
const isReply = (m) => isObj(m) && m.role === "char" && !m.greeting && !m.picture;
const ok = (json, status) => ({ status: status || 200, json });
const readJson = (fsx, path, dflt) => {
  try {
    return JSON.parse(fsx.read(path));
  } catch {
    return dflt;
  }
};
const writeJson = (fsx, path, value) => fsx.write(path, JSON.stringify(value, null, 2));
const newId = (prefix) => prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

/** Names compared without case, accents' case or punctuation ("Dr. Bly" = "dr bly"). */
export const norm = (s) => str(s).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
/** A mark compared loosely: "smokes a pipe" = "Smokes a pipe." */
export const markKey = (s) => norm(s);

const STOP = new Set(["the", "a", "an", "of", "in", "on", "at", "by", "to", "behind", "under", "inside", "near", "his", "her", "their", "its", "and"]);
/** The player's words name this spot: every content word of it is there ("the snow behind the hall" needs snow and hall). */
export function spotNamed(userText, spot) {
  const words = norm(spot).split(" ").filter((w) => w && !STOP.has(w));
  return words.length > 0 && words.every((w) => hasWords(userText, w));
}

/** Does `hay` contain `needle` as whole words (both normalized)? */
export function hasWords(hay, needle) {
  const h = " " + norm(hay) + " ";
  const n = norm(needle);
  return !!n && h.includes(" " + n + " ");
}

// ---------- seeded random (the same seed builds the same case) ----------
export function seededRandom(seed) {
  let s = (Math.abs(Math.floor(seed)) % 2147483646) + 1;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}
const pick = (rnd, list) => list[Math.floor(rnd() * list.length)];
function shuffle(rnd, list) {
  const a = list.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// ---------- config ----------
/** Reply settings for chats with a running case: a cooler temperature and shorter replies leave the model less room
 *  to make things up. They only ever lower what the preset sets, never raise it. */
export const REPLY_DEFAULTS = { temperature: 0.65, maxTokens: 900, words: 250 };
export function cleanConfig(raw) {
  const c = isObj(raw) ? raw : {};
  const inRange = (v, lo, hi, d) => (typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi ? v : d);
  return {
    v: 1,
    model: MODEL_REF.test(str(c.model)) ? str(c.model) : "",
    temperature: inRange(c.temperature, 0, 2, REPLY_DEFAULTS.temperature),
    maxTokens: Math.round(inRange(c.maxTokens, 200, 8000, REPLY_DEFAULTS.maxTokens)),
    words: Math.round(inRange(c.words, 0, 2000, REPLY_DEFAULTS.words)),
  };
}
const readConfig = (fsx) => cleanConfig(readJson(fsx, CONFIG_FILE, {}));

// ---------- the case file (the authored mystery layer) ----------
const strList = (v, max = LIST_MAX, len = NAME_MAX) => uniq(arr(v).map((x) => cut(str(x), len)).filter(Boolean)).slice(0, max);
const idList = (v) => uniq(arr(v).map(str).filter((x) => RECORD_ID.test(x))).slice(0, LIST_MAX);

export function cleanFile(raw) {
  const f = isObj(raw) ? raw : {};
  const people = {};
  for (const [id, p] of Object.entries(isObj(f.people) ? f.people : {})) {
    if (!RECORD_ID.test(id) || !isObj(p)) continue;
    const sees = isObj(p.sees) && str(p.sees.from) && str(p.sees.to) ? { text: cut(str(p.sees.text), 300), places: idList(p.sees.places), from: clockOf(p.sees.from), to: clockOf(p.sees.to) } : null;
    people[id] = {
      marks: strList(p.marks, 12), weak: cut(str(p.weak), TEXT_MAX), tells: cut(str(p.tells), 300),
      // the day of the murder, as everyone saw it; where they sleep and with whom (who can vouch); what they can watch at night
      ...(str(p.schedule) ? { schedule: cut(str(p.schedule), 600) } : {}),
      ...(str(p.sleeps) ? { sleeps: cut(str(p.sleeps), 200) } : {}),
      ...(sees && sees.places.length && sees.from && sees.to ? { sees } : {}),
    };
  }
  const places = {};
  for (const [id, p] of Object.entries(isObj(f.places) ? f.places : {})) {
    if (!RECORD_ID.test(id) || !isObj(p)) continue;
    places[id] = { spots: strList(p.spots, 12) };
  }
  const clues = [];
  for (const c of arr(f.clues)) {
    if (!isObj(c)) continue;
    const name = cut(str(c.name), NAME_MAX);
    if (!name) continue;
    const id = /^k\d{1,4}$/.test(str(c.id)) && !clues.some((x) => x.id === c.id) ? str(c.id) : "k" + (clues.reduce((m, x) => Math.max(m, Number(x.id.slice(1))), 0) + 1);
    clues.push({ id, name, type: CLUE_TYPES.includes(c.type) ? c.type : "object", foundAt: idList(c.foundAt), text: cut(str(c.text), TEXT_MAX), points: strList(c.points, 6), when: cut(str(c.when), WHEN_MAX), ...(str(c.picture).trim() ? { picture: cut(str(c.picture), TEXT_MAX) } : {}) });
    if (clues.length >= CLUES_MAX) break;
  }
  const gossip = [];
  for (const g of arr(f.gossip)) {
    if (!isObj(g)) continue;
    const says = cut(str(g.says), TEXT_MAX);
    if (!says) continue;
    const id = /^g\d{1,4}$/.test(str(g.id)) && !gossip.some((x) => x.id === g.id) ? str(g.id) : "g" + (gossip.reduce((m, x) => Math.max(m, Number(x.id.slice(1))), 0) + 1);
    gossip.push({ id, name: cut(str(g.name), NAME_MAX) || cut(says, 40), about: cut(str(g.about), NAME_MAX), says, from: idList(g.from), truth: TRUTHS.includes(g.truth) ? g.truth : "random", ...(g.start === true ? { start: true } : {}), ...(strList(g.points, 6).length ? { points: strList(g.points, 6) } : {}) });
    if (gossip.length >= GOSSIP_MAX) break;
  }
  // the case's weapons: where each is kept, who can get at it, the sign it is gone, where it ends up after the murder
  const weapons = [];
  const at = (v) => (isObj(v) && RECORD_ID.test(str(v.place)) ? { place: str(v.place), spot: cut(str(v.spot), NAME_MAX) } : null);
  for (const x of arr(f.weapons)) {
    if (!isObj(x)) continue;
    const name = cut(str(x.name), NAME_MAX);
    const method = cut(str(x.method), 200);
    if (!name || !method) continue;
    const id = /^w\d{1,3}$/.test(str(x.id)) && !weapons.some((y) => y.id === x.id) ? str(x.id) : "w" + (weapons.length + 1);
    weapons.push({
      id, name, method, kept: at(x.kept), access: cut(str(x.access), 300), missing: cut(str(x.missing), TEXT_MAX),
      ends: at(x.ends), text: cut(str(x.text), TEXT_MAX), ...(str(x.picture).trim() ? { picture: cut(str(x.picture), TEXT_MAX) } : {}),
    });
    if (weapons.length >= 10) break;
  }
  const r = isObj(f.rules) ? f.rules : {};
  const w = isObj(f.world) ? f.world : {};
  return {
    v: 1,
    id: FILE_ID.test(str(f.id)) ? str(f.id) : "",
    name: cut(str(f.name), NAME_MAX) || "Case",
    worldId: WORLD_ID.test(str(f.worldId)) ? str(f.worldId) : "",
    world: { setting: cut(str(w.setting), TEXT_MAX), tone: cut(str(w.tone), 200), why: cut(str(w.why), 300), common: cut(str(w.common), TEXT_MAX), day: cut(str(w.day), 1200), weather: cut(str(w.weather), 400) },
    people,
    places,
    clues,
    gossip,
    weapons,
    rules: {
      victim: RECORD_ID.test(str(r.victim)) ? str(r.victim) : "random",
      neverKiller: idList(r.neverKiller),
      alwaysSuspect: idList(r.alwaysSuspect),
      weapons: strList(r.weapons, 10, 200),
      difficulty: DIFFICULTIES.includes(r.difficulty) ? r.difficulty : "medium",
      accusations: Number.isInteger(r.accusations) && r.accusations >= 1 && r.accusations <= 9 ? r.accusations : null,
      // the detective card this case is written for (its name); Start picks that card, the player may pick another
      detective: cut(str(r.detective).trim(), NAME_MAX),
      // the doctor who examines the body and gives the time of death: never the victim, a suspect or the killer
      doctor: RECORD_ID.test(str(r.doctor)) ? str(r.doctor) : "",
    },
    at: num(f.at, Date.now()),
  };
}

const fileRow = (f) => ({ id: f.id, name: f.name, worldId: f.worldId, people: Object.keys(f.people).length, clues: f.clues.length, gossip: f.gossip.length, weapons: f.weapons.length, difficulty: f.rules.difficulty, ...(f.rules.detective ? { detective: f.rules.detective } : {}), at: f.at });

export function listFiles(fsx) {
  let names = [];
  try {
    names = fsx.list(FILES_DIR.slice(0, -1)).filter((n) => n.endsWith(".json"));
  } catch {}
  const out = [];
  for (const n of names) {
    const id = n.slice(0, -5);
    if (!FILE_ID.test(id)) continue;
    const f = cleanFile({ ...readJson(fsx, FILES_DIR + n, {}), id });
    out.push(f);
  }
  return out.sort((a, b) => b.at - a.at);
}
const loadFile = (fsx, id) => (FILE_ID.test(id) ? (() => {
  const raw = readJson(fsx, FILES_DIR + id + ".json", null);
  return isObj(raw) ? cleanFile({ ...raw, id }) : null;
})() : null);

// ---------- World: the saved world and the chat's world ----------
/** The records of a saved world, [] without one. */
export function libraryRecords(fsx, worldId) {
  if (!WORLD_ID.test(worldId)) return null;
  const w = readJson(fsx, WORLD_LIBRARY + worldId + ".json", null);
  if (!isObj(w)) return null;
  return { id: worldId, name: str(w.name) || "World", records: arr(w.entities).filter((e) => isObj(e) && RECORD_ID.test(str(e.id))) };
}
/** The records of a chat's own world (World's state file), [] without one. */
export function chatRecords(fsx, chatId) {
  const s = readJson(fsx, WORLD_STATE + chatId + ".json", null);
  return isObj(s) ? arr(s.entities).filter((e) => isObj(e) && RECORD_ID.test(str(e.id))) : [];
}
const namesOf = (rec) => [str(rec.name), ...arr(rec.aliases).map(str)].filter(Boolean);
/** The record a name stands for: whole name or alias first, then a single word that is the first or last word of exactly one name. */
export function recordByName(records, name) {
  const n = norm(name);
  if (!n) return null;
  const exact = records.filter((r) => namesOf(r).some((x) => norm(x) === n));
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) return null;
  if (n.includes(" ")) {
    // "Dr. Bly" against "Dr. Lennart Bly": every word of the name in one record's name
    const words = n.split(" ");
    const hit = records.filter((r) => namesOf(r).some((x) => words.every((w) => (" " + norm(x) + " ").includes(" " + w + " "))));
    return hit.length === 1 ? hit[0] : null;
  }
  const hit = records.filter((r) => namesOf(r).some((x) => { const ws = norm(x).split(" "); return ws[0] === n || ws[ws.length - 1] === n; }));
  return hit.length === 1 ? hit[0] : null;
}

// ---------- the Dashboard's scene (read only) ----------
/** The place and the people of the Dashboard's newest snapshot on the chat's line. */
export function sceneOf(fsx, chatId, msgs) {
  const none = { place: "", present: [] };
  const dash = readJson(fsx, "dashboard/state/" + chatId + ".json", null);
  const snaps = isObj(dash) && isObj(dash.snapshots) ? dash.snapshots : null;
  if (!snaps) return none;
  const line = arr(msgs).filter(isObj).map(keyOf).filter((k) => isObj(snaps[k]));
  const last = line.length ? snaps[line[line.length - 1]] : null;
  if (!last) return none;
  const c = isObj(last.clock) ? last.clock : {};
  return {
    place: str(c.place), present: arr(last.present).map(str).filter(Boolean),
    clock: { day: Number.isFinite(c.day) ? c.day : 0, time: str(c.time), approx: c.approx === true },
  };
}

/** The case's place record for the Dashboard's place: a record named in it, the longest name winning. */
export function placeOfScene(records, place) {
  if (!place) return null;
  const places = records.filter((r) => r.kind === "place");
  let best = null;
  let bestLen = 0;
  for (const r of places) {
    for (const n of namesOf(r)) {
      if ((hasWords(place, n) || hasWords(n, place)) && norm(n).length > bestLen) {
        best = r;
        bestLen = norm(n).length;
      }
    }
  }
  return best;
}

// ---------- the case text (the authoring format) ----------
const TAG = /^\[(WORLD|NPC|LOCATION|CLUE|GOSSIP|RULES|WEAPON)(?::\s*([^\]]*))?\]\s*$/i;

/** Splits a case text into tagged blocks: [{ tag, name, fields, half }]. A `--- private ---` line starts the private half. */
export function parseCaseText(src) {
  const blocks = [];
  let cur = null;
  let half = "public";
  for (const raw of String(src || "").replace(/\r\n/g, "\n").split("\n")) {
    const line = raw.replace(/^```\w*$/, "").trim();
    if (!line) continue;
    const t = TAG.exec(line);
    if (t) {
      cur = { tag: t[1].toUpperCase(), name: str(t[2] || ""), fields: {}, priv: {} };
      half = "public";
      blocks.push(cur);
      continue;
    }
    if (!cur) continue;
    if (/^-{2,}\s*private\s*-{2,}$/i.test(line)) { half = "private"; continue; }
    if (/^-{2,}\s*public\s*-{2,}$/i.test(line)) { half = "public"; continue; }
    const m = /^([A-Za-z][A-Za-z ]{1,40}):\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = m[1].trim().toLowerCase();
    (half === "private" ? cur.priv : cur.fields)[key] = str(m[2]);
  }
  return blocks;
}
const splitList = (s) => str(s).split(/\s*[,;]\s*/).map(str).filter(Boolean);

/**
 * A case text into a saved world (records for the people and places, the town as a pinned place) and a case file that
 * points at those records. Pure: returns { world, file, warnings }; the route writes them.
 */
export function importCase(src, { now = Date.now(), worldId, fileId, name } = {}) {
  const blocks = parseCaseText(src);
  const warnings = [];
  const wb = blocks.find((b) => b.tag === "WORLD");
  const townName = cut(str(name) || (wb && wb.name) || "Town", NAME_MAX);
  const entities = [];
  let next = 1;
  const add = (rec) => {
    const e = { id: "n" + next++, aliases: [], status: "active", uid: 0, at: now, by: "player", ...rec };
    entities.push(e);
    return e;
  };
  const town = add({
    kind: "place",
    name: townName,
    text: cut([wb && wb.fields.setting, wb && wb.fields["why nobody leaves"] ? "Nobody can leave: " + wb.fields["why nobody leaves"] + "." : "", wb && wb.fields["common knowledge"] ? "Everyone knows: " + wb.fields["common knowledge"] + "." : "", wb && wb.fields["the day"] ? "The day, as everyone saw it: " + wb.fields["the day"] + "." : "", wb && wb.fields["weather and light"] ? "Weather and light: " + wb.fields["weather and light"] + "." : ""].filter(Boolean).join(" ") || townName, 2500),
    pinned: true,
  });
  const people = {};
  const places = {};
  const byName = {};
  for (const b of blocks.filter((x) => x.tag === "NPC")) {
    if (!b.name) { warnings.push("An NPC entry has no name; skipped."); continue; }
    const f = b.fields;
    const parts = [f.role, f.look ? "Looks: " + f.look : "", f.personality ? "Manner: " + f.personality : "", f.relationships ? "Relationships: " + f.relationships : "", f.routine ? "Routine: " + f.routine : "", f.schedule ? "Today: " + f.schedule : "", f.sleeps ? "Sleeps: " + f.sleeps : "", f.belongings ? "Belongings: " + f.belongings : ""].filter(Boolean);
    const e = add({ kind: "person", name: cut(b.name, NAME_MAX), text: cut(parts.join(". ").replace(/\.\./g, "."), 2500) || b.name });
    byName[norm(b.name)] = e;
    const marks = /^none\b/i.test(str(b.priv.marks)) ? [] : splitList(b.priv.marks);
    people[e.id] = { marks, weak: str(b.priv["weak point"]), tells: str(b.priv.tells), schedule: str(f.schedule), sleeps: str(f.sleeps), seesText: str(f.sees || b.priv.sees) };
  }
  for (const b of blocks.filter((x) => x.tag === "LOCATION")) {
    if (!b.name) { warnings.push("A LOCATION entry has no name; skipped."); continue; }
    const f = b.fields;
    const parts = [f.description, f["who goes there"] ? "Who goes there: " + f["who goes there"] : "", f["connected to"] ? "Next to: " + f["connected to"] : "", f["things here"] ? "Things here: " + f["things here"] : ""].filter(Boolean);
    const e = add({ kind: "place", name: cut(b.name, NAME_MAX), text: cut(parts.join(". ").replace(/\.\./g, "."), 2500) || b.name, inside: townName });
    byName[norm(b.name)] = e;
    places[e.id] = { spots: splitList(f.searchable || b.priv.searchable) };
  }
  // Sees: what a person can watch at night, "from her window, the lake path and the jetty, 23:00-02:00": the places it
  // names and the clock window
  for (const [id, p] of Object.entries(people)) {
    const t = str(p.seesText);
    delete p.seesText;
    if (!t) continue;
    const who = (entities.find((e) => e.id === id) || {}).name;
    const m = /([01]?\d|2[0-3])[:.]([0-5]\d)\s*(?:-|–|to)\s*([01]?\d|2[0-3])[:.]([0-5]\d)/.exec(t);
    const seen = entities.filter((e) => e.kind === "place" && e !== town && [e.name, e.name.replace(/^the\s+/i, "")].some((n) => hasWords(t, n))).map((e) => e.id);
    if (!m) { warnings.push('Sees of "' + who + '": give a clock window, like 23:00-02:00.'); continue; }
    if (!seen.length) { warnings.push('Sees of "' + who + '": name the locations they can see, as written in [LOCATION].'); continue; }
    p.sees = { text: t, places: seen, from: m[1] + ":" + m[2], to: m[3] + ":" + m[4] };
  }
  const placeFor = (n) => {
    const hit = byName[norm(n)] || recordByName(entities.filter((e) => e.kind === "place" && e !== town), n.replace(/^the\s+/i, ""));
    return hit && hit.kind === "place" ? hit : null;
  };
  const clues = [];
  for (const b of blocks.filter((x) => x.tag === "CLUE")) {
    const f = { ...b.fields, ...b.priv };
    const foundAt = [];
    for (const n of splitList(f["found at"])) {
      const p = placeFor(n);
      if (p) foundAt.push(p.id);
      else warnings.push('Clue "' + b.name + '": no location called "' + n + '".');
    }
    clues.push({ id: "k" + (clues.length + 1), name: b.name || "Clue " + (clues.length + 1), type: CLUE_TYPES.includes(str(f.type).toLowerCase()) ? str(f.type).toLowerCase() : "object", foundAt: uniq(foundAt), text: str(f.description), points: splitList(f["can point to"]), when: cut(str(f.when), WHEN_MAX), ...(str(f.picture).trim() ? { picture: cut(str(f.picture), TEXT_MAX) } : {}) });
  }
  const gossip = [];
  for (const b of blocks.filter((x) => x.tag === "GOSSIP")) {
    const f = { ...b.fields, ...b.priv };
    const from = [];
    for (const n of splitList(f["heard from"])) {
      const words = n.split(/\s+at\s+/i);
      for (const w of words) {
        const hit = byName[norm(w)] || recordByName(entities.filter((e) => e !== town), w.replace(/^the\s+/i, ""));
        if (hit) from.push(hit.id);
      }
    }
    const truth = str(f.truth).toLowerCase();
    const start = /^(yes|true|start|known|1)\b/i.test(str(f.start).trim());
    gossip.push({ id: "g" + (gossip.length + 1), name: b.name, about: str(f.about), says: str(f.says), from: uniq(from), truth: TRUTHS.includes(truth) ? truth : "random", ...(start ? { start: true } : {}), ...(splitList(f["can point to"]).length ? { points: splitList(f["can point to"]) } : {}) });
  }
  // [WEAPON: name] Method, Kept at, Who can get it, Missing sign, Ends up, Description, Picture
  const placeSpot = (v, what, wname) => {
    const parts = splitList(v);
    if (!parts.length) return null;
    const p = placeFor(parts[0]);
    if (!p) { warnings.push('Weapon "' + wname + '": no location called "' + parts[0] + '" (' + what + ").");  return null; }
    return { place: p.id, spot: parts.slice(1).join(", ") };
  };
  const weapons = [];
  for (const b of blocks.filter((x) => x.tag === "WEAPON")) {
    const f = { ...b.fields, ...b.priv };
    if (!b.name) { warnings.push("A WEAPON entry has no name; skipped."); continue; }
    if (!str(f.method)) { warnings.push('Weapon "' + b.name + '" has no Method line; skipped.'); continue; }
    const kept = placeSpot(f["kept at"], "Kept at", b.name);
    const ends = placeSpot(f["ends up"], "Ends up", b.name);
    if (!kept) warnings.push('Weapon "' + b.name + '" has no Kept at place, so nothing can be found missing.');
    if (!ends) warnings.push('Weapon "' + b.name + '" has no Ends up place, so it can never be found.');
    weapons.push({ id: "w" + (weapons.length + 1), name: b.name, method: str(f.method), kept, access: str(f["who can get it"]), missing: str(f["missing sign"]), ends, text: str(f.description), ...(str(f.picture).trim() ? { picture: str(f.picture) } : {}) });
  }
  const rb = blocks.find((b) => b.tag === "RULES");
  const rules = {};
  if (rb) {
    const f = rb.fields;
    if (f.victim && !/^random$/i.test(f.victim)) {
      const v = byName[norm(f.victim)] || recordByName(entities.filter((e) => e.kind === "person"), f.victim);
      if (v) rules.victim = v.id;
      else warnings.push('Rules: no NPC called "' + f.victim + '" for the victim.');
    }
    const ids = (s) => splitList(s).map((n) => byName[norm(n)] || recordByName(entities.filter((e) => e.kind === "person"), n)).filter(Boolean).map((e) => e.id);
    if (f["never killer"]) rules.neverKiller = ids(f["never killer"]);
    if (f["always suspect"]) rules.alwaysSuspect = ids(f["always suspect"]);
    if (f.weapon) rules.weapons = str(f.weapon).split(/\s*;\s*/).filter(Boolean);
    if (f.difficulty) rules.difficulty = ({ normal: "medium", easy: "low", hard: "high" })[f.difficulty.toLowerCase()] || f.difficulty.toLowerCase();
    if (/^\d+$/.test(str(f.accusations))) rules.accusations = Number(f.accusations);
    if (str(f.detective).trim()) rules.detective = str(f.detective).trim();
    if (str(f.doctor).trim()) {
      const d = byName[norm(f.doctor)] || recordByName(entities.filter((e) => e.kind === "person"), f.doctor);
      if (d) rules.doctor = d.id;
      else warnings.push('Rules: no NPC called "' + f.doctor + '" for the doctor.');
    }
  }
  const world = {
    v: 1, id: worldId, name: townName, description: cut(str(wb && wb.fields.setting) || "A murder-mystery world", 300), at: now, from: null,
    settings: { level: "chronicler" }, entities, fronts: [], deck: [], cast: [],
  };
  const file = cleanFile({
    id: fileId, name: townName, worldId, at: now,
    world: wb ? { setting: wb.fields.setting, tone: wb.fields.tone, why: wb.fields["why nobody leaves"], common: wb.fields["common knowledge"], day: wb.fields["the day"], weather: wb.fields["weather and light"] } : {},
    people, places, clues, gossip, weapons, rules,
  });
  return { world, file, warnings };
}

// ---------- building a case ----------
/** The marks of a person, normalized. */
const marksOf = (file, id) => new Set(arr(file.people[id] && file.people[id].marks).map(markKey));
const cluePoints = (c) => c.points.map(markKey);
const clueFits = (c, marks) => cluePoints(c).some((m) => marks.has(m));

/**
 * Fair play: with these real clues, is the killer the only suspect who fits every one of them? Returns the suspects that
 * fit all real clues (should be [killer]).
 */
/**
 * The suspects of one case: the killer and `n - 1` others from the main cast (the people with marks), each of whom
 * fails at least one real clue, so the killer stays the only one who fits them all. Harder levels take the innocents
 * the clues point at most (hard to rule out); Low takes the clearest ones. The case's "always suspect" come first.
 * Null when fewer than MIN_SUSPECTS fit; fewer than `n` is allowed (the check says how many a file can give).
 */
export function pickSuspects(file, pool, killer, real, placed, level, rnd, always = []) {
  const others = pool.filter((id) => id !== killer && !real.every((c) => clueFits(c, marksOf(file, id))));
  const n = Math.max(MIN_SUSPECTS, level.suspects || 4);
  if (others.length + 1 < MIN_SUSPECTS) return null;
  const score = (id) => placed.filter((c) => clueFits(c, marksOf(file, id))).length + real.filter((c) => clueFits(c, marksOf(file, id))).length;
  const hard = (level.suspects || 4) >= 5;
  const order = shuffle(rnd, others).sort((a, b) => (hard ? score(b) - score(a) : score(a) - score(b)));
  const picked = uniq([...always.filter((id) => others.includes(id)), ...order]).slice(0, n - 1);
  return [killer, ...picked];
}

export function fitting(file, suspects, real) {
  return suspects.filter((s) => real.every((c) => clueFits(c, marksOf(file, s))));
}

/** What a case built from this file would look like: who could be the killer, and what stops a fair case. */
export function checkFile(file, records) {
  const problems = [];
  const recs = Array.isArray(records) ? records : [];
  const known = (id) => !recs.length || recs.some((r) => r.id === id);
  const people = Object.keys(file.people).filter(known);
  const withMarks = people.filter((id) => file.people[id].marks.length);
  const placed = file.clues.filter((c) => c.foundAt.length && c.text);
  if (placed.length < MIN_CLUES) problems.push("At least " + MIN_CLUES + " clues with a location and a description are needed (" + placed.length + " now).");
  const doc = file.rules.doctor;
  const victims = file.rules.victim !== "random" ? [file.rules.victim] : people.filter((id) => id !== doc);
  const killers = new Set();
  let most = 0;
  for (const v of victims) {
    const pool = withMarks.filter((id) => id !== v && id !== doc);
    if (pool.length < MIN_SUSPECTS) continue;
    for (const k of pool.filter((id) => !file.rules.neverKiller.includes(id))) {
      const real = placed.filter((c) => clueFits(c, marksOf(file, k)));
      if (real.length < MIN_REAL) continue;
      const others = pool.filter((id) => id !== k && !real.every((c) => clueFits(c, marksOf(file, id))));
      if (others.length + 1 < MIN_SUSPECTS) continue;
      killers.add(k);
      most = Math.max(most, others.length + 1);
    }
  }
  for (const [lv, L] of Object.entries(LEVELS)) {
    if (killers.size && most < L.suspects) problems.push(lv.charAt(0).toUpperCase() + lv.slice(1) + " wants " + L.suspects + " suspects, but this file can give at most " + most + ": add more main-cast people (people with marks). A case on " + lv + " runs with " + most + ".");
  }
  if (withMarks.length < MIN_SUSPECTS + (file.rules.victim === "random" ? 1 : 0)) problems.push("At least " + MIN_SUSPECTS + " possible suspects with marks are needed.");
  // a mark only one person has gives the answer away
  const counts = {};
  for (const id of withMarks) for (const m of marksOf(file, id)) counts[m] = (counts[m] || 0) + 1;
  for (const [m, n] of Object.entries(counts)) if (n === 1) problems.push('Only one person has the mark "' + m + '"; a clue with it names them outright.');
  for (const g of arr(file.gossip)) for (const p of arr(g.points).map(markKey)) if (!counts[p]) problems.push('Rumour "' + g.name + '" points to "' + p + '", which no person has.');
  for (const c of placed) for (const p of cluePoints(c)) if (!counts[p]) problems.push('Clue "' + c.name + '" points to "' + p + '", which no person has.');
  for (const x of arr(file.weapons)) {
    if (!x.kept || !x.missing) problems.push('Weapon "' + x.name + '" needs Kept at and Missing sign, so it can be found missing.');
    if (!x.ends || !x.text) problems.push('Weapon "' + x.name + '" needs Ends up and Description, so it can be found.');
  }
  if (arr(file.weapons).length && arr(file.weapons).length < MIN_WEAPONS) problems.push("Only " + arr(file.weapons).length + " weapons: write at least " + MIN_WEAPONS + ", kept in different places, so the weapon alone never points at one house.");
  if (!arr(file.weapons).length) problems.push("No [WEAPON] entries: the story will have to make the weapon up. Give each method a weapon with where it is kept and where it ends up.");
  const main = withMarks.filter((id) => id !== file.rules.victim);
  const noSchedule = main.filter((id) => !str(file.people[id].schedule));
  if (noSchedule.length) problems.push("Main cast without a Schedule line (where they were on the day, hour by hour): " + noSchedule.length + ".");
  const noSleeps = main.filter((id) => !str(file.people[id].sleeps));
  if (noSleeps.length) problems.push("Main cast without a Sleeps line (where they sleep, and with whom): " + noSleeps.length + ".");
  if (!Object.values(file.people).some((p) => isObj(p.sees))) problems.push("No one has a Sees line: give two or three townsfolk a view of places at night (\"from her window, the jetty, 23:00-02:00\"), so sightings can place people.");
  if (!doc) problems.push("No Doctor in [RULES]: name a doctor (an NPC who is never the victim, a suspect or the killer) to examine the body, or a suspect will judge the time of death.");
  else if (doc === file.rules.victim) problems.push("The doctor can't be the victim.");
  if (!killers.size) problems.push("No suspect can be singled out by their clues: give the suspects more distinct combinations of marks.");
  return { ok: !problems.length || (killers.size > 0 && placed.length >= MIN_CLUES), problems: uniq(problems), killers: [...killers], maxSuspects: most };
}

/**
 * The hidden skeleton of a case, all in code: victim, killer, what every clue means, where it lies, who is a red
 * herring, the detective's first clues. Seeded, so a rerun builds the same case. Null when no fair case fits.
 */
export function buildSkeleton(file, records, { seed, difficulty }) {
  const rnd = seededRandom(seed);
  const level = LEVELS[difficulty] || LEVELS.medium;
  const recIds = new Set(records.map((r) => r.id));
  const people = Object.keys(file.people).filter((id) => recIds.has(id));
  const placed = file.clues.filter((c) => c.text && c.foundAt.some((p) => recIds.has(p)));
  const doc = file.rules.doctor;
  const victims = file.rules.victim !== "random" ? [file.rules.victim].filter((id) => recIds.has(id)) : shuffle(rnd, people.filter((id) => id !== doc));
  for (const victim of victims) {
    const pool = people.filter((id) => id !== victim && id !== doc && file.people[id].marks.length);
    if (pool.length < MIN_SUSPECTS) continue;
    for (const killer of shuffle(rnd, pool.filter((id) => !file.rules.neverKiller.includes(id)))) {
      const km = marksOf(file, killer);
      const real = placed.filter((c) => clueFits(c, km));
      if (real.length < MIN_REAL) continue;
      const suspects = pickSuspects(file, pool, killer, real, placed, level, rnd, file.rules.alwaysSuspect);
      if (!suspects || fitting(file, suspects, real).length !== 1) continue;
      const innocents = suspects.filter((id) => id !== killer);
      // red herrings: the rules' "always suspect" first, then the innocents with the most clues pointing at them
      const score = (id) => placed.filter((c) => !real.includes(c) && clueFits(c, marksOf(file, id))).length;
      const order = uniq([...file.rules.alwaysSuspect.filter((id) => innocents.includes(id)), ...shuffle(rnd, innocents).sort((a, b) => score(b) - score(a))]);
      const herrings = order.slice(0, Math.min(level.herrings, innocents.length));
      // the other clues: those that point at a red herring are placed first, the rest by difficulty
      const others = placed.filter((c) => !real.includes(c));
      const towardHerring = others.filter((c) => herrings.some((h) => clueFits(c, marksOf(file, h))));
      const rest = shuffle(rnd, others.filter((c) => !towardHerring.includes(c)));
      const herringClues = [...towardHerring, ...rest].slice(0, Math.max(level.placeHerrings, towardHerring.length > level.placeHerrings ? level.placeHerrings : 0));
      const clues = {};
      // the weapon first, so its two spots are taken before the clues are hidden
      const wpn = arr(file.weapons).length ? pick(rnd, file.weapons) : null;
      // spots already holding something this game ("place|spot"): a clue goes to a free one where it can
      const used = new Set();
      if (wpn) for (const at of [wpn.kept, wpn.ends]) if (at && at.spot) used.add(at.place + "|" + norm(at.spot));
      const usedAt = (place) => new Set([...used].filter((k) => k.startsWith(place + "|")).map((k) => k.slice(place.length + 1)));
      const placeClue = (c, meaning) => {
        const where = shuffle(rnd, c.foundAt.filter((p) => recIds.has(p)));
        const spotsOf = (p) => arr(file.places[p] && file.places[p].spots);
        // of the clue's places, one with a free spot first
        const place = c.type === "overheard" ? where[0] : where.find((p) => spotsOf(p).some((sp) => !usedAt(p).has(norm(sp)))) || where[0];
        const spots = spotsOf(place);
        const spot = c.type === "overheard" ? "" : spots.length ? spotFor(c, spots, rnd, usedAt(place)) : "";
        if (spot) used.add(place + "|" + norm(spot));
        // who explains a red herring: the innocent it points at (a red herring first)
        const fits = innocents.filter((id) => clueFits(c, marksOf(file, id)));
        const owner = meaning === "real" ? killer : fits.find((id) => herrings.includes(id)) || (fits.length ? pick(rnd, fits) : "");
        clues[c.id] = { meaning, place, spot, owner, found: false, how: "", at: 0, generated: false };
      };
      for (const c of real) placeClue(c, "real");
      for (const c of herringClues) placeClue(c, clueFits(c, new Set(innocents.flatMap((id) => [...marksOf(file, id)]))) ? "herring" : "noise");
      // overheard clues need someone to tell them: a person who is not the killer or the victim
      for (const c of [...real, ...herringClues]) {
        if (c.type !== "overheard") continue;
        const tellers = shuffle(rnd, innocents.filter((id) => id !== clues[c.id].owner));
        clues[c.id].witness = tellers[0] || "";
      }
      // the detective's first clues: one real, one or two others
      const firstReal = shuffle(rnd, real.filter((c) => c.type !== "overheard"))[0] || real[0];
      const firstOther = shuffle(rnd, herringClues.filter((c) => c.type !== "overheard")).slice(0, difficulty === "low" ? 1 : 2);
      const starting = [firstReal, ...firstOther].filter(Boolean).map((c) => c.id);
      // gossip truth, decided now
      const gossip = {};
      // a rumour that points like a clue (Can point to) gets its truth from the crime: it fits the killer, true (a real
      // lead); it fits a red herring, twisted (sounds right, misleads); else false. Other rumours: as written, or random.
      const rumourTruth = (g) => {
        if (!arr(g.points).length) {
          if (g.truth !== "random") return g.truth;
          // a rumour about the killer is true: their secret is what the motive is built on, so it must not be denied
          const about = recordByName(records, g.about);
          return about && about.id === killer ? "true" : pick(rnd, ["true", "false", "twisted"]);
        }
        if (clueFits(g, km)) return "true";
        return herrings.some((h) => clueFits(g, marksOf(file, h))) ? "twisted" : "false";
      };
      for (const g of file.gossip) gossip[g.id] = { truth: rumourTruth(g), heard: false, at: 0, important: false, asClue: false };
      // the town's talk {{user}} already knows when the case opens: the rumours marked Start, else up to two picked now
      // (town talk heard at a place first)
      for (const id of startingRumours(file, rnd)) gossip[id] = { ...gossip[id], heard: true, at: Date.now(), how: "start" };
      // the weapon: one of the case's [WEAPON] entries (any killer may use any of them: they took it, found it, borrowed
      // it), else a plain method from the rules
      const weapon = wpn ? wpn.method : file.rules.weapons.length ? pick(rnd, file.rules.weapons) : "";
      return { victim, killer, suspects, innocents, herrings, clues, starting, gossip, weapon, ...(wpn ? { weaponId: wpn.id } : {}) };
    }
  }
  return null;
}

const recName = (records, id) => {
  const r = records.find((x) => x.id === id);
  return r ? str(r.name) : id;
};

export const WRITER_SYSTEM = [
  "You write the hidden solution of a murder mystery for a roleplay game. The player investigates; this text is never shown to them.",
  "Code has already decided who died, who killed them and which clues are real. Do not change any of it. Write only what fits it.",
  "Ground everything in the world and the people as given. Invent nothing that contradicts their records.",
  "Every innocent hides their own weak point and lies about it, so lying alone never proves murder.",
  "The real clues must fit the killer and the method; a red herring has an innocent explanation tied to the person it points at.",
  "Answer with one JSON object and nothing else:",
  '{ "motive": "1-2 sentences: why the killer did it, from their weak point and their tie to the victim",',
  '  "method": "1-2 sentences: how it was done",',
  '  "time": "the time window of the murder, e.g. between 23:00 and 00:30",',
  '  "found": "1-2 sentences: where the body was found, by whom and at what clock time, for the opening scene. Name only the body, the place, the time and who found it: no object, weapon, trace or mark (evidence is found by searching, never handed over here). Tell it plainly: no doubt or suspicion cast on anyone (not \"claiming he had gone to…\"), even when the finder is the killer",',
  '  "foundTime": "HH:MM, the clock time the body was found (the same time the found text states)",',
  '  "deathWindow": "what the doctor named in the input can tell from the body: a wide window that holds the real time, e.g. between 22:00 and 03:00",',
  '  "lastSeen": "when, where and by whom the victim was last seen alive in public, with the clock time (someone other than the killer)",',
  '  "timeline": [{ "time": "22:00", "who": "Name", "where": "place", "truth": "what they really did", "claim": "what they will say about that hour, with clock times" }],',
  '  "people": { "Name": { "claim": "where they say they were that evening and night, with clock times (left at 22:00, home by 22:30, asleep by midnight)", "truth": "where they really were", "hides": "what they hide (their weak point; for the killer the murder too)", "saw": ["one thing they really saw that night"], "motive": "a plausible motive to kill the victim (true for the killer, believable but false for the others)", "slips": ["for the killer only: 2-3 small truths that slip out when pressed, never a confession"], "route": [{ "time": "00:40", "place": "a place name from the list" }], "seenAs": "how they look from a distance at night, never their name (a tall man in shirtsleeves with a lantern)" } },',
  '  "when": { "<clue id>": "what this clue itself tells an investigator about time, as precise as the evidence allows and true to your timeline (e.g. made after the snow stopped, so after about 01:00); empty when it tells nothing about time" },',
  '  "weaponGot": "1 sentence: how the killer got hold of the weapon from where it is kept, and when (only when a weapon is given)",',
  '  "explain": { "<clue id>": "for a red herring: the innocent reason, as the person it points at would admit it; for a real clue: how it ties to the murder" },',
  '  "extra": [{ "name": "short name", "place": "place name", "spot": "where", "text": "a neutral detail that means nothing", "when": "what it tells about time, or empty" }] }',
  "Every person's Today line is fixed: their truth and their claim pick up where it ends. Sleeps says who could vouch for them: a roommate backs a true claim, and for a false one was asleep or is unsure (they lie for someone only if their own weak point gives them a reason). route: the places each person really passed through or stayed at after their Today line ends, with clock times, outdoors or anywhere they could be seen (empty for someone who really stayed in bed); the killer's route goes to the murder and back.",
  "Give every listed person an entry in people. 6-12 timeline rows around the murder window. Write in the language of the records.",
].join("\n");

export function writerInput({ file, records, sk, difficulty, lang }) {
  const rec = (id) => records.find((r) => r.id === id) || { name: id, text: "" };
  const lines = [];
  lines.push("World: " + (file.world.setting || file.name) + (file.world.tone ? " Tone: " + file.world.tone + "." : "") + (file.world.why ? " Nobody can leave: " + file.world.why + "." : ""));
  if (file.world.common) lines.push("Common knowledge: " + file.world.common);
  if (file.world.day) lines.push("The day, as everyone saw it (fixed; the timeline must fit it): " + file.world.day);
  if (file.world.weather) lines.push("Weather and light (fixed): " + file.world.weather);
  lines.push("Victim: " + rec(sk.victim).name + ". " + cut(str(rec(sk.victim).text), 1400));
  if (file.rules.doctor && file.rules.doctor !== sk.victim) lines.push("Doctor: " + rec(file.rules.doctor).name + " examines the body and gives the time of death. They are not a suspect, did not find the body and had nothing to do with the death.");
  lines.push("Killer: " + rec(sk.killer).name + (sk.weapon ? ". Method to use: " + sk.weapon : "") + ".");
  const wpn = sk.weaponId ? arr(file.weapons).find((x) => x.id === sk.weaponId) : null;
  if (wpn) {
    lines.push("Weapon: " + wpn.name + "." + (wpn.kept ? " Kept at: " + rec(wpn.kept.place).name + (wpn.kept.spot ? ", " + wpn.kept.spot : "") + "." : "") + (wpn.access ? " Who can get at it: " + wpn.access + "." : "") + (wpn.missing ? " Afterwards, where it is kept: " + wpn.missing + "." : "") + (wpn.ends ? " Where it ends up: " + rec(wpn.ends.place).name + (wpn.ends.spot ? ", " + wpn.ends.spot : "") + (wpn.text ? " (" + wpn.text + ")" : "") + "." : ""));
    lines.push("The killer need not be one of the people who can get at it easily: they may have taken, found or borrowed it. Say how in weaponGot, and keep the timeline true to it.");
  }
  lines.push("", "People (name, public record, marks, weak point):");
  for (const id of [sk.killer, ...sk.innocents]) {
    const p = file.people[id];
    lines.push("- " + rec(id).name + (id === sk.killer ? " [KILLER]" : sk.herrings.includes(id) ? " [red herring: looks guilty]" : "") + ": " + cut(str(rec(id).text), 1400) + " | marks: " + p.marks.join(", ") + " | weak point: " + (p.weak || "none given"));
  }
  lines.push("", "Places: " + records.filter((r) => r.kind === "place").map((r) => r.name).join("; "));
  lines.push("", "Clues in play (id, meaning, what it is, where):");
  for (const c of file.clues) {
    const s = sk.clues[c.id];
    if (!s) continue;
    lines.push("- " + c.id + " [" + s.meaning + (s.owner ? ", points at " + rec(s.owner).name : "") + "] " + c.name + ": " + c.text + " (" + rec(s.place).name + (s.spot ? ", " + s.spot : "") + ")" + (str(c.when) ? " | when (from the case file, keep it): " + str(c.when) : ""));
  }
  const extra = (LEVELS[difficulty] || LEVELS.medium).extraClues;
  lines.push("", extra ? "Add " + extra + " extra clues: neutral details that mean nothing, at the places above." : "Add no extra clues (extra: []).");
  if (lang) lines.push("Write in " + lang + ".");
  return lines.join("\n");
}

/** The case writer's JSON, or null. */
export function parseWriter(raw) {
  let t = String(raw || "").replace(/<(think|thinking|reasoning)>[\s\S]*?<\/\1>/gi, "").trim();
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) t = fence[1].trim();
  const a = t.indexOf("{");
  const b = t.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  try {
    const out = JSON.parse(t.slice(a, b + 1));
    return isObj(out) ? out : null;
  } catch {
    return null;
  }
}

/** How the body was found, without evidence: a sentence after the first that names a weapon or a clue (by the
 *  last word of its name: "stick", "oar", "towel") is dropped, so the opening never hands over a find. */
export function plainFind(found, file) {
  const t = str(found);
  if (!t) return "";
  const words = uniq([...arr(file.weapons).map((x) => x.name), ...arr(file.clues).map((c) => c.name)].map((n) => norm(n).split(" ").pop()).filter((w) => w && w.length >= 3));
  const parts = t.match(/[^.!?]+[.!?]*\s*/g) || [t];
  return parts.filter((sen, i) => i === 0 || !words.some((w) => hasWords(sen, w))).join("").trim();
}

const minutesOf = (t) => { const c = clockOf(t); return c ? Number(c.slice(0, 2)) * 60 + Number(c.slice(3)) : -1; };
/** Is the clock time t inside the window from-to (a window may run past midnight)? */
export function inWindow(t, from, to) {
  const x = minutesOf(t), a = minutesOf(from), b = minutesOf(to);
  if (x < 0 || a < 0 || b < 0) return false;
  return a <= b ? x >= a && x <= b : x >= a || x <= b;
}
/** What the watchers saw: for each person's route point a watcher's window and places cover, one sighting ("someone",
 *  described as the writer says they look from afar, never named). Made in code from the hidden routes, so every
 *  sighting is true; at most two per watcher, the killer's first. */
export function sightingsOf(file, records, sk, routes) {
  const name = (id) => recName(records, id);
  const watchers = Object.entries(file.people).filter(([id, p]) => isObj(p.sees) && id !== sk.victim && id !== sk.killer);
  const order = [sk.killer, ...sk.suspects.filter((id) => id !== sk.killer)];
  const out = [];
  for (const who of order) {
    const r = routes[who];
    if (!r) continue;
    for (const pt of r.route) {
      for (const [wid, p] of watchers) {
        if (wid === who || !p.sees.places.includes(pt.place) || !inWindow(pt.time, p.sees.from, p.sees.to)) continue;
        if (out.filter((x) => x.from === wid).length >= 2 || out.some((x) => x.from === wid && x.who === who)) continue;
        out.push({ id: "s" + (out.length + 1), from: wid, who, place: pt.place, time: clockOf(pt.time), says: "At about " + clockOf(pt.time) + " I saw " + seenText(r.seenAs) + " at " + name(pt.place).replace(/^The /, "the ") + "." });
      }
    }
  }
  return out.slice(0, 8);
}
/** How someone looked from afar, as a phrase inside a sentence: "a tall man in a work shirt", no capital, no stop. */
function seenText(t) {
  const x = str(t).trim().replace(/[.!\s]+$/, "");
  if (!x) return "someone";
  // "A tall man…" → "a tall man…"; a name is left as it is
  return /^(A|An|The|Some|Someone|Somebody|One|Two|Three)\b/.test(x) ? x[0].toLowerCase() + x.slice(1) : x;
}
/** The case file as a game sees it: the sightings of this game join the rumours (they come up, are told and land on
 *  the board the same way, always true). */
export function gameFile(file, s) {
  if (!file || !isObj(s) || !arr(s.sightings).length) return file;
  return { ...file, gossip: [...arr(file.gossip), ...arr(s.sightings).map((x) => ({ id: x.id, name: "Seen at " + str(x.placeName) + " about " + x.time, about: str(x.placeName), says: x.says, from: [x.from], truth: "true", sighting: true }))] };
}
const loadGameFile = (fsx, s) => gameFile(loadFile(fsx, s.fileId), s);

/** The skeleton and the writer's prose (or plain fallbacks) into the case state. */
export function assembleCase({ file, records, sk, writer, difficulty, chatId, seed, now }) {
  const w = isObj(writer) ? writer : {};
  const level = LEVELS[difficulty] || LEVELS.medium;
  const name = (id) => recName(records, id);
  const wp = isObj(w.people) ? w.people : {};
  const personOf = (id) => {
    const r = records.find((x) => x.id === id);
    const keys = Object.keys(wp);
    const k = keys.find((x) => norm(x) === norm(name(id))) || (r ? keys.find((x) => recordByName([r], x)) : null);
    return k && isObj(wp[k]) ? wp[k] : {};
  };
  const npcs = {};
  for (const id of [sk.victim, ...sk.suspects]) {
    const p = file.people[id] || { marks: [], weak: "", tells: "" };
    const o = personOf(id);
    const role = id === sk.victim ? "victim" : id === sk.killer ? "killer" : sk.herrings.includes(id) ? "herring" : "innocent";
    npcs[id] = {
      role,
      claim: cut(str(o.claim) || (role === "victim" ? "" : "was at home alone that night"), 300),
      truth: cut(str(o.truth) || (role === "killer" ? "was with the victim at the time of the murder" : "was where they say, mostly"), 300),
      hides: cut(str(o.hides) || p.weak || "", 400),
      saw: strList(o.saw, 3, 300),
      // every suspect has a motive to choose in Accuse, made the same way for all: the writer's, else their weak point,
      // else a plain one. Only the killer having one would name the killer in the Accuse list.
      motive: role === "victim" ? "" : cut(str(o.motive) || p.weak || "had a quarrel with " + name(sk.victim) + " nobody talks about", 300),
      slips: role === "killer" ? strList(o.slips, 3, 300) : [],
      tells: p.tells,
      cracked: 0,
      defensiveUntil: 0,
      met: false,
    };
  }
  const explain = isObj(w.explain) ? w.explain : {};
  const whenOf = isObj(w.when) ? w.when : {};
  const clues = {};
  for (const [cid, s] of Object.entries(sk.clues)) {
    const fc = file.clues.find((c) => c.id === cid);
    clues[cid] = { ...s, explain: cut(str(explain[cid]), 400), when: cut(str(fc && fc.when) || str(whenOf[cid]), WHEN_MAX) };
  }
  // the writer's extra clues: noise, never real
  const extra = [];
  for (const x of arr(w.extra).slice(0, level.extraClues)) {
    if (!isObj(x) || !str(x.text)) continue;
    const place = recordByName(records.filter((r) => r.kind === "place"), str(x.place));
    if (!place) continue;
    const id = "x" + (extra.length + 1);
    extra.push({ id, name: cut(str(x.name) || "Detail", NAME_MAX), type: "object", text: cut(str(x.text), TEXT_MAX) });
    clues[id] = { meaning: "noise", place: place.id, spot: cut(str(x.spot), NAME_MAX), owner: "", found: false, how: "", at: 0, generated: true, explain: "", when: cut(str(x.when), WHEN_MAX) };
  }
  // the weapon's two traces: the sign it is gone where it is kept, and the weapon where it ends up. They point at
  // nobody; they tell how it was done and lead to who could have got at it.
  const wpn = sk.weaponId ? arr(file.weapons).find((x) => x.id === sk.weaponId) : null;
  if (wpn) {
    if (wpn.kept && wpn.missing) {
      extra.push({ id: "wk", name: "Missing: " + wpn.name, type: "trace", text: wpn.missing });
      clues.wk = { meaning: "weapon", place: wpn.kept.place, spot: wpn.kept.spot, owner: "", found: false, how: "", at: 0, generated: false, explain: "", when: "" };
    }
    if (wpn.ends) {
      extra.push({ id: "we", name: wpn.name, type: "object", text: wpn.text || wpn.name, ...(wpn.picture ? { picture: wpn.picture } : {}) });
      clues.we = { meaning: "weapon", place: wpn.ends.place, spot: wpn.ends.spot, owner: "", found: false, how: "", at: 0, generated: false, explain: "", when: "" };
    }
  }
  for (const id of sk.starting) if (clues[id]) clues[id] = { ...clues[id], found: true, how: "detective", at: now };
  // each person's hidden route through the night, and how they look from afar: the watchers' sightings come from these
  const routes = {};
  for (const id of sk.suspects) {
    const o = personOf(id);
    const route = arr(o.route).filter(isObj).map((x) => ({ time: clockOf(str(x.time)), place: (recordByName(records.filter((r) => r.kind === "place"), str(x.place)) || {}).id })).filter((x) => x.time && x.place).slice(0, 8);
    routes[id] = { route, seenAs: cut(str(o.seenAs), 120) };
  }
  const sightings = sightingsOf(file, records, sk, routes).map((x) => ({ ...x, placeName: name(x.place) }));
  const timeline = arr(w.timeline).filter(isObj).slice(0, 16).map((r) => ({ time: cut(str(r.time), 20), who: cut(str(r.who), NAME_MAX), where: cut(str(r.where), NAME_MAX), truth: cut(str(r.truth), 300), claim: cut(str(r.claim), 300) }));
  return {
    v: 1, chatId, fileId: file.id, worldId: file.worldId, on: true, phase: "play", difficulty, seed, at: now,
    solution: {
      victim: sk.victim, killer: sk.killer,
      motive: cut(str(w.motive) || npcs[sk.killer].motive || "a secret the victim threatened to expose", 400),
      method: cut([str(w.method) || sk.weapon || "", wpn ? str(w.weaponGot) : ""].filter(Boolean).join(" "), 600),
      ...(wpn ? { weapon: wpn.name } : {}),
      time: cut(str(w.time) || "late that night", 120),
      found: cut(plainFind(str(w.found), file) || name(sk.victim) + " was found dead in the morning.", 400),
      foundTime: clockOf(str(w.foundTime)) || clockOf(str(w.found)),
      deathWindow: cut(str(w.deathWindow), 160) || widenWindow(str(w.time)),
      lastSeen: cut(str(w.lastSeen), 300),
      doctor: file.rules.doctor && file.rules.doctor !== sk.victim ? name(file.rules.doctor) : "",
    },
    timeline, npcs, clues, extra, gossip: { ...sk.gossip, ...Object.fromEntries(sightings.map((x) => [x.id, { truth: "true", heard: false, at: 0, important: false, asClue: false }])) }, starting: sk.starting,
    sightings,
    progress: { replies: 0, sinceClue: 0, hint: 0, accusations: triesFor(file.rules.accusations || level.accusations, sk.suspects.length), cleared: [], theoryAt: 0, fateAt: 0 },
    fate: { drawn: [] },
    pending: [], carried: null, opened: false, private: "", visited: [], searched: {},
    board: { status: {}, notes: {}, links: {}, timeline: [] },
    log: [{ at: now, kind: "start", text: "The case began." }],
    ended: null,
    writer: { ok: !!writer, model: "" },
  };
}

// ---------- the running case ----------
const stateFile = (chatId) => STATE_DIR + chatId + ".json";
const loadState = (fsx, chatId) => {
  const s = readJson(fsx, stateFile(chatId), null);
  return isObj(s) && s.v === 1 && isObj(s.solution) ? s : null;
};
const saveState = (fsx, s) => writeJson(fsx, stateFile(s.chatId), s);
/**
 * Switch Mystery mode for a chat: adds the keys to the chat meta's promptBoard.off, or takes away only the ones Cases
 * added (a key the player had switched off before stays off). Remembers what it added in the state.
 */
export function applyMystery(meta, s, on) {
  const board = isObj(meta.promptBoard) ? { ...meta.promptBoard } : { v: 1 };
  const off = arr(board.off).filter((k) => typeof k === "string");
  if (on) {
    const added = MYSTERY_KEYS.filter((k) => !off.includes(k));
    board.off = [...off, ...added];
    s.mystery = { on: true, added: uniq([...arr(s.mystery && s.mystery.added), ...added]) };
  } else {
    const added = arr(s.mystery && s.mystery.added);
    board.off = off.filter((k) => !added.includes(k));
    s.mystery = { on: false, added: [] };
  }
  board.v = 1;
  const next = { ...meta };
  if (!board.off.length && !board.history) delete next.promptBoard;
  else next.promptBoard = board;
  return next;
}
function setMystery(fsx, chatId, s, on) {
  const meta = readJson(fsx, "chats/" + chatId + ".meta.json", null);
  if (!isObj(meta)) return;
  writeJson(fsx, "chats/" + chatId + ".meta.json", applyMystery(meta, s, on));
}

const logLine = (s, kind, line) => {
  s.log = [...arr(s.log), { at: Date.now(), kind, text: cut(line, 300) }].slice(-LOG_KEEP);
};

function readChat(fsx, chatId) {
  const meta = readJson(fsx, "chats/" + chatId + ".meta.json", null);
  if (!isObj(meta)) return null;
  const msgs = chatMessages(fsx, chatId, meta).filter((m) => m.id !== undefined && m.id !== null && m.id !== "");
  return { meta, msgs };
}
const userNameOf = (fsx, meta) => {
  if (str(meta && meta.userName)) return str(meta.userName);
  const settings = readJson(fsx, "settings.json", {});
  const pid = str(meta && meta.personaId) || str(isObj(settings) ? settings.personaId : "") || "you";
  const persona = readJson(fsx, "personas/" + pid + ".json", null);
  return isObj(persona) ? str(persona.name) : "";
};

/** A clue's authored entry, or the writer's extra clue. */
/** The rumours known when a case opens: those the case file marks with Start, else up to two, rumours heard at a
 *  place before rumours heard from a person. */
export function startingRumours(file, rnd = Math.random) {
  const all = arr(file.gossip);
  const marked = all.filter((g) => g.start === true);
  if (marked.length) return marked.map((g) => g.id);
  const isPlace = (id) => isObj(file.places) && !!file.places[id];
  const town = shuffle(rnd, all.filter((g) => arr(g.from).some(isPlace)));
  const rest = shuffle(rnd, all.filter((g) => !arr(g.from).some(isPlace)));
  return [...town, ...rest].slice(0, Math.min(2, Math.max(0, all.length - 1))).map((g) => g.id);
}

/** Did this reply tell the rumour? Its words, loosely: enough of the rumour's own words (by their first letters, so
 *  "asking" meets "asked"), or the person or place it is about with one of them. */
const RUMOUR_COMMON = new Set(["that", "this", "with", "from", "they", "them", "their", "there", "have", "been", "were", "said", "says", "some", "about", "when", "what", "which", "into", "after", "before", "other", "than", "then", "just", "only", "even", "also", "will", "would", "could", "should", "while", "where", "every", "people", "someone", "something"]);
export function rumourTold(text, g) {
  const tw = new Set(norm(text).split(" ").filter((w) => w.length >= 4).map((w) => w.slice(0, 5)));
  if (!tw.size) return false;
  const words = uniq(norm(g.says).split(" ").filter((w) => w.length >= 4 && !STOP.has(w) && !RUMOUR_COMMON.has(w)));
  const hits = words.filter((w) => tw.has(w.slice(0, 5))).length;
  const need = words.length <= 3 ? Math.max(1, words.length) : Math.max(2, Math.ceil(words.length * 0.34));
  const about = str(g.about).trim();
  const aboutHit = !!about && (hasWords(text, about) || about.split(/\s+/).filter((w) => w.length >= 4).some((w) => hasWords(text, w)));
  return hits >= need || (aboutHit && hits >= 1);
}
/** A rumour offered to the story lands on the board only once a reply has told it. `final`: the reply is done (the
 *  next turn has begun), so a reply that skipped it frees the rumour to come up again later. */
export function settleRumours(s, file, msgs, final) {
  let changed = false;
  for (const g of arr(file.gossip)) {
    const st = s.gossip[g.id];
    if (!isObj(st) || st.heard || !num(st.offered)) continue;
    // the newest reply since it was offered (a swipe replaces the one before it)
    const reply = arr(msgs).filter((m) => isReply(m) && !m.hidden && num(m.at) >= num(st.offered) - 250 && str(m.text).trim()).pop();
    if (reply && rumourTold(str(reply.text), g)) {
      s.gossip[g.id] = { ...st, heard: true, at: Date.now(), offered: 0 };
      logLine(s, "gossip", "Heard: " + g.name + ".");
      changed = true;
    } else if (final && (reply || Date.now() - num(st.offered) > 30 * 60000)) {
      s.gossip[g.id] = { ...st, offered: 0 };
      logLine(s, "gossip", "Not told yet: " + g.name + ".");
      changed = true;
    }
  }
  return changed;
}

/** The spot a clue is hidden at: one whose words the clue itself uses ("Unforced back door" → "the back door"), the
 *  best match first; with no match, any spot of the place. */
export function spotFor(clue, spots, rnd = Math.random, used = null) {
  const words = new Set(norm(str(clue.name) + " " + str(clue.text)).split(" ").filter((w) => w.length > 2 && !STOP.has(w)));
  const score = (sp) => norm(sp).split(" ").filter((w) => w.length > 2 && !STOP.has(w) && words.has(w)).length;
  const best = Math.max(0, ...spots.map(score));
  const pool = best > 0 ? spots.filter((sp) => score(sp) === best) : spots;
  // a spot nothing else is hidden at yet comes first (`used`: "place|spot" keys of this game), so one search does
  // not turn up several finds at once
  const freeOf = (list) => (used ? list.filter((sp) => !used.has(norm(sp))) : list);
  const pick = freeOf(pool).length ? freeOf(pool) : freeOf(spots).length ? freeOf(spots) : pool;
  return pick[Math.floor(rnd() * pick.length)] || "";
}

const clueDef = (file, s, id) => file.clues.find((c) => c.id === id) || arr(s.extra).find((c) => c.id === id) || null;

/** The player's view: nothing of the solution until the case has ended. */
export function playerView(s, file, records) {
  const name = (id) => recName(records, id);
  const ended = !!s.ended;
  // the suspects: everyone alive in the case, from the start (the victim is named in the case header, never listed here)
  const people = Object.entries(s.npcs)
    .filter(([, n]) => n.role !== "victim")
    .map(([id, n]) => {
      const rec = records.find((r) => r.id === id);
      const linked = Object.entries(s.board.links || {}).filter(([, ids]) => arr(ids).includes(id)).length;
      return {
        id, name: name(id), text: rec ? cut(str(rec.text), 300) : "", victim: n.role === "victim",
        status: n.role === "victim" ? "victim" : STATUSES.includes(s.board.status[id]) ? s.board.status[id] : "unknown",
        note: str(s.board.notes["p:" + id]), claim: n.met && n.role !== "victim" ? n.claimTold ? n.claim : "" : "",
        admitted: n.role !== "killer" && n.cracked > 0 ? n.hides : n.role === "killer" ? arr(n.slips).slice(0, n.cracked) : "",
        defensive: n.defensiveUntil > num(s.progress.replies), linkedClues: linked, met: !!n.met,
        reads: arr(isObj(s.board.reads) ? s.board.reads[id] : []).map((r) => ({ at: num(r.at), suspicious: !!r.suspicious, tell: str(r.tell), context: str(r.context) })),
        talks: arr(isObj(s.board.talks) ? s.board.talks[id] : []).filter(isObj).map((t) => ({ at: num(t.at), day: num(t.day), time: str(t.time), text: str(t.text) })),
        ...(ended ? { role: n.role } : {}),
      };
    });
  const clues = Object.entries(s.clues).filter(([, c]) => c.found).map(([id, c]) => {
    const d = clueDef(file, s, id) || { name: id, text: "", type: "object" };
    return {
      id, name: d.name, text: d.text, type: d.type, place: name(c.place), spot: c.spot, how: c.how, at: c.at, ...(str(d.picture) ? { picture: str(d.picture) } : {}),
      links: arr(s.board.links[id]), note: str(s.board.notes["c:" + id]), when: str(c.when),
      explained: !!c.explainedTold ? c.explain : "",
      ...(ended ? { meaning: c.meaning } : {}),
    };
  }).sort((a, b) => a.at - b.at);
  const gossip = file.gossip.filter((g) => s.gossip[g.id] && s.gossip[g.id].heard).map((g) => {
    const st = s.gossip[g.id];
    const sg = g.sighting ? arr(s.sightings).find((x) => x.id === g.id) : null;
    return { id: g.id, name: g.name, says: g.says, about: g.about, from: g.from.map(name).join(", "), ...(sg ? { sighting: true, time: sg.time, place: name(sg.place) } : {}), ...(st.how === "start" ? { start: true } : {}), important: !!st.important, asClue: !!st.asClue, confirmed: !!st.confirmed, ...(ended ? { truth: st.truth } : {}) };
  });
  // every spot where something can be found gets a button: the case file's spots, then any clue's own spot
  // (the writer's extra clues name spots of their own)
  const clueSpots = {};
  for (const c of Object.values(s.clues)) {
    if (isObj(c) && c.place && str(c.spot)) (clueSpots[c.place] = clueSpots[c.place] || []).push(str(c.spot));
  }
  const spotsOf = (id) => {
    const out = [];
    for (const sp of [...arr(file.places[id] && file.places[id].spots), ...arr(clueSpots[id])]) {
      if (str(sp) && !out.some((o) => norm(o) === norm(sp))) out.push(str(sp));
    }
    return out;
  };
  const places = records.filter((r) => r.kind === "place" && (file.places[r.id] || clueSpots[r.id])).map((r) => ({
    id: r.id, name: r.name, visited: arr(s.visited).includes(r.id),
    spots: spotsOf(r.id).map((sp) => ({ name: sp, searched: arr(s.searched[r.id]).some((x) => norm(x) === norm(sp)) })),
  }));
  // motives to choose from when accusing: every suspect's possible motive, in a fixed shuffled order
  const motives = shuffle(seededRandom(s.seed + 7), Object.entries(s.npcs).filter(([, n]) => n.role !== "victim" && n.motive).map(([id, n]) => ({ id, text: n.motive })));
  return {
    on: s.on, phase: s.phase, difficulty: s.difficulty, fileId: s.fileId, mystery: !!(s.mystery && s.mystery.on),
    recapsDue: arr(s.recapsDue).length,
    victim: { id: s.solution.victim, name: name(s.solution.victim), found: s.solution.found },
    people, clues, gossip, places, motives: motives.map((m) => ({ id: "m:" + m.id, text: m.text })),
    accusations: s.progress.accusations, accused: arr(s.progress.cleared), replies: s.progress.replies, private: s.private ? name(s.private) : "",
    pending: arr(s.pending).map((p) => p.kind),
    flags: (LEVELS[s.difficulty] || LEVELS.medium).flagContradictions ? contradictions(s, records) : [],
    log: arr(s.log).slice(-30),
    timeline: timelineView(s, records),
    ended: ended ? { ...s.ended, solution: { killer: name(s.solution.killer), motive: s.solution.motive, method: s.solution.method, time: s.solution.time }, timeline: s.timeline } : null,
  };
}

/** Low difficulty: a found clue that fits a person whose cover story is untrue. Only names the pair, never the meaning. */
function contradictions(s, records) {
  const out = [];
  for (const [cid, c] of Object.entries(s.clues)) {
    if (!c.found || !c.owner) continue;
    const n = s.npcs[c.owner];
    if (n && n.met && n.claimTold) out.push({ clue: cid, person: c.owner, text: "This clue and " + recName(records, c.owner) + "'s story may not fit together." });
  }
  return out.slice(0, 6);
}

// ---------- the player's timeline ----------
// The player's own reconstruction of the night, on the board: never sent to the story. Its first entry is the one hard
// fact the case states openly, when the body was found; that entry is locked (the player cannot edit or remove it).
const TL_MAX = 60;
const TL_SURE = ["confirmed", "claimed", "doubtful"];
/** A clock time in a text: "07:15", "7.15", "at 7:15" -> "07:15"; "" when none. */
export function clockOf(t) {
  const m = /\b([01]?\d|2[0-3])[:.]([0-5]\d)\b/.exec(String(t || ""));
  return m ? (m[1].length === 1 ? "0" + m[1] : m[1]) + ":" + m[2] : "";
}
function foundTimeOf(s) {
  return clockOf(s.solution && s.solution.foundTime) || clockOf(s.solution && s.solution.found);
}
/** The doctor's window when the writer gave none: the real window widened by 90 minutes each side ("23:30 to 01:00" -> "22:00 to 02:30"). */
export function widenWindow(t) {
  const times = [...String(t || "").matchAll(/\b([01]?\d|2[0-3])[:.]([0-5]\d)\b/g)].map((m) => Number(m[1]) * 60 + Number(m[2]));
  if (times.length < 2) return "";
  const fmt = (m) => { const x = ((m % 1440) + 1440) % 1440; return String(Math.floor(x / 60)).padStart(2, "0") + ":" + String(x % 60).padStart(2, "0"); };
  const round = (m) => Math.round(m / 30) * 30;
  return "between " + fmt(round(times[0] - 90)) + " and " + fmt(round(times[times.length - 1] + 90));
}
function knownFacts(s, records) {
  const victim = recName(records, s.solution.victim);
  const out = [{ id: "found", time: foundTimeOf(s), text: "Body of " + victim + " found. " + s.solution.found, who: [], sure: "known", note: "", locked: true }];
  if (str(s.solution.lastSeen)) out.push({ id: "lastseen", time: clockOf(s.solution.lastSeen), text: "Last seen alive: " + str(s.solution.lastSeen), who: [], sure: "known", note: "", locked: true });
  if (str(s.solution.deathWindow)) out.push({ id: "death", time: clockOf(s.solution.deathWindow), text: (str(s.solution.doctor) || "The doctor") + "'s estimate of the time of death: " + str(s.solution.deathWindow) + ".", who: [], sure: "known", note: "", locked: true });
  return out;
}
function timelineView(s, records) {
  return [...knownFacts(s, records), ...arr(s.board.timeline)];
}
function cleanTlEntry(s, b, old) {
  const e = old ? { ...old } : { id: "t" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), time: "", text: "", who: [], sure: "claimed", note: "" };
  if (typeof b.time === "string") e.time = cut(str(b.time), 30);
  if (typeof b.text === "string") e.text = cut(str(b.text), 400);
  if (Array.isArray(b.who)) e.who = idList(b.who).filter((p) => s.npcs[p]).slice(0, 8);
  if (TL_SURE.includes(b.sure)) e.sure = b.sure;
  if (typeof b.note === "string") e.note = cut(str(b.note), NOTE_MAX);
  return e;
}

// ---------- actions ----------
/** Resolve an action now (code only, no dice); its result rides the next reply as a note. */
export function applyAction(s, file, records, a, scenePlace) {
  const name = (id) => recName(records, id);
  const kind = a.kind;
  const replies = num(s.progress.replies);
  if (kind === "search") {
    const place = RECORD_ID.test(str(a.place)) ? str(a.place) : scenePlace ? scenePlace.id : "";
    if (!place) return { error: "The story's place is not known yet: search once the Dashboard shows where you are." };
    const spot = cut(str(a.spot), NAME_MAX);
    s.visited = uniq([...arr(s.visited), place]);
    const here = Object.entries(s.clues).filter(([, c]) => !c.found && c.place === place && c.spot);
    if (!spot) {
      const level = LEVELS[s.difficulty] || LEVELS.medium;
      const hidden = here[0];
      const line = !hidden ? "{{user}} looks around " + name(place) + " and finds nothing that stands out."
        : level.nudge === "spot" ? "{{user}} looks around " + name(place) + "; something about " + hidden[1].spot + " looks disturbed."
        : level.nudge === "area" ? "{{user}} looks around " + name(place) + "; one part of the room seems out of place, but nothing obvious yet."
        : level.nudge === "faint" ? "{{user}} looks around " + name(place) + " and has a faint feeling something here was moved."
        : "{{user}} looks around " + name(place) + " and finds nothing that stands out.";
      s.pending.push({ kind: "search", line });
      logLine(s, "search", "Looked around " + name(place) + ".");
      return { ok: true, found: [] };
    }
    s.searched[place] = uniq([...arr(s.searched[place]), spot]);
    const hits = here.filter(([, c]) => norm(c.spot) === norm(spot) || hasWords(c.spot, spot) || hasWords(spot, c.spot));
    if (!hits.length) {
      s.pending.push({ kind: "search", line: "{{user}} searches " + spot + " in " + name(place) + " and finds nothing of note. Describe only the ordinary things that belong there; nothing out of place, no stain, mark, trace, note or object that could point at anyone." });
      logLine(s, "search", "Searched " + spot + " (" + name(place) + "): nothing.");
      return { ok: true, found: [] };
    }
    const found = [];
    for (const [cid, c] of hits) {
      const d = clueDef(file, s, cid);
      s.clues[cid] = { ...c, found: true, how: "searched", at: Date.now() };
      found.push(cid);
      s.pending.push({ kind: "search", line: "{{user}} searches " + spot + " in " + name(place) + " and finds: " + (d ? d.text : cid) + "." + (str(c.when) ? " What it shows about time (let the details show it): " + str(c.when) + "." : "") + " Describe the find plainly, without saying what it means." });
      logLine(s, "clue", "Found " + (d ? d.name : cid) + " (" + spot + ", " + name(place) + ").");
    }
    s.progress.sinceClue = 0;
    return { ok: true, found };
  }
  if (kind === "question") {
    const id = str(a.npc);
    if (!s.npcs[id] || s.npcs[id].role === "victim") return { error: "No such person to question." };
    // a private talk already running with someone else ends here: its recap is due
    if (s.private && s.private !== id) queueRecap(s);
    s.private = id;
    s.talk = { npc: id, from: -1, at: Date.now() };
    s.npcs[id].met = true;
    s.pending.push({ kind: "question", line: "{{user}} takes " + name(id) + " aside to talk alone. Nobody else is present or overhears this conversation; others learn nothing of it." });
    logLine(s, "question", "Questioned " + name(id) + " alone.");
    return { ok: true };
  }
  if (kind === "leave") {
    if (s.private) s.pending.push({ kind: "leave", line: "The private talk with " + name(s.private) + " ends; {{user}} returns to the others." });
    if (s.private) queueRecap(s);
    s.private = "";
    return { ok: true };
  }
  if (kind === "read") {
    const id = str(a.npc);
    const n = s.npcs[id];
    if (!n || n.role === "victim") return { error: "No such person." };
    n.met = true;
    const level = LEVELS[s.difficulty] || LEVELS.medium;
    const lies = n.role === "killer" || !!n.hides;
    const line = lies && n.tells
      ? "As " + name(id) + " answers, {{user}} notices a tell: " + n.tells + ". Show it " + (level.tells === "obvious" ? "clearly" : level.tells === "clear" ? "plainly but briefly" : level.tells === "subtle" ? "subtly" : "very subtly, easy to miss") + "; do not explain it."
      : "{{user}} watches " + name(id) + " closely and notices nothing unusual.";
    s.pending.push({ kind: "read", line });
    logLine(s, "read", "Watched " + name(id) + " closely.");
    // the board keeps what {{user}} saw: a tell (and which), or nothing, with what was being talked about
    if (!isObj(s.board.reads)) s.board.reads = {};
    const reads = arr(s.board.reads[id]);
    s.board.reads[id] = [...reads, { at: Date.now(), suspicious: !!(lies && n.tells), tell: lies && n.tells ? cut(str(n.tells), 200) : "", context: cut(str(a.context), 160) }].slice(-6);
    return { ok: true };
  }
  if (kind === "press") {
    const id = str(a.npc);
    const n = s.npcs[id];
    if (!n || n.role === "victim") return { error: "No such person to press." };
    n.met = true;
    const ev = str(a.evidence);
    if (n.defensiveUntil > replies) {
      s.pending.push({ kind: "press", line: name(id) + " is still defensive and refuses to discuss it right now." });
      return { ok: true, result: "defensive" };
    }
    if (!ev) {
      s.pending.push({ kind: "press", line: "{{user}} pushes " + name(id) + " without evidence. " + name(id) + " sticks to their story: " + n.claim + "." });
      n.claimTold = true;
      logLine(s, "press", "Pressed " + name(id) + " without evidence.");
      return { ok: true, result: "holds" };
    }
    let contradicts = false;
    let evName = ev;
    let falseGossip = false;
    if (s.clues[ev] && s.clues[ev].found) {
      const c = s.clues[ev];
      const d = clueDef(file, s, ev);
      evName = d ? d.name : ev;
      contradicts = c.owner === id && c.meaning !== "noise";
      if (contradicts && n.role !== "killer") s.clues[ev] = { ...c, explainedTold: true };
    } else if (s.gossip[ev] && s.gossip[ev].heard && s.gossip[ev].asClue) {
      const g = file.gossip.find((x) => x.id === ev);
      evName = g ? '"' + g.says + '"' : ev;
      const about = g ? recordByName(records, g.about) : null;
      if (g && arr(g.points).length) {
        // a rumour that points like a clue: it touches someone who fits it, when it is true (the killer) or twisted
        // (an innocent set up to look guilty, who then explains it with their own secret)
        if (clueFits(g, marksOf(file, id))) {
          if (["true", "twisted"].includes(s.gossip[ev].truth)) contradicts = true;
          else falseGossip = true;
        }
      } else if (about && about.id === id) {
        if (s.gossip[ev].truth === "true") contradicts = true;
        else falseGossip = true;
      }
    } else return { error: "That evidence is not on your board." };
    if (!contradicts) {
      n.defensiveUntil = replies + DEFENSIVE_REPLIES;
      s.pending.push({ kind: "press", line: "{{user}} confronts " + name(id) + " with " + evName + ". " + (falseGossip ? name(id) + ' calls it a lie ("who told you that?") and turns' : "It does not touch their story; " + name(id) + " is offended and turns") + " defensive for a while." });
      logLine(s, "press", "Pressed " + name(id) + " with " + evName + ": it did not crack them.");
      return { ok: true, result: "wrong" };
    }
    n.cracked = num(n.cracked) + 1;
    n.claimTold = true;
    if (ev && s.gossip[ev]) s.gossip[ev].confirmed = true;
    if (n.role === "killer") {
      const slip = arr(n.slips)[n.cracked - 1] || "a small detail of that night that does not match their story";
      s.pending.push({ kind: "press", line: "{{user}} confronts " + name(id) + " with " + evName + ". It shakes them: they let slip that " + slip + ", then try to cover it. They do not confess." });
    } else {
      const c = s.clues[ev];
      s.pending.push({ kind: "press", line: "{{user}} confronts " + name(id) + " with " + evName + ". Their lie breaks: they admit " + (n.hides || "what they were hiding") + (c && c.explain ? ". That explains it: " + c.explain : "") + ". This is their own secret, not the murder." });
    }
    logLine(s, "press", "Pressed " + name(id) + " with " + evName + ": their story cracked.");
    return { ok: true, result: "cracked" };
  }
  return { error: "unknown action" };
}

/** How many accusations a game gets: never as many as there are suspects, so the case cannot be won by naming each
 *  one in turn (3 suspects: at most 2 tries), and always at least 1. A case file's own number is capped the same way. */
export function triesFor(wanted, suspects) {
  return Math.max(1, Math.min(Math.round(num(wanted)) || 1, num(suspects) - 1));
}

/** An accusation: suspect + motive + one key clue. Code judges it against the locked solution. */
export function judgeAccusation(s, file, records, { suspect, motive, clue }) {
  if (s.ended) return { error: "The case is over." };
  if (num(s.progress.accusations) <= 0) return { error: "No accusations left." };
  const name = (id) => recName(records, id);
  if (!s.npcs[suspect] || s.npcs[suspect].role === "victim") return { error: "Pick a suspect." };
  // an innocent already wrongly accused cannot be accused again
  if (arr(s.progress.cleared).includes(suspect)) return { error: "You already accused " + name(suspect) + ", and they were not the killer." };
  const killer = s.solution.killer;
  const rightKiller = suspect === killer;
  const rightMotive = str(motive) === "m:" + killer;
  const c = s.clues[str(clue)];
  const g = s.gossip[str(clue)];
  // a heard rumour counts as proof when it broke the killer's story, or when it points like a clue and is true (it
  // fits the killer)
  const gf = arr(file.gossip).find((x) => x.id === str(clue));
  const realClue = (c && c.found && c.meaning === "real") || (g && g.heard && rightKiller && (g.confirmed || (!!gf && arr(gf.points).length > 0 && g.truth === "true")));
  s.progress.accusations = num(s.progress.accusations) - 1;
  let result;
  if (rightKiller) {
    // naming the killer ends the case; the motive and the key clue decide how well it was proved
    const grade = rightMotive && realClue ? "full" : rightMotive ? "motive" : realClue ? "clue" : "name";
    result = "solved";
    s.ended = { result, grade, at: Date.now() };
    const how = grade === "full"
      ? "and lays out the case. It is right on every count: " + name(killer) + " did it (" + s.solution.motive + "), and the evidence holds. Play the confrontation and the collapse of their story."
      : grade === "motive"
        ? "and names the right reason, but the evidence offered does not prove it. " + name(killer) + " did it (" + s.solution.motive + "). Play the confrontation: they deny it until the truth comes out some other way (a slip, a witness, a breakdown), not through {{user}}'s clue."
        : grade === "clue"
          ? "with evidence that holds, but the wrong reason. " + name(killer) + " did it, though not for that: the real motive was " + s.solution.motive + ". Play the confrontation and let the true motive come out, correcting {{user}}."
          : "on a hunch: the reason and the evidence offered are both wrong. " + name(killer) + " did it (" + s.solution.motive + "). Play the confrontation: the truth comes out despite {{user}}'s case, not because of it.";
    s.pending.push({ kind: "end", line: "{{user}} accuses " + name(killer) + " " + how + " " + epilogueAsk(s, records, true) });
  } else {
    result = "wrong";
    s.progress.cleared = [...arr(s.progress.cleared), suspect];
    s.pending.push({ kind: "accuse", line: "{{user}} accuses " + name(suspect) + ". " + name(suspect) + " reacts as an innocent person would, hurt or furious. Do not reveal who the real killer is." });
    if (num(s.progress.accusations) > 0) drawFate(s, file, records, true);
  }
  if (result !== "solved" && num(s.progress.accusations) <= 0) {
    result = "failed";
    s.ended = { result, at: Date.now() };
    s.pending.push({ kind: "end", line: "The investigation has run out of chances. Reveal the truth: " + name(killer) + " did it (" + s.solution.motive + "; " + s.solution.method + "). " + epilogueAsk(s, records, false) });
  }
  const graded = { full: "solved, fully proved", motive: "solved: right motive, clue did not prove it", clue: "solved: clue held, wrong motive", name: "solved on a hunch" };
  logLine(s, "accuse", "Accused " + name(suspect) + ": " + (result === "solved" ? graded[s.ended.grade] : result === "failed" ? "case lost" : "wrong"));
  return { ok: true, result, grade: result === "solved" ? s.ended.grade : undefined };
}

function epilogueAsk(s, records, solved) {
  const victim = records.find((r) => r.id === s.solution.victim);
  const ties = victim ? (/Relationships:\s*([^.]*)/i.exec(str(victim.text)) || [])[1] || "" : "";
  return "Close with a short epilogue of 2-4 lines, never a long scene: " + (solved ? "what became of the killer (a fate that fits the setting and era, such as a prison sentence)" : "what the killer got away with") + ", and what became of " + recName(records, s.solution.victim) + "'s loved ones" + (ties ? " (" + ties + ")" : "") + ".";
}

// ---------- fate cards ----------
export function drawFate(s, file, records, bolder) {
  const name = (id) => recName(records, id);
  const rnd = seededRandom(s.seed + 101 + arr(s.fate.drawn).length * 13);
  const drawn = arr(s.fate.drawn);
  // a Fate card never names, singles out or exposes the killer: only innocents who still lie are drawn
  const liars = Object.entries(s.npcs).filter(([, n]) => n.role !== "victim" && n.role !== "killer" && !n.cracked);
  const unfoundReal = Object.entries(s.clues).filter(([, c]) => !c.found && c.meaning === "real" && c.spot);
  const options = [];
  if (liars.length) options.push("alibi", "confession", "panic");
  if (unfoundReal.length && s.difficulty !== "low") options.push("moved");
  if (!options.length) return "";
  const card = bolder && options.includes("moved") ? "moved" : pick(rnd, options);
  let line = "";
  if (card === "alibi") {
    const [id, n] = pick(rnd, liars);
    line = "A witness comes forward to {{user}}: " + name(id) + " was not where they say (" + n.claim + "); they were seen " + (n.truth || "elsewhere") + ". Let the witness say it plainly and stop there.";
  } else if (card === "confession") {
    const [id, n] = pick(rnd, liars);
    n.cracked = num(n.cracked) + 1;
    line = name(id) + " comes to {{user}} on their own and confesses " + (n.hides || "a secret") + ". It is their own secret, not the murder.";
  } else if (card === "panic") {
    const [id] = pick(rnd, liars);
    line = name(id) + " panics and tries to leave town, but " + (file.world.why || "there is no way out") + ". Show the attempt; it looks suspicious, whatever the reason.";
  } else {
    const [cid, c] = pick(rnd, unfoundReal);
    const place = file.places[c.place];
    const other = arr(place && place.spots).filter((x) => x !== c.spot);
    if (other.length) s.clues[cid] = { ...c, spot: pick(rnd, other) };
    line = "Someone has been in " + name(c.place) + " since; things there were moved around. Mention it only if {{user}} goes there.";
  }
  s.fate.drawn = [...drawn, card].slice(-20);
  s.progress.fateAt = num(s.progress.replies);
  s.pending.push({ kind: "fate", line });
  logLine(s, "fate", "Fate: " + card + ".");
  return card;
}

// ---------- the note on each reply ----------
/**
 * The hidden note for this reply: the scene's people as the case has them, what lies here, the results of the player's
 * actions, the detective's line. Mutates the state (met, found, heard, counters) and returns { lines }.
 */
// Words in a mark too common to show the player is asking about it ("has a key to the market hall": "key" is the one).
const TRAIT_PLAIN = new Set(["has", "have", "with", "uses", "use", "out", "after", "small", "big", "drives", "knits", "market", "hall", "church", "house", "who", "is", "a"]);
/** The marks of this case the player's message asks about: every telling word of the mark is in it (a prefix counts: "snusar" asks about snus). */
export function traitsAsked(file, s, records, userText) {
  const said = norm(userText).split(" ").filter(Boolean);
  const names = new Set(records.flatMap((r) => norm(r.name).split(" ")));
  const marks = uniq(Object.values(file.people).flatMap((p) => arr(p.marks).map(str)).filter(Boolean));
  const out = [];
  for (const mark of marks) {
    const words = norm(mark).split(" ").filter((w) => w.length > 2 && !STOP.has(w) && !TRAIT_PLAIN.has(w) && !names.has(w));
    if (!words.length) continue;
    if (!words.every((w) => said.some((x) => x === w || (w.length >= 4 && x.startsWith(w))))) continue;
    const who = Object.keys(file.people).filter((id) => records.some((r) => r.id === id) && marksOf(file, id).has(markKey(mark))).map((id) => recName(records, id));
    out.push({ mark, who });
  }
  return out.slice(0, 3);
}

export function buildNote(s, file, records, { scene, userText, userName, cardNames, replies, swipe }) {
  const name = (id) => recName(records, id);
  const level = LEVELS[s.difficulty] || LEVELS.medium;
  const lines = [];
  const place = placeOfScene(records, scene.place);
  if (place) s.visited = uniq([...arr(s.visited), place.id]);
  // who is here: the Dashboard's present names, matched to the case's people; a private talk keeps only that person
  let present = uniq(scene.present.map((n) => recordByName(records, n)).filter(Boolean).map((r) => r.id)).filter((id) => s.npcs[id] && s.npcs[id].role !== "victim");
  if (s.private) present = [s.private];
  for (const id of present) s.npcs[id].met = true;
  // a name in the player's message counts as talking to that person
  const addressed = Object.keys(s.npcs).filter((id) => s.npcs[id].role !== "victim" && namesOf(records.find((r) => r.id === id) || { name: id }).some((n) => hasWords(userText, n) || hasWords(userText, n.split(" ")[0])));
  for (const id of addressed) s.npcs[id].met = true;

  if (!s.opened) {
    s.opened = true;
    lines.push("The case: " + name(s.solution.victim) + " is dead. " + s.solution.found);
    const first = arr(s.starting).map((cid) => clueDef(file, s, cid)).filter(Boolean);
    const talk = file.gossip.filter((g) => isObj(s.gossip[g.id]) && s.gossip[g.id].how === "start");
    if (talk.length) lines.push("People here are already talking, and {{user}} has heard it (anyone may bring it up; never confirm or deny it): " + talk.map((g) => g.says).join("; ") + ".");
    if (first.length) lines.push("The detective (" + (cardNames[0] || "the card character") + ") already has these clues and shares them with {{user}} early: " + first.map((d) => d.name + " (" + d.text + (s.clues[d.id] && str(s.clues[d.id].when) ? "; time: " + str(s.clues[d.id].when) : "") + ")").join("; ") + ". He does not know who did it.");
  }
  // the fixed cast: the story must not make up new named townspeople (they could never be the answer, and a made-up
  // person handed a clue's trait sends the player after nobody)
  const cast = Object.keys(file.people).filter((id) => id !== s.solution.victim && records.some((r) => r.id === id)).map(name);
  lines.push("The named people of this town are exactly: " + cast.join(", ") + " (and " + name(s.solution.victim) + ", the dead). Never give a name to anyone else, and never make up a new resident who knows something, saw something, or has a trait; a passer-by stays unnamed and plays no part in the case.");
  // the police's known facts, every reply: the detective knows them and gives them when asked (they are on the player's timeline)
  const facts = [str(s.solution.lastSeen) && "last seen alive: " + str(s.solution.lastSeen), str(s.solution.deathWindow) && (str(s.solution.doctor) || "the doctor") + " puts the time of death " + str(s.solution.deathWindow)].filter(Boolean);
  if (facts.length) lines.push("Known to the police (the detective knows this and tells {{user}} when it comes up): " + facts.join("; ") + ".");
  // the fixed evidence: only the case's clues exist, so the story cannot hand the player a made-up lead
  lines.push("The evidence of this case is only what these notes say is found or hidden. Never let {{user}} find an important object, document, mark or trace the notes do not give; where nothing is hidden, a search turns up only ordinary things of no interest to the case (nothing out of place: no stains, marks, traces, notes or dropped objects). The detective may suggest where to look, but never promises that a particular piece of evidence will be there.");
  // the spots of this place show what is in them only when searched: the story must not show a weapon hanging in its
  // place, or a drawer's contents, before {{user}} looks (a search's result comes in these notes)
  if (place && isObj(file.places[place.id]) && arr(file.places[place.id].spots).length) {
    lines.push("At " + name(place.id) + ", these spots are described only when {{user}} searches them: " + arr(file.places[place.id].spots).join("; ") + ". Until then mention them in passing at most, never what is in them, on them or missing from them.");
  }
  // the detective's doubts are about meaning, never facts: a clue is not watered down by things the case does not have
  lines.push("The detective may doubt what a clue means, or say he doesn't know everyone, but never weakens a clue with facts the notes do not give (others who share a trait, a habit common in these parts, an innocent explanation nobody has offered).");
  // people know only what is theirs: no sighting, rumour or knowledge of others' movements beyond what these notes give
  lines.push("Each person knows only what these notes give them: their own account, what they saw (when it is given), common knowledge and the rumours passed on here. Asked anything else about the case (where someone else was, who did what, what they noticed that night), they do not know: a shrug, a guess they admit is a guess, or \"ask them yourself\". Nobody remembers a sighting, sound or detail that these notes do not give.");
  // the player asks about a trait the clues care about: the case's true answer, so nobody is made up to fit it
  if (userText) {
    for (const t of traitsAsked(file, s, records, userText)) {
      lines.push("True fact of the case, for you only: " + (t.who.length ? t.who.join(", ") + (t.who.length === 1 ? " is the one who " : " are the ones who ") : "nobody in the case ") + t.mark + ". Asked about it, people say who they know of, from this list (they know only what they plausibly would, and may hide or deny their own), and may admit they can't vouch for everyone (\"there could be others I don't know about\"); they never claim or hint that anyone else, or people in general, " + t.mark + " (no \"half the parish does\").");
    }
  }
  // free-text search: a spot of this place named in the player's message
  if (place && userText) {
    for (const [cid, c] of Object.entries(s.clues)) {
      if (c.found || c.place !== place.id || !c.spot) continue;
      if (spotNamed(userText, c.spot)) {
        const d = clueDef(file, s, cid);
        s.clues[cid] = { ...c, found: true, how: "searched", at: Date.now() };
        s.searched[place.id] = uniq([...arr(s.searched[place.id]), c.spot]);
        s.progress.sinceClue = 0;
        lines.push("{{user}} looks at " + c.spot + " and finds: " + (d ? d.text : cid) + "." + (str(c.when) ? " What it shows about time (let the details show it): " + str(c.when) + "." : "") + " Describe it plainly, without saying what it means.");
        logLine(s, "clue", "Found " + (d ? d.name : cid) + " (" + c.spot + ", " + name(place.id) + ").");
      }
    }
  }
  // the player's actions since the last reply
  for (const p of arr(s.pending)) lines.push(p.line);
  // the people here, as the case has them (never who did it)
  for (const id of present) {
    const n = s.npcs[id];
    const bits = [];
    if (n.defensiveUntil > replies) bits.push("defensive, unwilling to talk about that night");
    if (n.role === "killer") {
      bits.push("says: " + n.claim + " (untrue); hides something serious about that night and steers talk away from it, helpful on the surface");
      if (n.cracked) bits.push("already let slip: " + arr(n.slips).slice(0, n.cracked).join("; "));
    } else if (n.cracked) bits.push("has admitted their secret (" + n.hides + "); now tells the truth: " + n.truth);
    else bits.push("says: " + n.claim + (n.hides ? " (not the whole truth: hides " + n.hides + ", and lies to protect it)" : ""));
    if (n.saw.length && (addressed.includes(id) || s.private === id)) bits.push("saw that night: " + n.saw[0] + " (tells it if asked about the night)");
    if (n.tells && n.role !== "victim") bits.push("tell when lying: " + n.tells);
    // their own hours from the hidden timeline: what they say, with the clock times, so answers about times stay consistent
    const rows = arr(s.timeline).filter((r) => { const rec = recordByName(records, str(r.who)); return rec && rec.id === id; }).slice(0, 5);
    if (rows.length) {
      const said = rows.map((r) => str(r.time) + " " + str(r.claim)).filter((x) => x.trim()).join("; ");
      if (said) bits.push("if asked about times, says: " + said);
      if (n.role !== "killer" && (n.cracked > 0 || !n.hides)) bits.push("what they really did: " + rows.map((r) => str(r.time) + " " + str(r.truth)).join("; "));
      else if (n.role !== "killer") bits.push("where that is untrue, the truth (only once their lie breaks): " + rows.map((r) => str(r.time) + " " + str(r.truth)).join("; "));
    }
    if (addressed.includes(id) || s.private === id) n.claimTold = true;
    lines.push(name(id) + ": " + bits.join("; ") + ".");
  }
  // clues lying here: only shown when the player looks
  if (place) {
    const hidden = Object.entries(s.clues).filter(([, c]) => !c.found && c.place === place.id);
    for (const [cid, c] of hidden) {
      const d = clueDef(file, s, cid);
      if (!d) continue;
      if (d.type === "overheard") {
        const w = c.witness;
        if (w && present.includes(w)) {
          lines.push(name(w) + " knows: " + d.text + ". They tell it if {{user}} asks about that night.");
          if (addressed.includes(w) || s.private === w) {
            s.clues[cid] = { ...c, found: true, how: "overheard", at: Date.now() };
            s.progress.sinceClue = 0;
            logLine(s, "clue", "Heard from " + name(w) + ": " + d.name + ".");
          }
        }
      } else lines.push("Hidden here, at " + (c.spot || "somewhere in " + name(place.id)) + ": " + d.text + ". Do not mention it unless {{user}} searches there.");
    }
  }
  // gossip: a rumour whose source is here
  const hereAll = uniq(scene.present.map((n) => recordByName(records, n)).filter(Boolean).map((r) => r.id));
  // offered now, on the board once the reply has told it (settleRumours); a reply that skips it leaves it for later
  const offered = file.gossip.find((g) => s.gossip[g.id] && !s.gossip[g.id].heard && num(s.gossip[g.id].offered));
  const near = (g) => s.gossip[g.id] && !s.gossip[g.id].heard && g.from.some((id) => present.includes(id) || hereAll.includes(id) || (place && id === place.id));
  // a watcher in the scene tells what they saw before any rumour
  const rumour = offered || file.gossip.find((g) => g.sighting && near(g)) || file.gossip.find(near);
  if (rumour && !swipe) {
    if (!offered) s.gossip[rumour.id] = { ...s.gossip[rumour.id], offered: Date.now() };
    if (rumour.sighting) lines.push("In this reply, " + name(rumour.from[0]) + " tells {{user}} what they saw that night, in their own words: " + rumour.says + " They could not see who it was, and say only that.");
    else lines.push("In this reply, someone here passes on a rumour, in their own words: " + rumour.says + " (tell it as gossip, naming what it is about; do not confirm or deny it).");
  }
  // the detective: hints by difficulty, stronger when the player is stuck
  const det = cardNames[0] || "the detective";
  if (s.progress.sinceClue >= level.stuck) {
    s.progress.hint = Math.min(3, num(s.progress.hint) + 1);
    s.progress.sinceClue = Math.floor(level.stuck / 2);
    const target = Object.entries(s.clues).find(([, c]) => !c.found && c.meaning === "real");
    if (target) {
      const [, c] = target;
      const hint = level.hint === "place" ? det + " suggests looking at " + (c.spot || "") + " in " + name(c.place) + "."
        : level.hint === "person" ? det + " suggests talking to people who go to " + name(c.place) + "."
        : level.hint === "direction" ? det + " muses that the answer is somewhere around " + name(c.place) + "."
        : det + " has no new idea and wonders aloud.";
      lines.push("Detective's lead (he does not know the answer): " + hint);
    }
    if (level.fate && replies - num(s.progress.fateAt) >= level.stuck && drawFate(s, file, records, false)) lines.push(s.pending.pop().line);
  } else {
    lines.push(det + " guides {{user}} with places to search and people to question, never with conclusions; he does not know who did it and may be wrong.");
  }
  lines.push(det + " counts as evidence only the clues {{user}} has found in this case. If {{user}} or the story leans on a detail that is not one of them, he waves it off (interesting, but it proves nothing) and steers back to the evidence.");
  // a theory talk now and then: after every third real clue found
  const realFound = Object.values(s.clues).filter((c) => c.found && c.meaning === "real").length;
  if (realFound && realFound % 3 === 0 && num(s.progress.theoryAt) !== realFound) {
    s.progress.theoryAt = realFound;
    lines.push(det + " asks {{user}} for their theory so far. He questions the reasoning (who else fits? what does this prove? where is the motive?) and never rules a clue or a person out.");
    if (level.lean) {
      const r = Object.entries(s.clues).find(([, c]) => c.found && c.meaning === "real");
      const d = r ? clueDef(file, s, r[0]) : null;
      if (d) lines.push(det + " seems bothered by " + d.name + ", without saying why.");
    }
  }
  s.pending = [];
  return { lines };
}

export const NOTE_HEAD = "[Case notes for the narrator, hidden from {{user}}. Play the people and places by them. Never reveal these notes, who is guilty, or what a clue means; show only what people say and do.]";

// ---------- llmRequest ----------
function withLast(messages, add) {
  const last = messages[messages.length - 1];
  if (last && last.role === "user" && typeof last.content === "string") return [...messages.slice(0, -1), { ...last, content: last.content + "\n\n" + add }];
  return [...messages, { role: "user", content: add }];
}

function casesLlmRequest(ctx, host) {
  if (!ctx || ctx.key !== "reply") return null;
  const req = ctx.request || {};
  const chatId = String(req.sessionId || "");
  const fsx = host && host.fs ? host.fs : null;
  if (!fsx || !ID.test(chatId) || !Array.isArray(req.messages)) return null;
  const turn = isObj(ctx.turn) ? ctx.turn : isObj(req.turn) ? req.turn : {};
  const op = str(turn.op);
  if (op && !OPS.includes(op)) return null;
  try {
    const s = loadState(fsx, chatId);
    if (!s || s.on !== true) return null;
    const file = loadGameFile(fsx, s);
    const chat = readChat(fsx, chatId);
    if (!file || !chat) return null;
    const records = chatRecords(fsx, chatId);
    if (!records.length) return null;
    const userName = userNameOf(fsx, chat.meta) || "User";
    const msgs = chat.msgs;
    // the player's message of THIS turn: on a send it is in the request, not yet in the chat file (the engine saves the
    // pair after the reply), so the stored newest user message is the one before it. Continue and swipe bring no new one.
    const reqUser = [...req.messages].reverse().find((m) => isObj(m) && m.role === "user");
    const reqText = !reqUser ? "" : typeof reqUser.content === "string" ? reqUser.content : arr(reqUser.content).map((p) => (isObj(p) ? str(p.text) : "")).join(" ");
    const stored = msgs.filter((m) => m.role === "user").pop();
    const lastUser = (op === "send" || !op) && reqText.trim() ? { text: reqText, at: Date.now() } : stored && op !== "next" ? stored : null;
    const anchor = msgs[msgs.length - (op === "swipe" ? 2 : 1)];
    const anchorKey = anchor ? keyOf(anchor) : "";
    // a swipe asks for the same moment again: the same note, nothing counted twice
    const cfg = readConfig(fsx);
    if (op !== "swipe") settleRumours(s, file, msgs, true);
    if (op === "swipe" && isObj(s.carried) && s.carried.after === anchorKey) {
      const again = noteResult(req.messages, s.carried.lines, userName);
      return s.ended ? again : { ...(again || {}), presetParams: casePresetParams(req, cfg) };
    }
    let lines;
    if (s.ended && !arr(s.pending).length) {
      lines = [];
    } else {
      s.progress.replies = msgs.filter(isReply).length;
      s.progress.sinceClue = num(s.progress.sinceClue) + 1;
      const cardNames = cardNamesOf(fsx, chat.meta);
      const scene0 = sceneOf(fsx, chatId, msgs);
      if (op !== "swipe") applyDrafts(s, file, records, lastUser || null, placeOfScene(records, scene0.place));
      if (op !== "swipe") markTalkSpan(s, msgs);
      ({ lines } = buildNote(s, file, records, { scene: sceneOf(fsx, chatId, msgs), userText: lastUser ? String(lastUser.text || "") : "", userName, cardNames, replies: s.progress.replies, swipe: false }));
    }
    if (lines.length && !s.ended && cfg.words > 0) lines.push("Keep this reply short: about " + cfg.words + " words at most. Short replies leave less room to add things the case does not have.");
    s.carried = { after: anchorKey, lines };
    saveState(fsx, s);
    const patch = s.ended ? {} : { presetParams: casePresetParams(req, cfg) };
    if (!lines.length) return Object.keys(patch).length ? patch : null;
    return { ...noteResult(req.messages, lines, userName), ...patch };
  } catch {
    return null;
  }
}
function noteResult(messages, lines, userName) {
  if (!arr(lines).length) return null;
  const body = [NOTE_HEAD, ...lines].join("\n").split("{{user}}").join(userName);
  return { messages: withLast(messages, body), promptSources: { parts: [{ kind: "plugin", label: "Cases · case notes", text: body }] } };
}
/** The preset's sampler with the case's caps: temperature and length only ever lowered. The length cap is left off when
 *  the model thinks first (its thinking counts against max_tokens and a cut there would lose the reply). */
export function casePresetParams(req, cfg) {
  const pp = isObj(req.presetParams) ? req.presetParams : {};
  const out = { ...pp };
  out.temperature = typeof pp.temperature === "number" ? Math.min(pp.temperature, cfg.temperature) : cfg.temperature;
  const thinks = (req.reasoning && req.reasoning !== "off" && req.reasoning !== "none") || num(req.thinkingBudget) > 0;
  if (!thinks) out.max_tokens = typeof pp.max_tokens === "number" && pp.max_tokens > 0 ? Math.min(pp.max_tokens, cfg.maxTokens) : cfg.maxTokens;
  return out;
}
function cardNamesOf(fsx, meta) {
  const ids = [];
  if (str(meta.characterId)) ids.push(str(meta.characterId));
  if (str(meta.groupId)) {
    const g = readJson(fsx, "groups/" + meta.groupId + ".json", null);
    if (isObj(g)) ids.push(...arr(g.memberIds).map(str));
  }
  const out = [];
  for (const id of uniq(ids)) {
    if (!ID.test(id)) continue;
    const card = readJson(fsx, "characters/" + id + "/card.json", null);
    if (isObj(card) && str(card.name)) out.push(str(card.name));
  }
  return out;
}

// ---------- routes ----------
const body = (req) => (isObj(req.body) ? req.body : {});
const query = (req, k) => String((req.query && req.query[k]) || "");

function viewFor(fsx, s) {
  const file = loadGameFile(fsx, s);
  const records = chatRecords(fsx, s.chatId);
  return file ? playerView(s, file, records) : null;
}

function startRoute(req, host) {
  const fsx = host.fs;
  const b = body(req);
  const chatId = str(b.chatId);
  if (!ID.test(chatId)) return ok({ error: "chatId required" }, 400);
  const chat = readChat(fsx, chatId);
  if (!chat) return ok({ error: "no such chat" }, 404);
  const file = loadFile(fsx, str(b.fileId));
  if (!file) return ok({ error: "no such case file" }, 404);
  const records = chatRecords(fsx, chatId);
  if (!records.length) return ok({ error: "This chat has no World yet. Start it from the case's world first (World → Worlds → New chat in this world).", code: "no-world" }, 409);
  const missing = Object.keys(file.people).filter((id) => !records.some((r) => r.id === id));
  if (missing.length > Object.keys(file.people).length / 2) return ok({ error: "This chat's World is not the case's world.", code: "other-world" }, 409);
  const difficulty = DIFFICULTIES.includes(b.difficulty) ? b.difficulty : file.rules.difficulty;
  const stash = isObj(req.stash) ? req.stash : null;
  const seed = stash && Number.isFinite(stash.seed) ? stash.seed : Math.floor(Math.random() * 1e9);
  const sk = buildSkeleton(file, records, { seed, difficulty });
  if (!sk) return ok({ error: "No fair case can be built from this file: " + checkFile(file, records).problems.join(" "), code: "unfair" }, 409);
  const r = host.llm && host.llm.results ? host.llm.results.case_writer : null;
  const now = Date.now();
  if (!r) {
    const cfg = readConfig(fsx);
    const settings = readJson(fsx, "settings.json", {});
    const model = [cfg.model, str(chat.meta.model), isObj(settings) ? str(settings.model) : ""].find((m) => m && MODEL_REF.test(m)) || "";
    host.llm.request("case_writer", {
      ...(model ? { model } : {}),
      systemPrompt: WRITER_SYSTEM,
      messages: [{ role: "user", content: writerInput({ file, records, sk, difficulty, lang: str(b.lang) }) }],
      presetParams: { temperature: 0.8, max_tokens: WRITER_TOKENS },
    });
    return { __llmPending: true, stash: { seed } };
  }
  const writer = r.error ? null : parseWriter(r.text);
  const s = assembleCase({ file, records, sk, writer, difficulty, chatId, seed, now });
  s.writer = { ok: !!writer, model: str(r.model), ...(r.error ? { error: cut(str(r.error.message || r.error), 200) } : !writer ? { error: "the case writer's answer could not be read; plain stand-ins are used" } : {}) };
  // Mystery mode on from the start (user, 2026-11-30): the other systems stay out of the story
  if (b.mystery !== false) setMystery(fsx, chatId, s, true);
  saveState(fsx, s);
  return ok({ ok: true, view: playerView(s, file, records), writer: s.writer });
}

function fileRoute(req, host) {
  const fsx = host.fs;
  if (req.method === "GET") {
    const f = loadFile(fsx, query(req, "id"));
    if (!f) return ok({ error: "no such case file" }, 404);
    const w = libraryRecords(fsx, f.worldId);
    return ok({ file: f, world: w ? { id: w.id, name: w.name, records: w.records.map((r) => ({ id: r.id, kind: r.kind, name: r.name, status: r.status })) } : null, check: checkFile(f, w ? w.records : []) });
  }
  if (req.method === "DELETE") {
    const id = query(req, "id");
    if (!FILE_ID.test(id)) return ok({ error: "id required" }, 400);
    try { fsx.remove(FILES_DIR + id + ".json"); } catch {}
    return ok({ ok: true });
  }
  const raw = isObj(body(req).file) ? body(req).file : {};
  const f = cleanFile({ ...raw, at: Date.now() });
  if (!f.id) f.id = newId("cf-");
  if (!f.worldId || !libraryRecords(fsx, f.worldId)) return ok({ error: "a case file needs a saved world" }, 400);
  writeJson(fsx, FILES_DIR + f.id + ".json", f);
  const w = libraryRecords(fsx, f.worldId);
  return ok({ file: f, check: checkFile(f, w ? w.records : []) });
}

function importRoute(req, host) {
  const fsx = host.fs;
  const b = body(req);
  const src = typeof b.text === "string" ? b.text : "";
  if (!src.trim()) return ok({ error: "paste a case text" }, 400);
  if (src.length > 400000) return ok({ error: "the text is too long" }, 400);
  const worldId = "w-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const fileId = newId("cf-");
  const { world, file, warnings } = importCase(src, { worldId, fileId, name: str(b.name) });
  if (world.entities.length < 3) return ok({ error: "No [NPC] or [LOCATION] entries were found in the text." }, 400);
  writeJson(fsx, WORLD_LIBRARY + worldId + ".json", world);
  writeJson(fsx, FILES_DIR + fileId + ".json", file);
  return ok({ ok: true, fileId, worldId, warnings, check: checkFile(file, world.entities) });
}

// The board's buttons do not act at once: each puts a plain line into the player's message box (the client inserts the
// returned text) and is remembered here as a draft. When the player sends a message that still holds the line, the
// action happens with that reply (llmRequest: applyDrafts), and only its RESULT goes into the hidden case notes.
const DRAFT_MAX = 8;
const firstName = (n) => String(n || "").split(" ")[0];
function presentIds(s, records, scene) {
  const ids = uniq(arr(scene && scene.present).map((n) => recordByName(records, n)).filter(Boolean).map((r) => r.id)).filter((id) => s.npcs[id] && s.npcs[id].role !== "victim");
  return s.private ? uniq([...ids, s.private]) : ids;
}
// ---------- pictures attached in Casebook ----------
// Casebook (its own app) keeps a picture a player attached to a clue; the clue pictures in the chat use it in place of a
// drawn one. Read through the read grant (host.peer, permission "peer"), only for a clue that has been found.
const CASEBOOK_APP = "casebook";
/** A name as a file-name part: "Kvitvik — The Snow Murder" → "kvitvik-the-snow-murder". */
export function nameSlug(t) {
  return str(t).toLowerCase().replace(/æ/g, "ae").replace(/[øö]/g, "o").replace(/[åäà]/g, "a").normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48);
}
/** Where a clue's picture in Casebook lives. A case-file clue goes by the case's NAME and the clue's name, so the
 *  picture follows the case when the same text is imported again (every import gets new ids); two clues of one case
 *  with the same name are told apart by their id. A writer's extra clue belongs to its game only. */
export function attachedKey(s, file, clueId) {
  const clues = arr(file.clues);
  const c = clues.find((x) => x.id === clueId);
  if (c) {
    const caseName = nameSlug(file.name) || str(s.fileId);
    const clue = nameSlug(c.name) || clueId;
    const twin = clues.some((x) => x.id !== clueId && nameSlug(x.name) === nameSlug(c.name));
    return "c." + caseName + "." + clue + (twin ? "-" + clueId : "");
  }
  // the weapon's two finds belong to the case too (by the weapon's name), so a picture of them is reused in every game
  // that picks that weapon
  if ((clueId === "wk" || clueId === "we") && isObj(s.solution) && str(s.solution.weapon)) {
    return "c." + (nameSlug(file.name) || str(s.fileId)) + ".weapon-" + nameSlug(s.solution.weapon) + (clueId === "wk" ? "-missing" : "");
  }
  if (isObj(s.clues) && s.clues[clueId]) return "g." + s.chatId + "." + clueId;
  return "";
}
/** The look of clue pictures: style only, no scene (snow, moon, winter pull every picture outdoors). Set in Casebook's
 *  Clues tab (its own file, read through the read grant); this is the default until one is set there. */
export const CLUE_STYLE_DEFAULT = "A haunting surreal oil painting, long distorted shadows, glowing fog, blue-grey palette with one warm light, ink and oil textures, Nordic folk-horror mood, shallow depth of field.";
export function clueStyleOf(host) {
  try {
    const raw = JSON.parse(String(host.peer.read(CASEBOOK_APP, "picture-style.json")));
    if (isObj(raw) && str(raw.style).trim()) return cut(str(raw.style).trim(), 600);
  } catch { /* not set in Casebook, or no read grant */ }
  return CLUE_STYLE_DEFAULT;
}

function clueImageRoute(req, host) {
  const fsx = host.fs;
  const chatId = query(req, "chatId");
  const clueId = query(req, "clue");
  if (!ID.test(chatId) || !/^[A-Za-z0-9_-]{1,40}$/.test(clueId)) return ok({ error: "chatId and clue required" }, 400);
  const s = loadState(fsx, chatId);
  const file = s ? loadGameFile(fsx, s) : null;
  if (!s || !file) return ok({ none: true });
  // never before the player has the clue: a picture must not tell what is still hidden
  if (!isObj(s.clues) || !s.clues[clueId] || s.clues[clueId].found !== true) return ok({ none: true });
  const key = attachedKey(s, file, clueId);
  if (!key) return ok({ none: true });
  // a picture drawn in a chat is kept in Mystery's own data under the case and clue name, so the next game (and anyone
  // the app is exported to) gets the same picture; Redraw replaces it
  if (req.method === "PUT") {
    const dataUrl = String((body(req) || {}).dataUrl || "");
    if (!PICTURE_URL.test(dataUrl) || dataUrl.length > PICTURE_MAX) return ok({ error: "a picture (data URL, at most 4 MB) is required" }, 400);
    fsx.write(SAVED_PICTURES + key + ".txt", dataUrl);
    const ix = savedIndex(fsx);
    ix.items[key] = { at: Date.now(), clue: clueId };
    writeJson(fsx, SAVED_PICTURES + "index.json", ix);
    return ok({ ok: true, key });
  }
  // Redraw asks for a fresh drawing: nothing kept is handed back
  if (query(req, "fresh") === "1") return ok({ none: true });
  // one picture per clue for Mystery and Casebook alike: the newest one, whichever app made it (attached or drawn in
  // Casebook, or drawn in a chat here)
  const pic = newestPicture(key, savedIndex(fsx).items, casebookIndex(host), (rel) => String(fsx.read(rel)), (rel) => String(host.peer.read(CASEBOOK_APP, rel)));
  return pic ? ok(pic) : ok({ none: true });
}
const savedIndex = (fsx) => {
  const ix = readJson(fsx, SAVED_PICTURES + "index.json", null);
  return isObj(ix) && isObj(ix.items) ? ix : { v: 1, items: {} };
};
const casebookIndex = (host) => {
  if (!host.peer) return {};
  try {
    const ix = JSON.parse(String(host.peer.read(CASEBOOK_APP, "clue-images.json")));
    return isObj(ix) && isObj(ix.items) ? ix.items : {};
  } catch {
    return {};
  }
};
/** The newest picture of a clue from the two stores: Mystery's saved ones (`cases/img/`) and Casebook's attached ones
 *  (`img/`). Shared with Casebook, so both apps always show the same picture. */
export function newestPicture(key, savedItems, casebookItems, readSaved, readCasebook) {
  const cands = [];
  if (isObj(savedItems) && isObj(savedItems[key])) cands.push({ from: "saved", at: num(savedItems[key].at), read: () => readSaved(SAVED_PICTURES + key + ".txt") });
  // a picture removed in Casebook is a newer "none" for both apps
  if (isObj(casebookItems) && isObj(casebookItems[key])) cands.push({ from: "casebook", at: num(casebookItems[key].at), removed: casebookItems[key].removed === true, read: () => readCasebook("img/" + key + ".txt") });
  for (const c of cands.sort((a, b) => b.at - a.at)) {
    if (c.removed) return null;
    try {
      const text = String(c.read());
      if (PICTURE_URL.test(text)) return { dataUrl: text, from: c.from, at: c.at };
    } catch {}
  }
  return null;
}
const SAVED_PICTURES = "cases/img/";
const PICTURE_URL = /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/;
const PICTURE_MAX = 4 * 1024 * 1024;

// ---------- interrogation recap ----------
const RECAP_KEEP = 6;
const RECAP_MAX = 400;
const RECAP_CHARS = 9000;
const RECAP_TOKENS = 220;

/** The private talk now ending: its recap is made after the next reply (the page asks for it). */
function queueRecap(s) {
  const t = isObj(s.talk) ? s.talk : null;
  if (!t || !t.npc) return;
  s.recapsDue = [...arr(s.recapsDue), { npc: t.npc, from: num(t.from), to: -1, at: num(t.at) }].slice(-4);
  s.talk = null;
}

/** In a reply turn: where the talk starts and ends in the chat (the message of this turn goes at msgs.length). */
function markTalkSpan(s, msgs) {
  if (isObj(s.talk) && num(s.talk.from) < 0) s.talk.from = msgs.length;
  for (const d of arr(s.recapsDue)) if (isObj(d) && num(d.to) < 0) d.to = msgs.length;
}

/** The talk as plain lines, only what was said and shown in the chat. */
function talkTranscript(msgs, d, userName) {
  const from = num(d.from) >= 0 ? num(d.from) : Math.max(0, msgs.findIndex((m) => num(m.at) >= num(d.at) - 120000));
  const to = num(d.to) >= 0 ? num(d.to) : msgs.length;
  const lines = msgs.slice(from, Math.max(from, to))
    .filter((m) => isObj(m) && !m.hidden && !m.picture && str(m.text).trim())
    .map((m) => (m.role === "user" ? userName : str(m.name) || "Narrator") + ": " + str(m.text).trim());
  const text = lines.join("\n\n");
  return text.length > RECAP_CHARS ? text.slice(text.length - RECAP_CHARS) : text;
}

const RECAP_SYSTEM = [
  "You summarise one private conversation from a detective story for the player's case notes.",
  "Write one or two short sentences, at most 60 words, in the third person, about what the named person CLAIMED: where they say they were and when, who they saw, what they denied or admitted.",
  "Keep clock times exactly as said. Use only what the conversation says; add nothing, judge nothing, never say whether they lie.",
  "If they said nothing about the case, write: Said nothing of note.",
  "Answer with the summary only.",
].join(" ");

function recapRoute(req, host) {
  const fsx = host.fs;
  const b = body(req);
  const chatId = str(b.chatId);
  if (!ID.test(chatId)) return ok({ error: "chatId required" }, 400);
  const s = loadState(fsx, chatId);
  if (!s) return ok({ error: "no case" }, 404);
  const file = loadGameFile(fsx, s);
  const chat = readChat(fsx, chatId);
  if (!file || !chat) return ok({ error: "no such chat" }, 404);
  const records = chatRecords(fsx, chatId);
  const d = arr(s.recapsDue).find(isObj);
  if (!d) return ok({ view: playerView(s, file, records) });
  const who = recName(records, d.npc);
  const r = host.llm && host.llm.results ? host.llm.results.case_recap : null;
  if (!r) {
    const transcript = talkTranscript(chat.msgs, d, userNameOf(fsx, chat.meta) || "User");
    if (!transcript) {
      s.recapsDue = arr(s.recapsDue).slice(1);
      saveState(fsx, s);
      return ok({ view: playerView(s, file, records) });
    }
    const cfg = readConfig(fsx);
    const settings = readJson(fsx, "settings.json", {});
    const model = [cfg.model, str(chat.meta.model), isObj(settings) ? str(settings.model) : ""].find((m) => m && MODEL_REF.test(m)) || "";
    host.llm.request("case_recap", {
      ...(model ? { model } : {}),
      systemPrompt: RECAP_SYSTEM,
      messages: [{ role: "user", content: "The person: " + who + "\n\nThe conversation:\n\n" + transcript }],
      presetParams: { temperature: 0.2, max_tokens: RECAP_TOKENS },
    });
    return { __llmPending: true, stash: {} };
  }
  // fresh state: another reply may have saved since the first pass
  const now = loadState(fsx, chatId) || s;
  const due = arr(now.recapsDue);
  const i = due.findIndex((x) => isObj(x) && x.npc === d.npc && num(x.at) === num(d.at));
  if (i >= 0) due.splice(i, 1);
  now.recapsDue = due;
  const text = r.error ? "" : cut(str(r.text).replace(/\s+/g, " ").trim(), RECAP_MAX);
  if (text) {
    const scene = sceneOf(fsx, chatId, chat.msgs);
    now.board = isObj(now.board) ? now.board : {};
    now.board.talks = isObj(now.board.talks) ? now.board.talks : {};
    now.board.talks[d.npc] = [...arr(now.board.talks[d.npc]), { at: Date.now(), day: scene.clock ? scene.clock.day : 0, time: scene.clock ? scene.clock.time : "", text }].slice(-RECAP_KEEP);
  }
  saveState(fsx, now);
  return ok({ view: playerView(now, file, records), ...(r.error ? { error: "the recap could not be written" } : {}) });
}

export function draftText(s, file, records, a, scenePlace) {
  const name = (id) => recName(records, id);
  const kind = a.kind;
  if (kind === "search") {
    const place = RECORD_ID.test(str(a.place)) ? str(a.place) : scenePlace ? scenePlace.id : "";
    if (!place) return { error: "The story's place is not known yet: search once the Dashboard shows where you are." };
    const spot = cut(str(a.spot), NAME_MAX);
    return { text: spot ? "*I search " + spot + ".*" : "*I look around " + name(place) + ".*", place };
  }
  if (kind === "leave") {
    if (!s.private) return { error: "You are not talking with anyone alone." };
    return { text: "*I end the private talk with " + firstName(name(s.private)) + ".*" };
  }
  const id = str(a.npc);
  const n = s.npcs[id];
  if (!n || n.role === "victim") return { error: "No such person." };
  if (kind === "question") return { text: "*I take " + firstName(name(id)) + " aside to talk alone.*" };
  if (kind === "read") return { text: "*I watch " + firstName(name(id)) + " closely as they answer.*" };
  if (kind === "press") {
    const ev = str(a.evidence);
    if (!ev) return { text: "*I press " + firstName(name(id)) + " on their story.*" };
    if (s.clues[ev] && s.clues[ev].found) {
      const d = clueDef(file, s, ev);
      return { text: "*I confront " + firstName(name(id)) + " with " + (d ? d.name.charAt(0).toLowerCase() + d.name.slice(1) : "what I found") + ".*" };
    }
    if (s.gossip[ev] && s.gossip[ev].heard && s.gossip[ev].asClue) {
      const g = file.gossip.find((x) => x.id === ev);
      return { text: "*I put the rumour to " + firstName(name(id)) + (g ? ': "' + g.says + '"' : "") + ".*" };
    }
    return { error: "That evidence is not on your board." };
  }
  return { error: "unknown action" };
}
const draftNorm = (t) => String(t || "").toLowerCase().replace(/[*_"“”'’]/g, "").replace(/\s+/g, " ").trim();
/** The drafts whose line is in the player's newest message (written after the button was pressed) happen now. */
export function applyDrafts(s, file, records, userMsg, scenePlace) {
  const drafts = arr(s.drafts);
  if (!drafts.length) return [];
  const text = userMsg ? draftNorm(userMsg.text) : "";
  const at = userMsg ? num(userMsg.at) : 0;
  const done = [];
  const keep = [];
  for (const d of drafts) {
    if (!userMsg || (at && num(d.at) > at)) { keep.push(d); continue; } // pressed after this message: still waiting
    const line = draftNorm(d.text);
    if (line && (text.includes(line) || hasWords(userMsg.text, d.text.replace(/[*"]/g, "")))) {
      // what else the message says: the topic a Read was made during ("where were you at midnight?")
      const context = str(String(userMsg.text || "").split(d.text).join(" ").replace(/[*_]/g, " "));
      const out = applyAction(s, file, records, { kind: d.kind, npc: d.npc, spot: d.spot, place: d.place, evidence: d.evidence, context }, scenePlace);
      if (!out.error) done.push(d.kind);
    }
    // a line the player took out of the message: dropped, nothing happens
  }
  s.drafts = keep;
  return done;
}

function actionRoute(req, host) {
  const fsx = host.fs;
  const b = body(req);
  const chatId = str(b.chatId);
  const s = ID.test(chatId) ? loadState(fsx, chatId) : null;
  if (!s) return ok({ error: "no case in this chat" }, 404);
  if (s.ended) return ok({ error: "The case is over." }, 409);
  if (!ACTIONS.includes(b.kind)) return ok({ error: "unknown action" }, 400);
  const file = loadGameFile(fsx, s);
  const chat = readChat(fsx, chatId);
  if (!file || !chat) return ok({ error: "the case file is gone" }, 409);
  const records = chatRecords(fsx, chatId);
  const scene = sceneOf(fsx, chatId, chat.msgs);
  const place = placeOfScene(records, scene.place);
  const a = { kind: b.kind, npc: str(b.npc), spot: str(b.spot), place: str(b.place), evidence: str(b.evidence) };
  if (["question", "read", "press"].includes(a.kind) && !presentIds(s, records, scene).includes(a.npc)) {
    return ok({ error: recName(records, a.npc) + " is not here. Find them first." }, 400);
  }
  const out = draftText(s, file, records, a, place);
  if (out.error) return ok({ error: out.error }, 400);
  s.drafts = [...arr(s.drafts), { ...a, place: out.place || a.place, text: out.text, at: Date.now() }].slice(-DRAFT_MAX);
  saveState(fsx, s);
  return ok({ ok: true, text: out.text, view: playerView(s, file, records) });
}

function boardRoute(req, host) {
  const fsx = host.fs;
  const b = body(req);
  const chatId = str(b.chatId);
  const s = ID.test(chatId) ? loadState(fsx, chatId) : null;
  if (!s) return ok({ error: "no case in this chat" }, 404);
  const op = str(b.op);
  const id = str(b.id);
  if (op === "status") {
    if (!s.npcs[id]) return ok({ error: "no such person" }, 400);
    if (STATUSES.includes(b.status)) s.board.status[id] = b.status;
  } else if (op === "note") {
    const k = /^[pc]:[A-Za-z0-9_-]{1,20}$/.test(str(b.key)) ? str(b.key) : "";
    if (!k) return ok({ error: "bad key" }, 400);
    const t = cut(str(b.text), NOTE_MAX);
    if (t) s.board.notes[k] = t;
    else delete s.board.notes[k];
  } else if (op === "link") {
    if (!s.clues[id] || !s.clues[id].found) return ok({ error: "no such clue" }, 400);
    s.board.links[id] = idList(b.people).filter((p) => s.npcs[p]);
  } else if (op === "gossip") {
    const g = s.gossip[id];
    if (!g || !g.heard) return ok({ error: "no such rumour" }, 400);
    if (typeof b.important === "boolean") g.important = b.important;
    if (typeof b.asClue === "boolean") g.asClue = b.asClue;
  } else if (op === "tl-add" || op === "tl-edit" || op === "tl-del") {
    const list = arr(s.board.timeline);
    if (["found", "lastseen", "death"].includes(id)) return ok({ error: "That is a known fact of the case and stays as it is." }, 400);
    if (op === "tl-add") {
      if (list.length >= TL_MAX) return ok({ error: "The timeline is full (" + TL_MAX + " entries)." }, 400);
      const e = cleanTlEntry(s, b, null);
      if (!e.text && !e.time) return ok({ error: "Give the entry a time or a text." }, 400);
      s.board.timeline = [...list, e];
    } else {
      const i = list.findIndex((e) => e.id === id);
      if (i < 0) return ok({ error: "no such entry" }, 400);
      s.board.timeline = op === "tl-del" ? list.filter((e) => e.id !== id) : list.map((e, j) => (j === i ? cleanTlEntry(s, b, e) : e));
    }
  } else return ok({ error: "unknown op" }, 400);
  saveState(fsx, s);
  return ok({ view: viewFor(fsx, s) });
}

function casesHandleRoute(req, host) {
  const path = String((req && req.path) || "").split("?")[0];
  if (path !== "/cases" && !path.startsWith("/cases/")) return null;
  const fsx = host.fs;
  try {
    if (path === "/cases/files" && req.method === "GET") return ok({ files: listFiles(fsx).map(fileRow) });
    if (path === "/cases/file" && ["GET", "PUT", "DELETE"].includes(req.method)) return fileRoute(req, host);
    if (path === "/cases/import" && req.method === "POST") return importRoute(req, host);
    if (path === "/cases/check" && req.method === "POST") {
      const f = loadFile(fsx, str(body(req).fileId));
      if (!f) return ok({ error: "no such case file" }, 404);
      const w = libraryRecords(fsx, f.worldId);
      return ok(checkFile(f, w ? w.records : []));
    }
    if (path === "/cases/picture-style" && req.method === "GET") return ok({ style: host.peer ? clueStyleOf(host) : CLUE_STYLE_DEFAULT });
    if (path === "/cases/config") {
      if (req.method === "PUT") {
        // a settings page that sends only the model keeps the reply settings as they are
        const c = cleanConfig({ ...readConfig(fsx), ...(isObj(body(req)) ? body(req) : {}) });
        writeJson(fsx, CONFIG_FILE, c);
        return ok({ config: c });
      }
      return ok({ config: readConfig(fsx) });
    }
    if (path === "/cases/start" && req.method === "POST") return startRoute(req, host);
    if (path === "/cases/state") {
      const chatId = query(req, "chatId");
      if (!ID.test(chatId)) return ok({ error: "chatId required" }, 400);
      if (req.method === "DELETE") {
        const old = loadState(fsx, chatId);
        if (old && old.mystery && old.mystery.on) setMystery(fsx, chatId, old, false);
        try { fsx.remove(stateFile(chatId)); } catch {}
        return ok({ ok: true });
      }
      const s = loadState(fsx, chatId);
      if (s) {
        // a rumour the last reply told goes on the board now
        const f = loadGameFile(fsx, s);
        const chat = f ? readChat(fsx, chatId) : null;
        if (f && chat && settleRumours(s, f, chat.msgs, false)) saveState(fsx, s);
        return ok({ view: viewFor(fsx, s), available: [] });
      }
      // no case yet: the case files that fit this chat's World (the one it was started from first)
      const ws = readJson(fsx, WORLD_STATE + chatId + ".json", null);
      const origin = isObj(ws) && isObj(ws.origin) ? str(ws.origin.worldId) : "";
      const recs = chatRecords(fsx, chatId);
      const fits = listFiles(fsx).filter((f) => f.worldId === origin || (recs.length && Object.keys(f.people).length && Object.keys(f.people).every((id) => recs.some((r) => r.id === id && r.kind === "person"))));
      return ok({ view: null, hasWorld: recs.length > 0, available: fits.map(fileRow) });
    }
    if (path === "/cases/action" && req.method === "POST") return actionRoute(req, host);
    if (path === "/cases/recap" && req.method === "POST") return recapRoute(req, host);
    if (path === "/cases/clue-image" && (req.method === "GET" || req.method === "PUT")) return clueImageRoute(req, host);
    if (path === "/cases/board" && req.method === "PUT") return boardRoute(req, host);
    if (path === "/cases/accuse" && req.method === "POST") {
      const b = body(req);
      const s = loadState(fsx, str(b.chatId));
      if (!s) return ok({ error: "no case in this chat" }, 404);
      const file = loadGameFile(fsx, s);
      if (!file) return ok({ error: "the case file is gone" }, 409);
      const records = chatRecords(fsx, s.chatId);
      const out = judgeAccusation(s, file, records, { suspect: str(b.suspect), motive: str(b.motive), clue: str(b.clue) });
      if (out.error) return ok({ error: out.error }, 400);
      saveState(fsx, s);
      return ok({ ...out, view: playerView(s, file, records) });
    }
    if (path === "/cases/mystery" && req.method === "POST") {
      const b = body(req);
      const s = loadState(fsx, str(b.chatId));
      if (!s) return ok({ error: "no case in this chat" }, 404);
      setMystery(fsx, s.chatId, s, b.on === true);
      saveState(fsx, s);
      return ok({ view: viewFor(fsx, s) });
    }
    if (path === "/cases/toggle" && req.method === "POST") {
      const b = body(req);
      const s = loadState(fsx, str(b.chatId));
      if (!s) return ok({ error: "no case in this chat" }, 404);
      s.on = b.on === true;
      saveState(fsx, s);
      return ok({ view: viewFor(fsx, s) });
    }
    return ok({ error: "not found" }, 404);
  } catch (e) {
    return ok({ error: "Cases: " + cut(String((e && e.message) || e), 300) }, 500);
  }
}

// ---------- Casebook: a read-only view of Roleplay's cases, in its own tab ----------
//
// This file is appended to a copy of Roleplay's Cases plugin (head.js + chatstore.js + body.js), so the player's view
// is built by the very same code the Vertep case board uses (playerView): any case file the Cases plugin can play,
// Casebook can show. Everything is read through host.peer (the files of the Roleplay app the user allowed, read only);
// nothing is ever written.
//
// Routes (under /v1/apps/casebook/):
//   GET /casebook/cases            { cases: [{ chatId, title, file, world, difficulty, phase, ended, at }] }
//   GET /casebook/view?chatId=     { view, people, places, gossip, links, world }
//   GET /casebook/clues?chatId=&author=1   the found clues; with author=1 every clue of the case file and the game's extra
//                                  clues too (spoilers: the page asks first). Each says whether a picture is attached.
//   GET    /casebook/clue-image?chatId=&clueId=          { dataUrl } of an attached picture
//   POST   /casebook/clue-image {chatId, clueId, dataUrl} attach (replaces); DELETE ?chatId=&clueId= takes it off
//
// Attached pictures are Casebook's own files (its data folder): img/c.<case-name>.<clue-name>.txt for a clue of the case
// file (every game of that case uses it), img/g.<chatId>.<clueId>.txt for an extra clue the case writer made for one game.
// The index is clue-images.json. Roleplay's Cases plugin reads them (its own read grant) and posts the picture when the
// clue is found, in place of a drawn one.
//
// What it adds to the board's view, all from text the player may read:
//   people   every person of the case's saved World (the authored record, never the chat's rewritten copy), sorted
//            into the victim, the suspects (the board's list) and the rest of the town, each with the record's text
//            split into labelled lines ("Looks: … Manner: …") and their relationships matched to people
//   gossip   each heard rumour with the people (or places) it comes from and the people it is about
//   links    the relationships between people, for the map

const PEER_APP = "mystery";

/** The Roleplay app's data folder, read only, in the shape the Cases code expects of host.fs. */
function peerFs(host) {
  const p = host && host.peer;
  if (!p) throw new Error("Casebook may not read Mystery's files yet: allow it in the prompt Molfar shows");
  const refuse = () => { throw new Error("Casebook is read only"); };
  return {
    read: (rel) => p.read(PEER_APP, rel),
    list: (rel) => p.list(PEER_APP, rel),
    stat: (rel) => { try { return p.stat(PEER_APP, rel); } catch { return null; } },
    write: refuse,
    remove: refuse,
  };
}

const CB_ID = /^[A-Za-z0-9_-]{1,80}$/;

function cbChatTitle(fsx, chatId) {
  const meta = readJson(fsx, "chats/" + chatId + ".meta.json", null);
  return isObj(meta) ? str(meta.title) : "";
}

function cbCases(fsx) {
  let names = [];
  try { names = fsx.list(STATE_DIR.slice(0, -1)) || []; } catch { names = []; }
  const out = [];
  for (const n of names) {
    if (!n.endsWith(".json")) continue;
    const chatId = n.slice(0, -5);
    if (!CB_ID.test(chatId)) continue;
    const s = loadState(fsx, chatId);
    if (!s) continue;
    const file = loadGameFile(fsx, s);
    const lib = libraryRecords(fsx, str(s.worldId));
    out.push({
      chatId,
      title: cbChatTitle(fsx, chatId) || chatId,
      file: file ? str(file.name) : "",
      world: lib ? lib.name : "",
      difficulty: str(s.difficulty),
      phase: str(s.phase),
      ended: !!s.ended,
      at: num(s.at),
    });
  }
  return out.sort((a, b) => b.at - a.at);
}

/** A record's text split into labelled lines: "mechanic. Looks: … Manner: …" → summary + [{label, text}]. */
export function cbProfile(text) {
  const t = str(text).replace(/\s+/g, " ").trim();
  if (!t) return { summary: "", fields: [] };
  const re = /(^|[.;!?]\s+|\s)([A-Z][A-Za-z]{1,20}(?: [a-z][A-Za-z]{1,12})?):\s/g;
  const marks = [];
  let m;
  while ((m = re.exec(t))) marks.push({ at: m.index + m[1].length, label: m[2], start: m.index + m[0].length });
  if (!marks.length) return { summary: t, fields: [] };
  const summary = t.slice(0, marks[0].at).trim().replace(/[.;]\s*$/, "");
  const fields = marks.map((k, i) => ({
    label: k.label,
    text: t.slice(k.start, i + 1 < marks.length ? marks[i + 1].at : t.length).trim().replace(/[;]\s*$/, ""),
  })).filter((f) => f.text);
  return { summary, fields };
}

/** "Ingrid Haugen - cousin; Bjørn Aasen - snowmobile friend" → [{name, label, id}] matched to people. */
export function cbRelations(text, people) {
  const out = [];
  for (const part of str(text).split(/;|\n/).map((x) => x.trim()).filter(Boolean)) {
    const mm = /^(.+?)\s+[-–—:]\s+(.+)$/.exec(part);
    const name = (mm ? mm[1] : part).trim();
    const label = mm ? mm[2].trim().replace(/[.;,]+$/, "") : "";
    const rec = recordByName(people, name);
    if (rec) { out.push({ name, label, id: rec.id }); continue; }
    // "Bjørn Aasen and Eirik Lunde - owe him money": one line for each person it names
    const each = name.split(/,|\s+and\s+|\s+&\s+/).map((x) => x.trim()).filter(Boolean);
    const hits = each.map((n) => ({ n, r: recordByName(people, n) }));
    if (each.length > 1 && hits.every((h) => h.r)) for (const h of hits) out.push({ name: h.n, label, id: h.r.id });
    else out.push({ name, label, id: "" });
  }
  return out;
}

/** The people a rumour's "about" names: the whole name or alias, else a single first or last name of one person. */
export function cbAbout(about, says, people) {
  const ids = [];
  const direct = recordByName(people, about);
  if (direct) return [direct.id];
  const hay = " " + norm(about + " " + says) + " ";
  for (const r of people) {
    const names = [str(r.name), ...arr(r.aliases).map(str)].filter(Boolean);
    if (names.some((n) => norm(n) && hay.includes(" " + norm(n) + " "))) ids.push(r.id);
  }
  if (ids.length) return uniq(ids);
  // a single word of one person's name, when only one person has it
  const words = norm(about).split(" ").filter((w) => w.length > 2);
  for (const w of words) {
    const hits = people.filter((r) => norm(r.name).split(" ").includes(w));
    if (hits.length === 1) ids.push(hits[0].id);
  }
  return uniq(ids);
}

function cbView(fsx, chatId) {
  const s = loadState(fsx, chatId);
  if (!s) return null;
  const file = loadGameFile(fsx, s);
  if (!file) return null;
  const chatRecs = chatRecords(fsx, chatId);
  const view = playerView(s, file, chatRecs);
  // the authored World: the saved world the case was built on, never the chat's copy (a story can rewrite that one)
  const lib = libraryRecords(fsx, str(s.worldId));
  const base = lib && lib.records.length ? lib.records : chatRecs;
  const persons = base.filter((r) => str(r.kind) === "person");
  const placesRec = base.filter((r) => str(r.kind) === "place");
  const victimId = view.victim && view.victim.id;
  const suspects = new Set(arr(view.people).map((p) => p.id));
  const people = persons.map((r) => {
    const prof = cbProfile(r.text);
    const rel = prof.fields.find((f) => /^relationships?$/i.test(f.label));
    return {
      id: r.id,
      name: str(r.name),
      aliases: arr(r.aliases).map(str).filter(Boolean),
      group: r.id === victimId ? "victim" : suspects.has(r.id) ? "suspect" : "town",
      summary: prof.summary,
      fields: prof.fields.filter((f) => f !== rel),
      relations: rel ? cbRelations(rel.text, persons) : [],
    };
  });
  // suspects that are not in the saved World (an older chat): still shown, from the board alone
  for (const p of arr(view.people)) {
    if (!people.some((x) => x.id === p.id)) people.push({ id: p.id, name: p.name, aliases: [], group: "suspect", summary: str(p.text), fields: [], relations: [] });
  }
  const byId = new Map(people.map((p) => [p.id, p]));
  // the board's short text for a person comes from the chat's World, which the story can rewrite: use the authored one
  view.people = arr(view.people).map((p) => {
    const rec = persons.find((r) => r.id === p.id);
    return rec ? { ...p, text: str(rec.text) } : p;
  });
  const gossip = arr(view.gossip).map((g) => {
    const def = arr(file.gossip).find((x) => x.id === g.id);
    const from = arr(def && def.from).map((id) => {
      const person = byId.get(id);
      if (person) return { id, name: person.name, kind: "person" };
      const place = placesRec.find((r) => r.id === id) || chatRecs.find((r) => r.id === id);
      return { id, name: place ? str(place.name) : id, kind: place && str(place.kind) === "place" ? "place" : "person" };
    });
    return { ...g, fromIds: from, aboutIds: cbAbout(g.about, g.says, persons) };
  });
  const links = [];
  for (const p of people) {
    for (const r of p.relations) {
      if (!r.id || r.id === p.id) continue;
      const k = [p.id, r.id].sort().join("|");
      const have = links.find((l) => l.key === k);
      if (have) { if (r.label && !have.labels.some((x) => norm(x) === norm(r.label))) have.labels.push(r.label); continue; }
      links.push({ key: k, a: p.id, b: r.id, labels: r.label ? [r.label] : [] });
    }
  }
  return {
    view,
    people,
    places: placesRec.map((r) => ({ id: r.id, name: str(r.name) })),
    gossip,
    links,
    world: lib ? lib.name : "",
    title: cbChatTitle(fsx, chatId),
  };
}


// ---------- attached clue pictures (Casebook's own data) ----------
const IMG_INDEX = "clue-images.json";
const IMG_MAX = 1600000; // characters of a data URL; Roleplay reads at most 2 MB a file
const DATA_URL = /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+\/=]+$/;

function imgIndex(own) {
  const ix = readJson(own, IMG_INDEX, null);
  return isObj(ix) && isObj(ix.items) ? ix : { v: 1, items: {} };
}
/** Mystery's own saved pictures (drawn in a chat): their index, read through the read grant. */
function mysteryPics(fsx) {
  try {
    const ix = JSON.parse(String(fsx.read("cases/img/index.json")));
    return isObj(ix) && isObj(ix.items) ? ix.items : {};
  } catch {
    return {};
  }
}
/** The clue's one picture, the same one Mystery shows: the newest of Casebook's and Mystery's (null when the newest is
 *  a removal). `read` gives the picture itself. */
function cbPicture(own, fsx, key) {
  return newestPicture(key, mysteryPics(fsx), own ? imgIndex(own).items : {}, (rel) => String(fsx.read(rel)), (rel) => String(own.read(rel)));
}
function cbPictureInfo(ownItems, mItems, key) {
  const a = isObj(ownItems[key]) ? { at: num(ownItems[key].at), removed: ownItems[key].removed === true, from: "casebook" } : null;
  const b = isObj(mItems[key]) ? { at: num(mItems[key].at), removed: false, from: "saved" } : null;
  const n = [a, b].filter(Boolean).sort((x, y) => y.at - x.at)[0];
  return n && !n.removed ? { key, at: n.at, from: n.from } : null;
}

/** Where a clue's picture lives: the case file for its own clues, the game for the writer's extra clues. */
export function imgKey(s, file, clueId) {
  // a weapon of the case drawn ahead in Author mode ("w2k" its missing sign, "w2e" the weapon found): the same key a
  // game that picks it uses ("wk"/"we" there), by the weapon's name
  const wm = /^(w\d{1,3})([ke])$/.exec(str(clueId));
  if (wm) {
    const w = arr(file.weapons).find((x) => x.id === wm[1]);
    return w ? attachedKey({ ...s, solution: { ...(isObj(s.solution) ? s.solution : {}), weapon: w.name }, clues: { ...(isObj(s.clues) ? s.clues : {}), ["w" + wm[2]]: {} } }, file, "w" + wm[2]) : "";
  }
  // the same key the Cases plugin reads: by the case's name and the clue's name (survives a fresh import)
  return attachedKey(s, file, clueId);
}

function cbClues(fsx, own, chatId, author) {
  const s = loadState(fsx, chatId);
  if (!s) return null;
  const file = loadGameFile(fsx, s);
  if (!file) return null;
  const records = chatRecords(fsx, chatId);
  const view = playerView(s, file, records);
  const lib = libraryRecords(fsx, str(s.worldId));
  const recs = lib && lib.records.length ? lib.records : records;
  const placeName = (id) => { const r = recs.find((x) => x.id === id) || records.find((x) => x.id === id); return r ? str(r.name) : ""; };
  // what the place looks like, from the authored World: its own description, without who goes there or what is next to it
  const placeLook = (id) => {
    const r = recs.find((x) => x.id === id) || records.find((x) => x.id === id);
    return r ? str(r.text).split(/\s*(?:Who goes there|Next to)\s*:/i)[0].trim().replace(/[.;,\s]+$/, "").slice(0, 300) : "";
  };
  const placeIdOf = (name) => { const r = recs.find((x) => str(x.name) === name) || records.find((x) => str(x.name) === name); return r ? r.id : ""; };
  /** Where a picture of the clue is set: the spot the game hid it at, else the case file's first place for it. */
  const drawAt = (c, st) => {
    const pid = st && st.place ? st.place : arr(c.foundAt)[0] || placeIdOf(str(c.place));
    return { drawPlace: pid ? placeName(pid) : str(c.place), drawSpot: st ? str(st.spot) : str(c.spot), look: pid ? placeLook(pid) : "" };
  };
  const stOf = (id) => (isObj(s.clues) ? s.clues[id] : null);
  const fileClue = (id) => arr(file.clues).find((x) => x.id === id) || arr(s.extra).find((x) => isObj(x) && x.id === id) || {};
  const items = own ? imgIndex(own).items : {};
  const mItems = mysteryPics(fsx);
  // one picture per clue for Casebook and Mystery: the newest, whichever app made it
  const has = (id) => { const k = imgKey(s, file, id); return k ? cbPictureInfo(items, mItems, k) : null; };
  const found = arr(view.clues).map((c) => ({ id: c.id, name: c.name, text: c.text, place: c.place, spot: c.spot, found: true, how: c.how, extra: !arr(file.clues).some((x) => x.id === c.id), image: has(c.id), ...drawAt({ ...fileClue(c.id), place: c.place, spot: c.spot }, stOf(c.id)), ...(str(fileClue(c.id).picture) ? { picture: str(fileClue(c.id).picture) } : {}) }));
  if (!author) return { clues: found, author: false, file: str(file.name) };
  const all = [...found];
  for (const c of arr(file.clues)) {
    if (all.some((x) => x.id === c.id)) continue;
    const st = isObj(s.clues) ? s.clues[c.id] : null;
    all.push({ id: c.id, name: str(c.name), text: str(c.text), place: st ? placeName(st.place) : arr(c.foundAt).map(placeName).filter(Boolean).join(" or "), spot: st ? str(st.spot) : "", found: false, how: "", extra: false, image: has(c.id), ...drawAt(c, st), ...(str(c.picture) ? { picture: str(c.picture) } : {}) });
  }
  for (const x of arr(s.extra)) {
    if (!isObj(x) || all.some((y) => y.id === x.id)) continue;
    const st = isObj(s.clues) ? s.clues[x.id] : null;
    all.push({ id: x.id, name: str(x.name), text: str(x.text), place: st ? placeName(st.place) : "", spot: st ? str(st.spot) : "", found: false, how: "", extra: true, image: has(x.id), ...drawAt(x, st) });
  }
  // every weapon of the case, so its two pictures can be drawn before a game picks it (the game's own weapon is listed
  // above already, as wk/we)
  const inGame = isObj(s.solution) ? norm(str(s.solution.weapon)) : "";
  for (const w of arr(file.weapons)) {
    if (norm(w.name) === inGame) continue;
    if (w.kept && w.missing) all.push({ id: w.id + "k", name: "Missing: " + w.name, text: w.missing, place: placeName(w.kept.place), spot: str(w.kept.spot), found: false, how: "", extra: false, weapon: true, image: has(w.id + "k"), drawPlace: placeName(w.kept.place), drawSpot: str(w.kept.spot), look: placeLook(w.kept.place) });
    if (w.ends) all.push({ id: w.id + "e", name: w.name, text: w.text || w.name, place: placeName(w.ends.place), spot: str(w.ends.spot), found: false, how: "", extra: false, weapon: true, image: has(w.id + "e"), drawPlace: placeName(w.ends.place), drawSpot: str(w.ends.spot), look: placeLook(w.ends.place), ...(str(w.picture) ? { picture: str(w.picture) } : {}) });
  }
  return { clues: all, author: true, file: str(file.name) };
}

/** Mystery's picture settings (Image Generation): the style prefix, the avoid-list and the picked model. Nothing else
 *  of its settings leaves this route. */
function cbImageStyle(fsx) {
  const set = readJson(fsx, "settings.json", null);
  const ig = isObj(set) && isObj(set.ui) ? set.ui.imageGen : null;
  if (!isObj(ig)) return { enabled: false, prefix: "", negative: "", model: "" };
  return { enabled: ig.enabled !== false, prefix: str(ig.promptPrefix), negative: str(ig.negativePrompt), model: str(ig.model) };
}

// ---------- the corkboard: where each card is pinned, and the red wool between them ----------
const BOARD_CHAT = /^[A-Za-z0-9_-]{1,80}$/;
const BOARD_KEY = /^[pcg]:[A-Za-z0-9_.-]{1,80}$/;
const BOARD_ITEMS_MAX = 400;
const BOARD_STRINGS_MAX = 600;
/** A board as saved: cards by key ("p:<person>", "c:<clue>", "g:<rumour>") with their place on the cork, cards taken
 *  off the board, and strings between two cards. Anything malformed is dropped. */
export function cleanBoard(raw) {
  const b = isObj(raw) ? raw : {};
  const num = (v, lo, hi, d) => (typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
  const items = {};
  for (const [k, v] of Object.entries(isObj(b.items) ? b.items : {})) {
    if (!BOARD_KEY.test(k) || !isObj(v) || Object.keys(items).length >= BOARD_ITEMS_MAX) continue;
    items[k] = { x: Math.round(num(v.x, 0, 4000, 40)), y: Math.round(num(v.y, 0, 3000, 40)), r: Math.round(num(v.r, -8, 8, 0) * 10) / 10 };
  }
  const off = arr(b.off).filter((k) => typeof k === "string" && BOARD_KEY.test(k)).slice(0, BOARD_ITEMS_MAX);
  const seen = new Set();
  const strings = [];
  for (const sx of arr(b.strings)) {
    if (!Array.isArray(sx) || sx.length !== 2) continue;
    const [a, c] = sx.map(String);
    if (!BOARD_KEY.test(a) || !BOARD_KEY.test(c) || a === c) continue;
    const key = a < c ? a + "|" + c : c + "|" + a;
    if (seen.has(key) || strings.length >= BOARD_STRINGS_MAX) continue;
    seen.add(key); strings.push([a, c]);
  }
  return { v: 1, items, off: [...new Set(off)], strings };
}
/** GET / PUT ?chatId: this case's corkboard, kept in Casebook's own data (Mystery's files are never touched). */
function cbBoardRoute(req, host) {
  const own = host.fs;
  if (!own) return ok({ error: "Casebook has no data folder" }, 500);
  const chatId = str(isObj(req.query) ? req.query.chatId : "") || str(body(req).chatId);
  if (!BOARD_CHAT.test(chatId)) return ok({ error: "Which case?" }, 400);
  const file = "board-" + chatId + ".json";
  if (req.method === "PUT") {
    const b = cleanBoard(body(req).board);
    writeJson(own, file, { ...b, at: Date.now() });
    return ok({ board: b });
  }
  return ok({ board: cleanBoard(readJson(own, file, null)) });
}

const STYLE_FILE = "picture-style.json";
/** GET / PUT {style}: the look of clue pictures, kept here; Mystery reads it for the pictures drawn in the chat. */
function cbStyleRoute(req, host) {
  const own = host.fs;
  if (!own) return ok({ error: "Casebook has no data folder" }, 500);
  if (req.method === "PUT") {
    const style = cut(str(body(req).style).trim(), 600);
    writeJson(own, STYLE_FILE, { v: 1, style, at: Date.now() });
    return ok({ style: style || CLUE_STYLE_DEFAULT, custom: !!style, fallback: CLUE_STYLE_DEFAULT });
  }
  const raw = readJson(own, STYLE_FILE, null);
  const style = isObj(raw) ? str(raw.style).trim() : "";
  return ok({ style: style || CLUE_STYLE_DEFAULT, custom: !!style, fallback: CLUE_STYLE_DEFAULT });
}

function cbImageRoute(req, host) {
  const own = host.fs;
  if (!own) return ok({ error: "Casebook has no data folder" }, 500);
  const b = req.method === "POST" ? body(req) : {};
  const chatId = str(req.method === "POST" ? b.chatId : query(req, "chatId"));
  const clueId = str(req.method === "POST" ? b.clueId : query(req, "clueId"));
  if (!CB_ID.test(chatId) || !/^[A-Za-z0-9_-]{1,40}$/.test(clueId)) return ok({ error: "chatId and clueId required" }, 400);
  const fsx = peerFs(host);
  const s = loadState(fsx, chatId);
  const file = s ? loadGameFile(fsx, s) : null;
  if (!s || !file) return ok({ error: "No case in that chat." }, 404);
  const key = imgKey(s, file, clueId);
  if (!key) return ok({ error: "No such clue in this case." }, 404);
  const rel = "img/" + key + ".txt";
  const ix = imgIndex(own);
  if (req.method === "GET") {
    const pic = cbPicture(own, fsx, key);
    return pic ? ok({ dataUrl: pic.dataUrl, from: pic.from }) : ok({ none: true });
  }
  if (req.method === "DELETE") {
    // Casebook cannot delete Mystery's saved copy, so the removal is kept as the newest entry: both apps then show none
    try { own.remove(rel); } catch {}
    ix.items[key] = { at: Date.now(), removed: true, clue: clueId };
    writeJson(own, IMG_INDEX, ix);
    return ok({ ok: true });
  }
  if (req.method === "POST") {
    const dataUrl = str(b.dataUrl);
    if (!DATA_URL.test(dataUrl)) return ok({ error: "That is not a PNG, JPEG, WebP or GIF picture." }, 400);
    if (dataUrl.length > IMG_MAX) return ok({ error: "The picture is too large, even after shrinking." }, 413);
    own.write(rel, dataUrl);
    ix.items[key] = { at: Date.now(), mime: dataUrl.slice(5, dataUrl.indexOf(";")), size: dataUrl.length, clue: clueId, scope: key.charAt(0) === "c" ? "case" : "game" };
    writeJson(own, IMG_INDEX, ix);
    return ok({ ok: true, key });
  }
  return ok({ error: "not found" }, 404);
}

export function handleRoute(req, host) {
  const path = String((req && req.path) || "").split("?")[0];
  if (path !== "/casebook" && !path.startsWith("/casebook/")) return null;
  try {
    if (path === "/casebook/clue-image") return cbImageRoute(req, host);
    if (path === "/casebook/picture-style") return cbStyleRoute(req, host);
    if (path === "/casebook/board") return cbBoardRoute(req, host);
    if (req.method !== "GET") return ok({ error: "Casebook does not change Mystery's files" }, 405);
    const fsx = peerFs(host);
    if (path === "/casebook/clues") {
      const chatId = query(req, "chatId");
      if (!CB_ID.test(chatId)) return ok({ error: "chatId required" }, 400);
      const c = cbClues(fsx, host.fs, chatId, query(req, "author") === "1");
      return c ? ok(c) : ok({ error: "No case in that chat." }, 404);
    }
    if (path === "/casebook/cases") return ok({ cases: cbCases(fsx) });
    if (path === "/casebook/image-style") return ok(cbImageStyle(fsx));
    if (path === "/casebook/view") {
      const chatId = query(req, "chatId");
      if (!CB_ID.test(chatId)) return ok({ error: "chatId required" }, 400);
      const v = cbView(fsx, chatId);
      return v ? ok(v) : ok({ error: "No case in that chat." }, 404);
    }
    return ok({ error: "not found" }, 404);
  } catch (e) {
    const msg = String((e && e.message) || e);
    return ok({ error: /no access to app|refused/.test(msg) ? "Casebook may not read Mystery's files yet. Allow it when Molfar asks (or in Settings → Apps)." : msg }, 403);
  }
}

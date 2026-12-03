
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

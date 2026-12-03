import { test, expect } from "bun:test";
import fs from "node:fs";
import * as C from "../../../mystery/plugins/cases/plugin.js";
import * as B from "../../plugins/casebook/plugin.js";

const guide = fs.readFileSync(new URL("../../../mystery/dev/cases/test/guide.md", import.meta.url), "utf8");
const kv = fs.readFileSync(new URL("../../../mystery/dev/cases/test/kvitvik.md", import.meta.url), "utf8");
const harrow = guide.slice(guide.indexOf("[WORLD: Harrowmere]"));
const ALLOW: string[] = JSON.parse(require("fs").readFileSync(__dirname + "/../../manifest.json", "utf8")).reads[0].paths;
const seg = (s: string) => new RegExp("^" + s.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$");
const declared = (rel: string) => ALLOW.some((p) => { const ps = p.split("/"), rs = rel.split("/"); return ps.length === rs.length && ps.every((x, i) => seg(x).test(rs[i]!)); });

function memFs(files: Record<string, string>) {
  return {
    read: (p: string) => { if (!(p in files)) throw new Error("ENOENT"); return files[p]; },
    write: (p: string, t: string) => { files[p] = t; },
    remove: (p: string) => { delete files[p]; },
    list: (d: string) => [...new Set(Object.keys(files).filter((k) => k.startsWith(d + "/")).map((k) => k.slice(d.length + 1).split("/")[0]!))],
    stat: () => null,
  };
}
/** The read-only bridge as the engine gives it: only declared paths, nothing written. */
function peerOf(files: Record<string, string>) {
  const writes: string[] = [];
  return {
    writes,
    read: (app: string, rel: string) => { if (app !== "mystery" || !declared(rel)) throw new Error("peer read refused: path is not one the app declared"); if (!(rel in files)) throw new Error("peer read: not found"); return files[rel]; },
    list: (app: string, rel: string) => { if (app !== "mystery") throw new Error("peer read refused"); return [...new Set(Object.keys(files).filter((k) => k.startsWith(rel + "/")).map((k) => k.slice(rel.length + 1).split("/")[0]!))].filter((n) => ALLOW.some((p) => { const ps = p.split("/"), d = rel.split("/"); return ps.length > d.length && d.every((x, i) => seg(ps[i]!).test(x)) && seg(ps[d.length]!).test(n); })); },
    stat: () => null,
  };
}

function caseFrom(text: string, ids: { w: string; f: string }) {
  const { world, file } = C.importCase(text, { worldId: ids.w, fileId: ids.f });
  const files: Record<string, string> = {};
  files[`world/library/${ids.w}.json`] = JSON.stringify(world);
  files[`cases/files/${ids.f}.json`] = JSON.stringify(file);
  files["world/state/c1.json"] = JSON.stringify({ entities: world.entities });
  files["chats/c1.meta.json"] = JSON.stringify({ title: "Test chat", characterId: "det" });
  files["characters/det/card.json"] = JSON.stringify({ name: "Detective" });
  files["chats/c1.jsonl"] = JSON.stringify({ id: "m1", role: "char", name: "Detective", text: "Hello.", swipe: 0 }) + "\n";
  const host: any = { fs: memFs(files), llm: { request: () => {}, results: { case_writer: { text: "not json" } } } };
  const r: any = C.handleRoute({ path: "/cases/start", method: "POST", body: { chatId: "c1", fileId: ids.f } }, host);
  if (!r.json.ok) console.log(JSON.stringify(r.json)); expect(r.json.ok).toBe(true);
  // every rumour heard, so the gossip links are tested
  const st = JSON.parse(files["cases/state/c1.json"]!);
  for (const g of Object.keys(st.gossip)) st.gossip[g].heard = true;
  files["cases/state/c1.json"] = JSON.stringify(st);
  return { files, st, world, file };
}

for (const [name, text] of [["Kvitvik", kv], ["Harrowmere", harrow]] as const) {
  test(`${name}: the case list and the view, read only, nothing hidden`, () => {
    const { files, st, file } = caseFrom(text, { w: "w-aaaa" + name.length, f: "cf-aaaa" + name.length });
    const before = JSON.stringify(files);
    const peer = peerOf(files);
    const list: any = B.handleRoute({ path: "/casebook/cases", method: "GET" }, { peer });
    expect(list.json.cases.length).toBe(1);
    expect(list.json.cases[0].title).toBe("Test chat");
    const v: any = B.handleRoute({ path: "/casebook/view", method: "GET", query: { chatId: "c1" } }, { peer });
    expect(v.status).toBe(200);
    const people = v.json.people;
    expect(people.filter((p: any) => p.group === "victim").length).toBe(1);
    expect(people.filter((p: any) => p.group === "suspect").length).toBe(v.json.view.people.length);
    // the solution never leaves while the case runs
    const out = JSON.stringify(v.json);
    expect(out).not.toContain(JSON.stringify(st.solution.killer) + ',"role"');
    // the Accuse list offers every suspect's possible motive (as the Vertep board does): one per suspect, none singled out
    expect(v.json.view.motives.length).toBe(v.json.view.people.length);
    expect(out).not.toMatch(/"(truth|hides|slips|meaning)"/);
    // every heard rumour, with where it came from
    expect(v.json.gossip.length).toBe(file.gossip.length);
    for (const g of v.json.gossip) expect(g.fromIds.length).toBeGreaterThan(0);
    // every clue knows where a drawn picture is set, from the case file, and the World's look of that place
    const cl: any = B.handleRoute({ path: "/casebook/clues", method: "GET", query: { chatId: "c1", author: "1" } }, { peer, fs: memFs({}) });
    for (const c of cl.json.clues) {
      expect(c.drawPlace).toBeTruthy();
      expect(c.look ?? "").not.toMatch(/Who goes there|Next to/);
    }
    // the picture style route gives only the image settings
    files["settings.json"] = JSON.stringify({ personaId: "secret-p", ui: { imageGen: { enabled: true, promptPrefix: "oil", negativePrompt: "blur", model: "m/1", apiKey: "nope" } } });
    const sty: any = B.handleRoute({ path: "/casebook/image-style", method: "GET" }, { peer: peerOf(files) });
    expect(sty.json).toEqual({ enabled: true, prefix: "oil", negative: "blur", model: "m/1" });
    delete files["settings.json"];
    // nothing written
    expect(JSON.stringify(files)).toBe(before);
    expect(B.handleRoute({ path: "/casebook/view", method: "POST", query: {} }, { peer }).status).toBe(405);
  });
}

test("record text is split into labelled lines; relationships are matched to people", () => {
  const p = B.cbProfile("mechanic and the town's snowplough driver. Looks: 30s, huge. Manner: quiet. Relationships: Ingrid Haugen - cousin; Bjørn Aasen - snowmobile friend. Routine: ploughing from 5");
  expect(p.summary).toBe("mechanic and the town's snowplough driver");
  expect(p.fields.map((f: any) => f.label)).toEqual(["Looks", "Manner", "Relationships", "Routine"]);
  const people = [{ id: "n6", name: "Ingrid Haugen" }, { id: "n4", name: "Bjørn Aasen" }];
  const rel = B.cbRelations(p.fields[2].text, people);
  expect(rel).toEqual([{ name: "Ingrid Haugen", label: "cousin", id: "n6" }, { name: "Bjørn Aasen", label: "snowmobile friend", id: "n4" }]);
  expect(B.cbAbout("Bjørn", "", people)).toEqual(["n4"]);
  expect(B.cbProfile("A plain line with no labels.").fields).toEqual([]);
  const two = B.cbRelations("Bjørn Aasen and Ingrid Haugen - owe him money", people);
  expect(two.map((r: any) => r.id)).toEqual(["n4", "n6"]);
});

test("without the read grant it says so plainly", () => {
  const r: any = B.handleRoute({ path: "/casebook/cases", method: "GET" }, {});
  expect(r.status).toBe(403);
  expect(r.json.error).toContain("allow");
});

test("clue pictures: found clues only unless author mode; attach, read back, remove; never in Roleplay's files", () => {
  const { files, st, file } = caseFrom(kv, { w: "w-aaaa9", f: "cf-aaaa9" });
  const before = JSON.stringify(files);
  const own: Record<string, string> = {};
  const host: any = { peer: peerOf(files), fs: memFs(own) };
  const found: any = B.handleRoute({ path: "/casebook/clues", method: "GET", query: { chatId: "c1" } }, host);
  expect(found.json.clues.every((c: any) => c.found)).toBe(true);
  const author: any = B.handleRoute({ path: "/casebook/clues", method: "GET", query: { chatId: "c1", author: "1" } }, host);
  expect(author.json.clues.length).toBe(file.clues.length + (st.extra || []).length);
  expect(JSON.stringify(author.json)).not.toMatch(/"(meaning|points|owner)"/);
  const hidden = author.json.clues.find((c: any) => !c.found);
  const png = "data:image/png;base64,iVBORw0KGgo=";
  const put: any = B.handleRoute({ path: "/casebook/clue-image", method: "POST", body: { chatId: "c1", clueId: hidden.id, dataUrl: png } }, host);
  expect(put.json.ok).toBe(true);
  expect(put.json.key).toBe("c.kvitvik." + C.nameSlug(hidden.name));
  expect(own["img/" + put.json.key + ".txt"]).toBe(png);
  const back: any = B.handleRoute({ path: "/casebook/clue-image", method: "GET", query: { chatId: "c1", clueId: hidden.id } }, host);
  expect(back.json.dataUrl).toBe(png);
  const list: any = B.handleRoute({ path: "/casebook/clues", method: "GET", query: { chatId: "c1", author: "1" } }, host);
  expect(list.json.clues.find((c: any) => c.id === hidden.id).image.key).toBe(put.json.key);
  expect(B.handleRoute({ path: "/casebook/clue-image", method: "POST", body: { chatId: "c1", clueId: hidden.id, dataUrl: "data:text/html;base64,AAAA" } }, host).status).toBe(400);
  B.handleRoute({ path: "/casebook/clue-image", method: "DELETE", query: { chatId: "c1", clueId: hidden.id } }, host);
  expect(own["img/" + put.json.key + ".txt"]).toBeUndefined();
  expect(JSON.stringify(files)).toBe(before);
});

test("the clue picture style is Casebook's own, with the default until one is saved", () => {
  const own: Record<string, string> = {};
  const host: any = { fs: memFs(own) };
  const a: any = B.handleRoute({ path: "/casebook/picture-style", method: "GET" }, host);
  expect(a.json.custom).toBe(false);
  expect(a.json.style).toBe(C.CLUE_STYLE_DEFAULT);
  const b: any = B.handleRoute({ path: "/casebook/picture-style", method: "PUT", body: { style: "ink wash, sepia" } }, host);
  expect(b.json.style).toBe("ink wash, sepia");
  expect(JSON.parse(own["picture-style.json"]!).style).toBe("ink wash, sepia");
  const c: any = B.handleRoute({ path: "/casebook/picture-style", method: "PUT", body: { style: "" } }, host);
  expect(c.json.custom).toBe(false);
});

test("the corkboard is saved per case in Casebook's own data, cleaned of anything malformed", () => {
  const own: Record<string, string> = {};
  const host: any = { fs: memFs(own) };
  const empty: any = B.handleRoute({ path: "/casebook/board", method: "GET", query: { chatId: "c1" } }, host);
  expect(empty.json.board).toEqual({ v: 1, items: {}, off: [], strings: [] });
  const put: any = B.handleRoute({ path: "/casebook/board", method: "PUT", query: { chatId: "c1" }, body: { board: {
    items: { "p:n1": { x: 100, y: 50, r: 2 }, "c:k1": { x: 99999, y: -5, r: 40 }, "bad key": { x: 1, y: 1 } },
    off: ["p:n9", "nope"],
    strings: [["p:n1", "c:k1"], ["c:k1", "p:n1"], ["p:n1", "p:n1"], ["x", "y"]],
  } } }, host);
  expect(put.json.board.items).toEqual({ "p:n1": { x: 100, y: 50, r: 2 }, "c:k1": { x: 4000, y: 0, r: 8 } });
  expect(put.json.board.off).toEqual(["p:n9"]);
  expect(put.json.board.strings).toEqual([["p:n1", "c:k1"]]);
  expect(Object.keys(own)).toContain("board-c1.json");
  const again: any = B.handleRoute({ path: "/casebook/board", method: "GET", query: { chatId: "c1" } }, host);
  expect(again.json.board.strings).toEqual([["p:n1", "c:k1"]]);
  const bad: any = B.handleRoute({ path: "/casebook/board", method: "GET", query: { chatId: "../x" } }, host);
  expect(bad.status).toBe(400);
});

test("one picture per clue for both apps: the newest of Casebook's and Mystery's, and a removal counts for both", () => {
  const { files, file } = caseFrom(kv, { w: "w-aaab9", f: "cf-aaab9" });
  const own: Record<string, string> = {};
  const host: any = { peer: peerOf(files), fs: memFs(own) };
  const author: any = B.handleRoute({ path: "/casebook/clues", method: "GET", query: { chatId: "c1", author: "1" } }, host);
  const clue = author.json.clues.find((c: any) => !c.extra);
  const key = "c.kvitvik." + C.nameSlug(clue.name);
  const jpg = "data:image/jpeg;base64,/9j/4AAQ";
  // Mystery drew it in a chat
  files["cases/img/" + key + ".txt"] = jpg;
  files["cases/img/index.json"] = JSON.stringify({ v: 1, items: { [key]: { at: Date.now() - 5000 } } });
  const get = () => (B.handleRoute({ path: "/casebook/clue-image", method: "GET", query: { chatId: "c1", clueId: clue.id } }, host) as any).json;
  const row = () => (B.handleRoute({ path: "/casebook/clues", method: "GET", query: { chatId: "c1", author: "1" } }, host) as any).json.clues.find((c: any) => c.id === clue.id);
  expect(get()).toEqual({ dataUrl: jpg, from: "saved" });
  expect(row().image).toMatchObject({ key, from: "saved" });
  // attached in Casebook later: newer, so it is the picture for both
  const png = "data:image/png;base64,iVBORw0KGgo=";
  B.handleRoute({ path: "/casebook/clue-image", method: "POST", body: { chatId: "c1", clueId: clue.id, dataUrl: png } }, host);
  expect(get()).toEqual({ dataUrl: png, from: "casebook" });
  const mine = JSON.parse(own["clue-images.json"]).items;
  expect(C.newestPicture(key, JSON.parse(files["cases/img/index.json"]).items, mine, (r: string) => files[r], (r: string) => own[r])?.dataUrl).toBe(png);
  // removed in Casebook: none for both, though Mystery's copy is still there
  B.handleRoute({ path: "/casebook/clue-image", method: "DELETE", query: { chatId: "c1", clueId: clue.id } }, host);
  expect(get().none).toBe(true);
  expect(row().image).toBeNull();
  expect(C.newestPicture(key, JSON.parse(files["cases/img/index.json"]).items, JSON.parse(own["clue-images.json"]).items, (r: string) => files[r], (r: string) => own[r])).toBeNull();
  // drawn again in a chat afterwards: that newest picture is back for both
  files["cases/img/index.json"] = JSON.stringify({ v: 1, items: { [key]: { at: Date.now() + 5000 } } });
  expect(get()).toEqual({ dataUrl: jpg, from: "saved" });
});

test("Author mode lists every weapon of the case, and a weapon drawn ahead is the picture a game that picks it shows", () => {
  const lg = fs.readFileSync(new URL("../../../mystery/dev/cases/test/lindgarden.txt", import.meta.url), "utf8");
  const { files } = caseFrom(lg, { w: "w-aaac9", f: "cf-aaac9" });
  const own: Record<string, string> = {};
  const host: any = { peer: peerOf(files), fs: memFs(own) };
  const st = JSON.parse(files["cases/state/c1.json"]);
  const file = JSON.parse(files["cases/files/cf-aaac9.json"]);
  const rows = (B.handleRoute({ path: "/casebook/clues", method: "GET", query: { chatId: "c1", author: "1" } }, host) as any).json.clues;
  const other = file.weapons.find((w: any) => w.name !== st.solution.weapon);
  const row = rows.find((c: any) => c.id === other.id + "e");
  expect(row.name).toBe(other.name);
  expect(rows.filter((c: any) => c.weapon).length).toBe((file.weapons.length - 1) * 2);
  const png = "data:image/png;base64,iVBORw0KGgo=";
  const put: any = B.handleRoute({ path: "/casebook/clue-image", method: "POST", body: { chatId: "c1", clueId: other.id + "e", dataUrl: png } }, host);
  expect(put.json.key).toBe("c.lindgarden.weapon-" + C.nameSlug(other.name));
  // a later game that picks that weapon finds it under its own "we"
  expect(C.attachedKey({ chatId: "c2", solution: { weapon: other.name }, clues: { we: {} } } as any, file, "we")).toBe(put.json.key);
});

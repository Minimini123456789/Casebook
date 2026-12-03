# Casebook

An optional add-on for **Mystery**, the Molfar murder-mystery app: your case file in a tab of its own. Open it side by side with Mystery. **Requires Mystery** (install it first); Mystery works fine without Casebook.

- 📌 **Board**: a corkboard with suspect files, clue photos and rumour notes. Drag them around and tie them together with red wool.
- 👥 **People**: a file for everyone in town, with what they've told you and what you've read in their face.
- 🌙 **Whereabouts**: everyone across the night, side by side, so the gaps show.
- 🗞️ **Gossip**: filed under who said it and who it's about.
- 🎨 **Clues**: the clue pictures. Draw them, replace them or attach your own; Mystery shows the same ones.
- 🕸️ **Map**: who is tied to whom.

Casebook only reads: every change to a case is made in Mystery.

## Install

Install **Mystery** first, then this repository as a Molfar app (Store, or launcher → Import app with this repository's URL), or copy it into `data/users/<you>/apps/` as `casebook`. Approve its plugin and allow its read permission when Molfar asks: it reads Mystery's cases, worlds and saved clue pictures, never changes them.

## Developing

Casebook's plugin is built from Mystery's Cases engine plus `dev/plugin-src/casebook.js`. Clone the Mystery repository next to this one (as `../mystery`), then:

```sh
sh dev/build.sh          # → plugins/casebook/plugin.js  (MYSTERY=path/to/mystery if it is elsewhere)
cd dev && bun test       # Casebook tests (needs ../mystery too)
```

Never edit `plugins/casebook/plugin.js` by hand.

## License

AGPL-3.0, like Mystery and Vertep (Casebook's plugin includes Mystery's Cases engine).

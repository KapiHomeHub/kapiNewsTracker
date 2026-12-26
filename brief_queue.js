"use strict";
const ranking = require("./static/ranking.js");
const rules = require("./static/curation.js");
const {items, sources} = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
const now = Math.max(...sources.filter(s => s.checked).map(s => Date.parse(s.checked)));
const home = ranking.highlights(items, now).flatMap(section => section[1]);
const pulls = items.filter(i => i.kind === "pr" && rules.pull(i).level < 2)
  .sort((a, b) => rules.pull(a).level - rules.pull(b).level);
const papers = ranking.papers(items.filter(i => i.kind === "paper"), "recommended", now);
const ordered = [...home, ...pulls, ...papers.slice(0, 12), ...papers.filter(i => ranking.within(i, 7, now))];
const pending = ordered.filter(i => ["paper", "pr"].includes(i.kind) && !i.brief);
console.log(JSON.stringify([...new Set(pending.map(i => i.key))]));

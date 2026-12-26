"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const library = require("../static/library.js");
const ranking = require("../static/ranking.js");

test("each follow can match independently and explains its match", () => {
  const follows = library.preferences({companies: ["Kimi"], repos: ["slime"], topics: ["RLVR"], keywords: ["Rollout"]});
  const reasons = item => library.matches(item, follows, ranking.topics(item));
  assert.deepEqual(reasons({kind: "model", companies: ["Kimi"]}), ["Kimi"]);
  assert.deepEqual(reasons({kind: "repo", source: "slime"}), ["slime"]);
  assert.deepEqual(reasons({kind: "pr", source: "slime", title: "fix rollout"}), ["slime", "Rollout"]);
  assert.deepEqual(reasons({kind: "paper", summary: "RLVR"}), ["RLVR"]);
  assert.deepEqual(reasons({kind: "news", source: "slime"}), []);
});

test("merging backups preserves local state, deduplicates and rejects invalid data", () => {
  const local = {read: new Set(["a"]), saved: new Set(["b"]), follows: library.preferences({repos: ["slime"]})};
  const backup = {version: 1, read: ["c", "a"], saved: ["a"], follows: library.preferences({repos: ["miles", "slime"]})};
  const result = library.merge(local, backup);
  assert.deepEqual(result.read, ["a", "c"]);
  assert.deepEqual(result.saved, ["b", "a"]);
  assert.deepEqual(result.follows.repos, ["slime", "miles"]);
  assert.deepEqual(library.merge(result, backup), result);
  for (const invalid of [{version: 2}, {read: [42]}, {saved: null}, {follows: "invalid"}, {follows: {}}]) {
    assert.throws(() => library.merge(local, {...backup, ...invalid}));
  }
  assert.deepEqual([...local.read], ["a"]);
});

test("digest promotes personal PRs, limits one per repo and respects the week window", () => {
  const make = (source, priority, published = "2025-01-09") => ({kind: "pr", title: "Enable async rollout", source, priority, published});
  const prs = [make("a", 0), make("b", 1), make("c", 0), make("d", 2), make("b", 3), make("z", 3, "2024-01-01")];
  const sections = ranking.highlights(prs, Date.parse("2025-01-10"), item => item.priority);
  assert.deepEqual(sections, [["重要 PR", [prs[4], prs[3], prs[0]]]]);
});

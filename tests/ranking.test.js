const {test} = require("node:test");
const assert = require("node:assert/strict");
const ranking = require("../static/ranking.js");

const now = Date.parse("2025-03-09T00:00Z");
const paper = {kind: "paper", title: "Policy optimization", summary: "", published: "2025-03-08T00:00Z"};

test("recent momentum beats a tie and old classics stay in citation view", () => {
  const old = {...paper, citations: 5000, published: "2023-03-01T00:00Z"};
  const rising = {...paper, votes: 10, growth: {votes: 7}};
  const steady = {...paper, votes: 10};
  assert.deepEqual(ranking.papers([steady, rising, old], "daily", now), [rising, steady]);
  assert.equal(ranking.papers([steady, rising, old], "citations", now)[0], old);
  assert.equal(ranking.within(paper, 1, now), true);
  assert.equal(ranking.within({...paper, published: ""}, 7, now), false);
});

test("digest limits each repository to one release and skips untagged builds", () => {
  const release = {kind: "repo", tag: "版本发布", source: "miles", title: "v1", published: paper.published};
  const groups = ranking.highlights([release, release, {...release, title: "untagged-3", source: "TRL"}], now);
  assert.deepEqual(groups, [["框架发布", [release]]]);
});

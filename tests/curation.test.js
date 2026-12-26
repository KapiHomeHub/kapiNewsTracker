"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const rules = require("../static/curation.js");
const ranking = require("../static/ranking.js");
const now = Date.parse("2026-12-26T00:00Z");
const published = "2026-12-25T00:00Z";

test("actual PR regressions rank silent correctness issues above packaging and CI", () => {
  const cases = [
    ["#9256 [megatron, ckpt] fix: prevent silent weight drops in fused delta export", 0],
    ["#9364 [algo, worker] fix: use unshifted actor log-probs for reference KL with score centering", 0],
    ["#9139 Fix masked importance ratio NaNs in async GRPO", 0],
    ["#5644 feat(single-controller): enable SingleController DAPO", 1],
    ["#61669 [Perf] diffusion/vae: Add quality-gated CUDA fast paths", 2],
    ["#5649 fix(docker): install wget in the PPU training image", 3],
    ["#9181 Fix min-versions CI failing after the Idefics xfails", 3],
    ["#5549 fix(ci): leave sampling headroom in the colocated FSDP test", 3]
  ];
  for (const [title, level] of cases) assert.equal(rules.pull({title}).level, level, title);
  const item = {title: "Optimize attention", summary: "Measured 1.4x speedup"};
  assert.equal(rules.pull(item).level, 1);
  assert.equal(rules.pull({...item, evidence: {maintenance: true}}).level, 3);
});

test("overview takes the highest numeric stable version and keeps the original history", () => {
  const releases = ["v1.9.0", "v1.11.0rc3", "v1.10.2", "backup/v2.0", "untagged-123"]
    .map(title => ({kind: "repo", title, tag: "版本发布", published, source: "miles"}));
  releases.push({kind: "pr", title: "v2.0", published, source: "miles"});
  assert.equal(rules.latest(releases), releases[2]);
  assert.equal(rules.version({...releases[0], url: "https://github.com/x/y/releases/tag/core_v0.21.0"}), "0.21.0");
  assert.equal(releases.length, 6);
  assert.deepEqual(ranking.highlights(releases, now), [["框架发布", [releases[2]]]]);
});

test("event consolidation preserves source identities and model sizes", () => {
  const rows = ["Dory-4B-GGUF", "Dory-4B-NVFP4", "Dory-4B-BF16", "Dory-8B-BF16"]
    .map(title => ({kind: "model", source: "nvidia", published, title}));
  const grouped = rules.events([...rows, {...rows[0], source: "other"}]);
  assert.equal(grouped.length, 3);
  assert.deepEqual(grouped[0].related, rows.slice(1, 3));
  assert.equal(rows[0].related, undefined);
  const news = {kind: "news", title: "Introducing GLM-5.4", published};
  const model = {kind: "model", title: "GLM-5.4-FP8", published};
  const paper = {kind: "paper", title: "GLM-5.4 Technical Report", published};
  assert.deepEqual(rules.events([news, model, paper])[0].related, [model, paper]);
  assert.equal(rules.events([news, {...news, published: "2025-01-01"}]).length, 2);
});

test("personalized picks reserve two slots for relevant new papers without metrics", () => {
  const paper = {kind: "paper", title: "LLM reinforcement learning with GRPO", summary: "", published};
  const famous = Array.from({length: 8}, (_, i) => ({...paper, votes: 200 + i, code: "https://example.org"}));
  const cold = [{...paper}, {...paper}, {...paper}];
  const original = [...famous, ...cold];
  const ranked = ranking.papers(original, "recommended", now, item => item === cold[2] ? 2 : 0);
  assert.ok(ranked.slice(0, 5).includes(cold[2]));
  assert.equal(ranked.slice(0, 5).filter(i => !i.votes).length, 2);
  assert.equal(new Set(ranked).size, original.length);
  assert.equal(original[0], famous[0]);
  assert.deepEqual(ranking.papers([...original], "recent", now), original);
});

test("digest excludes low-value stories and limits size without losing P0", () => {
  const noise = ["Quoting Boris Cherny", "How I build Datasette plugins", "Christmas carols"]
    .map(title => ({title, summary: "Claude agents", kind: "news", published}));
  const critical = Array.from({length: 17}, (_, i) => ({title: "Fix GRPO NaNs #" + i, kind: "pr", published}));
  const research = Array.from({length: 8}, () => ({title: "GRPO for LLMs", kind: "paper", published}));
  assert.deepEqual(ranking.highlights(noise, now), []);
  assert.equal(ranking.highlights([...critical.slice(0, 14), ...research], now).flatMap(s => s[1]).length, 15);
  assert.deepEqual(ranking.highlights([...critical, ...research], now), [["优先检查", critical]]);
});

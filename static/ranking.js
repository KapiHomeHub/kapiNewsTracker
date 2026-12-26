"use strict";

const ranking = (() => {
  const day = 86400000;
  const patterns = {
    "RLVR": /\bRLVR\b|verifiable rewards?/i,
    "策略优化": /\b(?:GRPO|DAPO|PPO|GSPO|REINFORCE|TRPO)\b|policy (?:gradient|optimization)/i,
    "Agent RL": /\b(?:agents?|agentic|tool[- ]use|multi.turn)\b/i,
    "奖励模型": /reward (?:model|design|hacking|shaping)|\b(?:RLHF|RLAIF|PRM)\b/i,
    "推理与蒸馏": /reasoning|chain.of.thought|distill|test.time (?:compute|scaling)/i,
    "训练与部署": /rollouts?|post.training|distributed training|throughput|inference|vLLM|SGLang|quantization/i
  };

  function topics(item) {
    const text = item.title + " " + item.summary;
    return Object.keys(patterns).filter(label => patterns[label].test(text));
  }

  function age(item, now) {
    return (now - Date.parse(item.published)) / day;
  }

  function within(item, days, now) {
    if (!days) return true;
    const elapsed = age(item, now);
    return elapsed >= 0 && elapsed <= days;
  }

  function heat(item, now, halfLife) {
    const growth = item.growth || {};
    const log = value => Math.log1p(Math.max(0, value || 0));
    const popularity = 2 * log(item.votes) + log(item.stars) + 0.5 * log(item.citations);
    const momentum = 2 * log(growth.votes) + log(growth.stars) + log(growth.citations);
    return (1 + popularity + momentum) * 2 ** (-age(item, now) / halfLife);
  }

  function papers(items, sort, now) {
    if (sort === "recent") return items;
    if (sort === "popular") return items.sort((a, b) => b.votes - a.votes);
    if (sort === "citations") return items.sort((a, b) => (b.citations ?? -1) - (a.citations ?? -1));
    const daily = sort === "daily";
    return items.filter(item => within(item, daily ? 7 : 30, now))
      .sort((a, b) => heat(b, now, daily ? 1 : 7) - heat(a, now, daily ? 1 : 7));
  }

  function highlights(items, now, priority = () => 0) {
    const recent = items.filter(item => within(item, 7, now));
    const byPreference = (a, b) => priority(b) - priority(a);
    recent.sort(byPreference);
    const papers = recent.filter(item => item.kind === "paper");
    const score = item => heat(item, now, 3) * (topics(item).length ? 2 : 1);
    const updates = recent.filter(item => item.kind === "repo" && item.tag === "版本发布"
      && !item.title.startsWith("untagged-"));
    const stories = recent.filter(item => ["news", "blog"].includes(item.kind) &&
      (item.tag.startsWith("官方") || topics(item).length || /\bRL\b|reinforcement learning/i.test(item.title)));
    function distinct(rows) {
      const seen = new Set();
      return rows.filter(item => {
        if (seen.has(item.source)) return false;
        seen.add(item.source);
        return true;
      }).slice(0, 3);
    }
    return [
      ["论文精选", papers.sort((a, b) => byPreference(a, b) || score(b) - score(a)).slice(0, 5)],
      ["框架发布", distinct(updates)],
      ["重要 PR", distinct(recent.filter(item => item.kind === "pr"))],
      ["技术与公司动态", distinct(stories)]
    ].filter(([, rows]) => rows.length);
  }

  return {topics, within, papers, highlights, labels: Object.keys(patterns)};
})();

if (typeof module !== "undefined") module.exports = ranking;

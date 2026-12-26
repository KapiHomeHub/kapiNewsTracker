"use strict";

const ranking = (() => {
  const rules = typeof module !== "undefined" ? require("./curation.js") : curation;
  const day = 86400000;
  const patterns = {
    "训练稳定性": /log.?probs?|off.policy correction|importance sampl|training.inference mismatch|KL divergence|entropy collapse|gradient clipping/i,
    "异步与分布式": /async(?:hronous)? (?:RL|training|rollout)|weight sync|distributed training|parallelism|rollout engine/i,
    "RLVR": /\bRLVR\b|verifiable rewards?/i,
    "策略优化": /\b(?:GRPO|DAPO|PPO|GSPO|REINFORCE|TRPO)\b|policy (?:gradient|optimization)/i,
    "Agent RL": /\b(?:agents?|agentic|tool[- ]use|multi.turn)\b/i,
    "奖励模型": /credit assignment|reward (?:model|design|hacking|shaping|seeking)|\b(?:RLHF|RLAIF|PRM)\b/i,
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

  function recommendation(item, now, priority = 0) {
    const text = item.title + " " + item.summary;
    const labels = topics(item);
    const language = /\b(?:llms?|lms?|rlhf|rlvr|grpo|dapo|gspo|sft|language models?|post.training|verifiable rewards?|reasoning models?|vllm|sglang)\b/i.test(text);
    const core = labels.some(label => ["策略优化", "训练稳定性", "RLVR", "奖励模型", "异步与分布式"].includes(label));
    const application = /robot|manipulation|driving|energy management|\bSDN\b|wireless|traffic signal|locomotion|video streaming|image generation|gamebench|music generation/i.test(item.title);
    const relevance = application ? 7 : language && core ? 35 : language ? 27 : core ? 19 : labels.length ? 11 : 5;
    const practical = (item.code ? 10 : 0) +
      (/reproduc|implementation|open.source|benchmark|ablation|throughput|memory usage|speedup|training efficiency/i.test(text) ? 6 : 0) +
      (/\d+(\.\d+)?\s*(?:%|×|x\b)/i.test(text) ? 4 : 0);
    const popularity = Math.min(15, heat(item, now, Infinity) - 1);
    const freshness = 10 * 2 ** (-Math.max(0, age(item, now)) / 7) || 0;
    const team = item.companies?.length ? 5 : 0;
    const score = relevance + practical + popularity + (priority >= 2 ? 15 : 0) + freshness + team;
    const reasons = [language ? "语言模型" : "", ...labels.slice(0, 2), item.code ? "提供代码" : "",
      popularity === 0 && within(item, 7, now) ? "新作待观察" : ""].filter(Boolean);
    return {score, reasons, relevance, cold: popularity === 0};
  }

  function recommended(items, now, priority, digest = false) {
    const ranked = items.map(item => {
      const pref = priority(item);
      return {item, pref, ...recommendation(item, now, pref)};
    }).filter(row => !digest || row.relevance >= 19 || row.pref >= 2);
    ranked.sort((a, b) => (digest ? (b.pref % 2 - a.pref % 2) : 0) || b.score - a.score);
    const reserved = ranked.filter(row => row.cold && within(row.item, 7, now) &&
      (row.relevance >= 19 || row.pref >= 2)).slice(0, 2);
    const top = new Set([...reserved, ...ranked.slice(0, 5)].slice(0, 5));
    return [...ranked.filter(r => top.has(r)), ...ranked.filter(r => !top.has(r))].map(r => r.item);
  }

  function papers(items, sort, now, priority = () => 0) {
    if (sort === "recommended") return recommended(items, now, priority);
    if (sort === "recent") return items;
    if (sort === "popular") return items.sort((a, b) => b.votes - a.votes);
    if (sort === "citations") return items.sort((a, b) => (b.citations ?? -1) - (a.citations ?? -1));
    const daily = sort === "daily";
    return items.filter(item => within(item, daily ? 7 : 30, now))
      .sort((a, b) => heat(b, now, daily ? 1 : 7) - heat(a, now, daily ? 1 : 7));
  }

  function highlights(items, now, priority = () => 0) {
    const recent = items.filter(item => within(item, 7, now)).sort((a, b) => priority(b) - priority(a));
    const byKind = kind => recent.filter(item => item.kind === kind);
    function distinct(rows, count) {
      const seen = new Set();
      return rows.filter(item => {
        if (seen.has(item.source)) return false;
        seen.add(item.source);
        return true;
      }).slice(0, count);
    }
    const prs = byKind("pr");
    const critical = prs.filter(item => rules.pull(item).level === 0);
    const selected = distinct(prs.filter(item => rules.pull(item).level === 1),
      Math.min(3, Math.max(1, 5 - critical.length)));
    const updates = byKind("repo").filter(rules.version);
    const releases = [...new Set(updates.map(i => i.source))].map(source =>
      rules.latest(updates.filter(i => i.source === source))).slice(0, 2);
    const research = recommended(byKind("paper"), now, priority, true).slice(0, 5);
    const events = rules.events(recent.filter(item => ["blog", "news", "model"].includes(item.kind)
      && rules.story(item) !== "其他"));
    const storyScore = item => priority(item) * 3 + Number(rules.story(item) === "模型进展");
    const stories = distinct(events.filter(item => item.kind !== "blog")
      .sort((a, b) => storyScore(b) - storyScore(a)), 2);
    const blogScore = item => priority(item) * 3 + Number(["算法解读", "技术复盘"].includes(rules.blog(item)));
    const blogs = distinct(events.filter(item => item.kind === "blog")
      .sort((a, b) => blogScore(b) - blogScore(a)), 1);
    // Reserve space for a mix of sections, but never truncate correctness risks.
    const remaining = Math.max(0, 15 - critical.length);
    const slots = {research: 0, releases: 0, selected: 0, stories: 0, blogs: 0};
    const buckets = {research, releases, selected, stories, blogs};
    const order = ["research", "research", "selected", "releases", "stories", "blogs",
      "research", "research", "research", "releases", "stories", "selected", "selected"];
    let used = 0;
    for (const name of order) {
      if (used < remaining && slots[name] < buckets[name].length) {
        slots[name]++;
        used++;
      }
    }
    return [
      ["优先检查", critical],
      ["论文精选", research.slice(0, slots.research)],
      ["框架发布", releases.slice(0, slots.releases)],
      ["重要 PR", selected.slice(0, slots.selected)],
      ["公司与新闻", stories.slice(0, slots.stories)],
      ["技术博客", blogs.slice(0, slots.blogs)]
    ].filter(([, rows]) => rows.length);
  }

  return {topics, within, papers, highlights, recommendation, labels: Object.keys(patterns)};
})();

if (typeof module !== "undefined") module.exports = ranking;

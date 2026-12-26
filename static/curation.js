"use strict";

// All policies operate on a view of the feed. Never discard an archived record.
const curation = (() => {
  const text = item => [item.title, item.summary].join(" ");
  const tiers = ["正确性风险", "重要变更", "一般更新", "维护"];

  function pull(item) {
    const title = (item.title || "").replace(/^#\d+\s+/, "");
    const result = (level, reason) => ({level, reason, label: "P" + level + " · " + reason});
    if (item.evidence?.maintenance || /^(?:fix|perf|feat)\((?:ci|tests?|deps|docs?|docker)\)|\b(?:CI|tests?|xfail|docs?|typo|wget|lint|deprecation warning)\b/i.test(title.replace(/\[[^\]]+,[^\]]+\]/g, ""))) {
      return result(3, "测试、文档或环境维护");
    }
    const fix = /\b(?:fix\w*|preserv\w+|correct\w*|prevent|avoid|resolve|restore|sanitize)\b/i.test(title);
    if ((!/NaN byte/i.test(title) && /\b(?:NaNs?|non-finite|silent(?:ly)? .{0,30}(?:drops?|corrupt(?:ion)?|loss)|data corruption|wrong .{0,25}(?:gradients?|log.?probs?|weights?))\b/i.test(title)) ||
        (fix && /log.ratio|reference KL|importance ratio|gradient (?:loss|underflow)|wrong .{0,12}reward|shifted by one|small gradients|incorrect .{0,20}loss/i.test(title))) {
      return result(0, "训练数值或权重风险");
    }
    if (/deadlock|\bhang(?:s|ing)?\b|crash|memory leak|\bOOM\b|overflow|breaking change|drop support/i.test(title) ||
        ["稳定性修复", "兼容性变更"].includes(item.tag)) return result(1, "稳定性与兼容性");
    if (/recipes?|examples?|day.0 support|add .{0,45}(?:config|image)\b|(?:AMD|ROCm|Ascend|NPU|XPU|Hygon|Blackwell)\b/i.test(title)) {
      return result(2, "平台适配或示例");
    }
    if (/GRPO|DAPO|GSPO|\bPPO\b|REINFORCE|distill|reward|advantage|\bGAE\b|policy grad|off.policy|loss.level/i.test(title)) {
      return result(1, "算法与训练目标");
    }
    if (/log.?probs?|rollout|async train|weight sync|checkpoint (?:resume|restore)|resume training|parallelism|all.gather|training throughput/i.test(title)) {
      return result(1, "训练系统与并行");
    }
    const measured = /(?:\d+(?:\.\d+)?\s*(?:x|×|%)\s*(?:faster|speedup|gain|reduction|lower)|(?:throughput|latency|peak .{0,8}memory).{0,55}(?:→|->|[+-]\d+%))/i;
    if (measured.test(text(item)) && !/diffusion|image|video/i.test(title)) return result(1, "有量化指标的优化");
    return result(2, item.tag || tiers[2]);
  }

  // Prefer the actual release tag over the editable GitHub release title.
  function version(item) {
    if (item.kind !== "repo" || item.tag !== "版本发布") return "";
    const tag = item.url?.split("/releases/tag/")[1] || item.title;
    const match = tag.match(/^(?:release\s+|core_|skyrl-)?v?(\d+(?:\.\d+){0,3})(?:$|:\s)/i);
    return match ? match[1] : "";
  }

  function latest(items) {
    return items.filter(version).sort((a, b) =>
      version(b).localeCompare(version(a), "en", {numeric: true}))[0];
  }

  const families = ["核心 RL 框架", "训练与推理基础设施", "其他框架"];
  function family(repo) {
    if (["vLLM", "SGLang", "Megatron-LM"].includes(repo)) return families[1];
    if (["CleanRL", "Gymnasium", "Stable-Baselines3", "Agent Lightning"].includes(repo)) return families[2];
    return families[0];
  }

  const tech = /reinforcement learning|post.training|reward|distill|fine.tun|alignment|rollout|\b(?:RL|GRPO|PPO|RLHF|RLVR|SFT|CUDA|GPU|FSDP|MoE|KV cache|vLLM|SGLang|LoRA)\b|train(?:ing|ed)|inference|throughput|latency|quantiz|attention|kernel|benchmark|evaluat|open.weights?|reasoning|agentic|\bagents?\b|tool.use|context window/i;
  function blog(item) {
    const title = item.title;
    if (/\bat (?:neurips|corl|cdc|icml|iclr|cvpr)\b|residency|hiring|partnership/i.test(title)) return "其他";
    if (/postmortem|retrospective|lessons|incident|what we learned/i.test(title)) return "技术复盘";
    if (/reward|distill|policy optimi|reinforcement learning|credit assignment|RLVR|GRPO|DAPO|RLHF|on.policy/i.test(title)) return "算法解读";
    if (/technical report|^introducing|^(?:MiniMax|Qwen|INTELLECT|Kimi|DeepSeek)[\s\d-]/i.test(title)) return "模型报告";
    return tech.test(text(item)) ? "工程实践" : "其他";
  }

  function story(item) {
    if (item.kind === "paper") return "关联论文";
    if (item.kind === "model") {
      const language = /^(?:text-generation|image-text-to-text|any-to-any|text-classification|vllm)\b/i;
      return language.test(item.summary) || /reward|reasoning|instruct|(?:^|[-_])(?:rl|llm|grpo)\b/i.test(item.title)
        ? "模型权重" : "其他";
    }
    if (item.kind === "blog") return blog(item);
    const title = item.title;
    if (/^quoting\b|datasette|^llm-|holiday|christmas|fundraising|partnership|partners with|funding round|financial services|joins .{0,20}board|acqui(?:res|sition)|webinar|hiring|insurance|retail|shoppers|your .{0,20}plan|agentic commerce|policy principles|adoption|user-provided URLs/i.test(title)) return "其他";
    if (/techni(?:cal report|que)|open.weights?|open.source|model release|releasing |frontier|(?:deepseek|qwen|glm|gpt|gemini|claude|opus|sonnet|kimi|minimax|llama|mistral)[\sv-]*\d/i.test(title)) return "模型进展";
    if (tech.test(text(item))) return "技术进展";
    if (/\bAPI\b|pricing|token cost|licen[cs]e/i.test(title)) return "接口与成本";
    return "其他";
  }

  function modelName(title) {
    return title.replace(/(?:[-_.](?:GGUF|MLX|AWQ|GPTQ|(?:NV|MX)?FP[48]|BF16|FP16|INT[48]|[48]bit|Q[2-8]_K_M))+$/i, "");
  }

  function eventKey(item) {
    const name = item.kind === "model" ? modelName(item.title) : item.title;
    const canonical = name.toLowerCase().trim().replace(/[–—]/g, "-");
    // Match explicit, versioned release names only. Keep parameter sizes and variants.
    const claude = canonical.match(/\b(?:claude\s+(?:opus|sonnet)\s+(\d+\.\d+)\s+and\s+(?:opus|sonnet)\s+\1|claude\s+(\d+\.\d+)\s+(?:opus|sonnet)\s+and\s+(?:opus|sonnet))\b/);
    if (claude) return "release:claude-pair-" + (claude[1] || claude[2]);
    const release = canonical.match(/^(?:introducing |announcing |release of )?((?:deepseek|glm|qwen|kimi|minimax|gpt|gemini|llama)[- ]?[vmk]?\d+(?:\.\d+)*(?:[- ](?:flash|pro|mini|plus|instruct|base|\d+b|a\d+b|\d{4}))*)(?=$|:| technical report| is (?:here|now available)| released)/);
    if (release) return "release:" + release[1].replace(/[ -]/g, "");
    if (item.kind === "model") return "model:" + item.source + ":" + canonical;
    if (!["blog", "news"].includes(item.kind)) return item.key;
    return "title:" + canonical.replace(/[^\p{L}\p{N}]+/gu, "");
  }

  function events(items) {
    const groups = [], previous = new Map();
    for (const item of items) {
      const id = eventKey(item);
      const group = previous.get(id);
      const close = group && Math.abs(Date.parse(group[0].published) - Date.parse(item.published)) <= 14 * 86400000;
      const differentOrg = item.kind === "model" && group?.some(i => i.kind === "model" && i.source !== item.source);
      if (group && !differentOrg && (close || (group[0].kind === "model" && item.kind === "model"))) {
        group.push(item);
      } else {
        const next = [item];
        groups.push(next);
        previous.set(id, next);
      }
    }
    return groups.map(([item, ...related]) => related.length ? {...item, related} : item);
  }

  return {pull, tiers, version, latest, families, family, story, blog, modelName, events};
})();

if (typeof module !== "undefined") module.exports = curation;

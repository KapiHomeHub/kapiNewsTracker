"use strict";

const library = (() => {
  const groups = ["companies", "repos", "topics", "keywords"];

  function validate(values) {
    if (!Array.isArray(values) || values.some(value => typeof value !== "string" || !value.trim())) {
      throw new Error("个人数据格式不正确");
    }
    return [...new Set(values)];
  }

  function preferences(values = {}) {
    return Object.fromEntries(groups.map(group => [group, validate(values[group] ?? [])]));
  }

  function merge(current, incoming) {
    if (incoming?.version !== 1 || !groups.every(group => Array.isArray(incoming.follows?.[group]))) {
      throw new Error("请选择 News Tracker 的个人数据文件");
    }
    const follows = preferences(incoming.follows);
    for (const key of groups) follows[key] = validate([...current.follows[key], ...follows[key]]);
    return {
      follows,
      saved: validate([...current.saved, ...validate(incoming.saved)]),
      read: validate([...current.read, ...validate(incoming.read)])
    };
  }

  function matches(item, follows, topics) {
    const reasons = (item.companies || []).filter(company => follows.companies.includes(company));
    if (["repo", "pr"].includes(item.kind) && follows.repos.includes(item.source)) reasons.push(item.source);
    reasons.push(...topics.filter(topic => follows.topics.includes(topic)));
    const text = (item.title + " " + item.summary).toLowerCase();
    reasons.push(...follows.keywords.filter(word => text.includes(word.toLowerCase())));
    return [...new Set(reasons)];
  }
  return {groups, validate, preferences, merge, matches};
})();

if (typeof module !== "undefined") module.exports = library;

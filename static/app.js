"use strict";

const views = {
  digest: "今日精选", all: "资讯动态", news: "LLM 新闻", paper: "论文", blog: "技术博客",
  repo: "开源仓库", saved: "我的收藏", sources: "订阅源"
};
const batchSize = 16;
const staticSite = document.documentElement.dataset.mode === "static";
const el = id => document.getElementById(id);
const expanded = new Set();
let data = {items: [], sources: []};
const params = new URLSearchParams(location.search);
const controls = ["search", "topic", "period", "company", "sort"];
for (const label of ranking.labels) el("topic").add(new Option(label, label));
for (const id of controls) {
  const value = params.get(id);
  if (value && (id === "search" || Array.from(el(id).options).some(option => option.value === value))) {
    el(id).value = value;
  }
}
let view = Object.hasOwn(views, params.get("view")) ? params.get("view") : "digest";
let limit = batchSize;
let notice = "";
let refreshing = false;
let saved;
try {
  saved = new Set(JSON.parse(localStorage.getItem("kapi.saved") || "[]"));
} catch {
  saved = new Set();
}

function node(tag, cls, text) {
  const element = document.createElement(tag);
  if (cls) element.className = cls;
  if (text) element.textContent = text;
  return element;
}

function link(url, text) {
  const a = node("a", "", text);
  if (/^https?:\/\//i.test(url)) a.href = url;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  return a;
}

function date(value, time = false) {
  if (!value) return "";
  const options = time ? {month: "short", day: "numeric", hour: "2-digit", minute: "2-digit"} :
    {year: "numeric", month: "short", day: "numeric"};
  return new Intl.DateTimeFormat("zh-CN", options).format(new Date(value));
}

function navigate(next) {
  view = next;
  el("ranking").open = false;
  limit = batchSize;
  for (const button of document.querySelectorAll("[data-view]")) {
    if (button.dataset.view === view) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  }
  render();
}

function saveFilters() {
  const state = new URLSearchParams();
  if (view !== "digest") state.set("view", view);
  if (view !== "digest" && view !== "sources") {
    for (const id of controls) {
      const control = el(id);
      if (!control.hidden && control.value && !(id === "sort" && control.value === "recent")) {
        state.set(id, control.value);
      }
    }
  }
  history.replaceState(null, "", location.pathname + (state.size ? "?" + state : ""));
}

function bookmark(item) {
  const button = node("button", "save");
  button.type = "button";
  function update() {
    const active = saved.has(item.key);
    button.setAttribute("aria-pressed", active);
    button.setAttribute("aria-label", active ? "取消收藏" : "收藏");
    button.title = active ? "取消收藏" : "收藏";
    button.textContent = active ? "★" : "☆";
  }
  update();
  button.onclick = () => {
    if (saved.has(item.key)) saved.delete(item.key);
    else saved.add(item.key);
    try { localStorage.setItem("kapi.saved", JSON.stringify([...saved])); }
    catch { notice = "浏览器无法保存收藏，本次会话仍可使用。"; }
    update();
    if (view === "saved" || notice) render();
  };
  return button;
}

function article(item) {
  const row = node("article", "entry");
  const content = node("div");
  const metadata = node("div", "eyeline");
  metadata.append(node("span", "kind", views[item.kind]), node("span", "", item.source));
  if (item.published) metadata.append(node("span", "", date(item.published)));
  if (item.kind === "paper") {
    if (item.votes > 0) metadata.append(node("span", "", item.votes + " 赞"));
    if (item.citations == null) {
      metadata.append(node("span", "", "引用暂无数据"));
    } else {
      metadata.append(link(item.citation_url || "",
        item.citations.toLocaleString("zh-CN") + " 次引用 · " + item.citation_source));
    }
  }
  if (item.stars != null && item.code) metadata.append(link(item.code, item.stars + " Star"));
  if (item.growth) {
    const gains = [["votes", "赞"], ["stars", "Star"], ["citations", "引用"]]
      .filter(([key]) => item.growth[key] > 0)
      .map(([key, label]) => "+" + item.growth[key] + " " + label);
    if (gains.length) metadata.append(node("span", "delta", "自 " + item.baseline.slice(5) + " " + gains.join(" · ")));
  }
  const title = node("h3");
  title.append(link(item.url, item.title));
  content.append(metadata, title);
  if (item.kind === "paper") {
    const details = node("div", "paper-links");
    if (/^arxiv:\d{4}\.\d{4,5}$/.test(item.key)) {
      const id = item.key.slice(6);
      details.append(link("https://arxiv.org/abs/" + id, "arXiv " + id),
        link("https://arxiv.org/pdf/" + id, "PDF"));
    }
    if (item.code) details.append(link(item.code, "代码"));
    for (const label of ranking.topics(item).slice(0, 2)) details.append(node("span", "", label));
    content.append(details);
    const institutions = (item.institutions || []).join(" · ");
    const companies = (item.companies || []).join(" · ");
    if (item.authors?.length) {
      const authors = node("div", "affiliation", item.authors.slice(0, 3).join(", ") +
        (item.authors.length > 3 ? " 等 " + item.authors.length + " 人" : ""));
      authors.title = item.authors.join(", ");
      content.append(authors);
    }
    if (institutions) {
      const affiliation = node("div", "affiliation", institutions);
      affiliation.title = institutions;
      content.append(affiliation);
    } else {
      content.append(node("div", "affiliation", "机构暂无数据"));
    }
    if (companies) content.append(node("div", "affiliation", "公司追踪 · " + companies));
  }
  if (item.summary) {
    const summary = node("p", "", item.summary);
    content.append(summary);
    if (item.summary.length > 140) {
      const toggle = node("button", "repo-action", "展开摘要");
      toggle.setAttribute("aria-expanded", "false");
      toggle.onclick = () => {
        const open = summary.classList.toggle("full");
        toggle.textContent = open ? "收起摘要" : "展开摘要";
        toggle.setAttribute("aria-expanded", open);
      };
      content.append(toggle);
    }
  }
  row.append(content, bookmark(item));
  return row;
}

function repoGroup(source, items) {
  const group = node("section", "repository");
  const heading = node("div", "repo-head");
  const title = node("h3");
  const homepage = source.url.replace(/\/(?:releases\.atom|commits\/[^?]+\.atom)(?:\?.*)?$/, "");
  title.append(link(homepage, source.name));
  heading.append(title, node("span", "repo-meta", items.length + " 条动态"));
  group.append(heading);
  if (!items.length) {
    group.append(node("div", "repo-meta", "暂无已收录动态"));
    return group;
  }

  const list = node("ul", "repo-updates");
  const toggle = node("button", "repo-action");
  toggle.type = "button";
  function update() {
    const open = expanded.has(source.name);
    list.replaceChildren(...items.slice(0, open ? items.length : 2).map(item => {
      const row = node("li");
      const content = node("div");
      content.append(link(item.url, item.title),
        node("div", "repo-meta", [item.tag, date(item.published)].filter(Boolean).join(" · ")));
      row.append(content, bookmark(item));
      return row;
    }));
    toggle.setAttribute("aria-expanded", open);
    toggle.textContent = open ? "收起动态" : "查看其余 " + (items.length - 2) + " 条";
  }
  toggle.onclick = () => {
    if (expanded.has(source.name)) expanded.delete(source.name);
    else expanded.add(source.name);
    update();
  };
  update();
  group.append(list);
  if (items.length > 2) group.append(toggle);
  return group;
}

function sourceRow(source) {
  const row = node("article", "source-row");
  const content = node("div");
  const title = link(source.url, source.name);
  if (!source.ok && source.last_success) content.append(node("p", "", "上次成功 " + date(source.last_success, true)));
  const status = !source.checked ? "待更新" : source.ok ? "同步成功" : "同步失败";
  const kind = {trending: views.paper, company: "官方发布" }[source.kind] || views[source.kind];
  content.append(title, node("p", "", [kind, source.detail, date(source.checked, true)].filter(Boolean).join(" · ")));
  row.append(content, node("span", "source-state" + (source.checked && !source.ok ? " failure" : ""), status));
  return row;
}

function collectRows(items, query) {
  if (view !== "all" && view !== "repo") return items.map(item => ({item, date: item.published}));
  const byRepo = new Map(data.sources.filter(source => source.kind === "repo")
    .map(source => [source.name, {source, items: [], date: ""}]));
  const rows = [];
  for (const item of items) {
    if (item.kind !== "repo") {
      rows.push({item, date: item.published});
    } else if (byRepo.has(item.source)) {
      const group = byRepo.get(item.source);
      if (!group.items.length) group.date = item.published;
      group.items.push(item);
    }
  }
  for (const group of byRepo.values()) {
    if (group.items.length || (view === "repo" && !query)) rows.push(group);
  }
  return rows.sort((a, b) => b.date.localeCompare(a.date));
}

function renderDigest(entries, now) {
  const sections = ranking.highlights(data.items, now);
  const total = sections.reduce((n, [, items]) => n + items.length, 0);
  el("count").textContent = "近 7 天 · " + total + " 条精选";
  entries.replaceChildren();
  const targets = {"论文精选": "paper", "框架发布": "repo", "技术与公司动态": "all"};
  for (const [title, items] of sections) {
    const heading = node("div", "section-title");
    const more = node("button", "repo-action", "查看全部 →");
    more.onclick = () => {
      for (const id of controls) el(id).value = id === "sort" ? "recent" : "";
      navigate(targets[title]);
      window.scrollTo(0, 0);
    };
    heading.append(node("h2", "", title), more);
    entries.append(heading, ...items.map(article));
  }
  if (!total) entries.append(node("div", "empty", data.items.length ?
    "近 7 天暂无精选，可切换至全部查看历史。" : "正在读取资讯…"));
}

function render() {
  const checked = data.sources.filter(source => source.checked);
  const latest = checked.map(source => source.checked).sort().at(-1);
  const successful = checked.filter(source => source.ok).length;
  const status = latest ? "上次检查 " + date(latest, true) + " · " +
    successful + "/" + data.sources.length + " 个源成功" : "等待首次更新";
  el("status").textContent = notice || ((data.syncing || refreshing) ? "正在更新订阅源…" : status);
  el("feed-title").textContent = views[view];
  el("refresh").hidden = staticSite;
  el("refresh").disabled = data.syncing || refreshing;
  el("refresh-label").textContent = el("refresh").disabled ? "更新中…" : "立即更新";
  el("filters").hidden = ["sources", "digest"].includes(view);
  el("topic").hidden = view === "repo";
  el("ranking").hidden = view === "sources";
  el("sort").hidden = view !== "paper";
  const companySelect = el("company");
  const selected = companySelect.options.length === 1 ? params.get("company") : companySelect.value;
  const companies = data.sources.filter(source => !source.company &&
    (source.kind === "company" || source.papers?.length || ["OpenAI", "Google DeepMind", "Google Gemini", "NVIDIA Developer"].includes(source.name)));
  if (companies.map(source => source.name).join("|") !== Array.from(companySelect.options).slice(1).map(option => option.value).join("|")) {
    companySelect.replaceChildren(new Option("所有公司", ""),
      ...companies.map(source => new Option(source.name, source.name)));
    if (companies.some(source => source.name === selected)) companySelect.value = selected;
  }
  const canFilterCompany = ["all", "paper", "news", "blog", "saved"].includes(view);
  companySelect.hidden = !canFilterCompany || !companies.length;
  const company = canFilterCompany ? companySelect.value : "";

  const entries = el("entries");
  el("more").hidden = true;
  if (data.sources.length) saveFilters();
  const now = staticSite && latest ? Date.parse(latest) : Date.now();
  if (view === "digest") {
    renderDigest(entries, now);
    return;
  }
  if (view === "sources") {
    el("count").textContent = data.sources.length + " 个订阅源";
    entries.replaceChildren(...data.sources.map(sourceRow));
    if (!data.sources.length) entries.append(node("div", "empty", "暂未读取到订阅源。"));
    return;
  }

  const query = el("search").value.trim().toLowerCase();
  const period = Number(el("period").value);
  const topic = el("topic").hidden ? "" : el("topic").value;
  const companySources = new Set(data.sources.filter(s => (s.company || s.name) === company).map(s => s.name));
  let items = data.items.filter(item =>
    ranking.within(item, period, now) &&
    (!topic || ranking.topics(item).includes(topic)) &&
    (view === "all" || (view === "saved" ? saved.has(item.key) : item.kind === view)) &&
    (!company || companySources.has(item.source) || item.companies?.includes(company)) &&
    (!query || [item.title, item.summary, item.source, item.tag, item.key, item.url, ...(item.authors || []),
      ...(item.institutions || []), ...(item.companies || [])].join(" ").toLowerCase().includes(query)));
  if (view === "paper") items = ranking.papers(items, el("sort").value, now);
  const rows = collectRows(items, query || company || period);
  el("count").textContent = view === "repo" ? rows.length + " 个仓库 · " + items.length + " 条动态" :
    items.length + " 条资讯";
  entries.replaceChildren(...rows.slice(0, limit).map(row => row.item ? article(row.item) : repoGroup(row.source, row.items)));
  if (!rows.length) {
    const message = query || company || period || topic || view === "paper" ? "没有匹配的资讯。" : view === "saved" ? "点击星标即可收藏资讯。" :
      data.syncing ? "正在采集资讯…" : "暂未收录资讯。可在订阅源页面查看状态。";
    entries.append(node("div", "empty", message));
  }
  el("more").hidden = rows.length <= limit;
}

async function load(force = false) {
  try {
    const response = await fetch(staticSite ? "./feed.json" : "/api/feed");
    if (!response.ok) throw new Error();
    const updated = await response.json();
    if (!force && !notice && JSON.stringify(updated) === JSON.stringify(data)) return;
    data = updated;
    if (notice === "无法读取资讯，请稍后重试。") notice = "";
  } catch {
    notice = "无法读取资讯，请稍后重试。";
  }
  render();
}

el("refresh").onclick = async () => {
  refreshing = true;
  notice = "";
  render();
  try {
    const response = await fetch("/api/refresh", {method: "POST", headers: {"X-Kapi-Refresh": "1"}});
    if (!response.ok && response.status !== 409) throw new Error();
  } catch {
    notice = "更新请求失败，请稍后重试。";
  } finally {
    refreshing = false;
    await load(true);
  }
};

for (const button of document.querySelectorAll("[data-view]")) button.onclick = () => navigate(button.dataset.view);
for (const id of controls) {
  el(id).addEventListener(id === "search" ? "input" : "change", () => {
    limit = batchSize;
    render();
  });
}
el("more").onclick = () => { limit += batchSize; render(); };
navigate(view);
load();
if (!staticSite) setInterval(load, 15000);

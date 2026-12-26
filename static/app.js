"use strict";

const views = {
  digest: "今日精选", all: "资讯动态", news: "LLM 新闻", paper: "论文", blog: "技术博客",
  following: "我的关注", companies: "公司追踪", model: "模型", pr: "重要 PR",
  repo: "开源仓库", saved: "我的收藏", sources: "订阅源"
};
const batchSize = 16;
const staticSite = document.documentElement.dataset.mode === "static";
const el = id => document.getElementById(id);
const expanded = new Set();
let data = {items: [], sources: []};
const params = new URLSearchParams(location.search);
const controls = ["search", "topic", "period", "company", "sort", "type", "impact", "repository", "read"];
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
function getStored(name, fallback) {
  try {
    const raw = localStorage.getItem("kapi." + name);
    if (!raw) return fallback;
    return name === "follows" ? library.preferences(JSON.parse(raw)) : new Set(library.validate(JSON.parse(raw)));
  } catch {
    notice = "个人数据读取失败，本次更改可能仅在当前页面有效。";
    return fallback;
  }
}

function store(name, value) {
  try {
    localStorage.setItem("kapi." + name, JSON.stringify(value instanceof Set ? [...value] : value));
  } catch {
    notice = "浏览器无法保存个人数据，请导出备份。";
    el("status").textContent = notice;
  }
}

let saved = getStored("saved", new Set());
let read = getStored("read", new Set());
let follows = getStored("follows", library.preferences());
let lastBatch = [];
const companyNames = () => [...new Set(data.sources.map(s => s.company).filter(Boolean))];
const repoNames = () => data.sources.filter(s => s.kind === "repo").map(s => s.name);
const reasons = item => library.matches(item, follows, ranking.topics(item));

function followButton(group, value) {
  const active = follows[group].includes(value);
  const button = node("button", "follow", active ? "已关注" : "＋ 关注");
  button.setAttribute("aria-pressed", active);
  button.setAttribute("aria-label", (active ? "取消关注 " : "关注 ") + value);
  button.onclick = () => {
    follows[group] = active ? follows[group].filter(v => v !== value) : [...follows[group], value];
    store("follows", follows);
    render();
  };
  return button;
}

function showChoices() {
  const groups = [
    ["companies", "公司与团队", companyNames()],
    ["repos", "开源仓库", repoNames()],
    ["topics", "研究方向", ranking.labels]
  ];
  const options = el("options");
  options.replaceChildren();
  for (const [name, title, values] of groups) {
    const field = node("fieldset");
    const choices = node("div", "chips");
    for (const value of values) {
      const label = node("label", "choice");
      const box = node("input");
      box.type = "checkbox";
      box.name = name;
      box.value = value;
      box.checked = follows[name].includes(value);
      label.append(box, value);
      choices.append(label);
    }
    field.append(node("legend", "", title), choices);
    options.append(field);
  }
  el("keywords").value = follows.keywords.join(", ");
}

function openSettings() {
  showChoices();
  el("transfer-status").textContent = "";
  el("settings").showModal();
}

el("preferences").onclick = openSettings;
el("cancel").onclick = () => el("settings").close();
el("clear").onclick = () => {
  for (const input of el("options").querySelectorAll("input")) input.checked = false;
  el("keywords").value = "";
};
el("choices").onsubmit = event => {
  event.preventDefault();
  const values = new FormData(event.target);
  follows = library.preferences({
    companies: values.getAll("companies"), repos: values.getAll("repos"), topics: values.getAll("topics"),
    keywords: el("keywords").value.split(/[,，]/).map(word => word.trim()).filter(Boolean)
  });
  store("follows", follows);
  el("settings").close();
  render();
};
el("backup").onclick = () => {
  const json = JSON.stringify({version: 1, read: [...read], saved: [...saved], follows});
  const url = URL.createObjectURL(new Blob([json], {type: "application/json"}));
  const a = node("a");
  a.href = url;
  a.download = "news-tracker-personal.json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  el("transfer-status").textContent = "已导出保存的关注、收藏和已读记录。";
};
el("import").onclick = () => el("file").click();
el("file").onchange = async event => {
  const file = event.target.files[0];
  if (!file) return;
  try {
    if (file.size > 8_000_000) throw new Error();
    const merged = library.merge({follows, saved, read}, JSON.parse(await file.text()));
    follows = merged.follows;
    saved = new Set(merged.saved);
    read = new Set(merged.read);
    store("follows", follows);
    store("saved", saved);
    store("read", read);
    lastBatch = [];
    showChoices();
    render();
    el("transfer-status").textContent = "已合并个人数据，共 " + saved.size + " 条收藏、" + read.size + " 条已读。";
  } catch {
    el("transfer-status").textContent = "导入失败，请选择有效的 News Tracker 备份文件。";
  }
  event.target.value = "";
};
window.addEventListener("storage", event => {
  if (event.key && !["kapi.read", "kapi.saved", "kapi.follows"].includes(event.key)) return;
  saved = getStored("saved", new Set());
  read = getStored("read", new Set());
  follows = getStored("follows", library.preferences());
  lastBatch = [];
  render();
});

function updateReading() {
  const visible = [...el("entries").querySelectorAll("[data-key]")].map(row => row.dataset.key);
  const unread = visible.filter(key => !read.has(key));
  el("mark").disabled = !unread.length;
  el("mark").textContent = unread.length ? "本页 " + unread.length + " 条标为已读" : "本页标为已读";
  el("undo").hidden = !lastBatch.length;
  return unread;
}
el("mark").onclick = () => {
  lastBatch = updateReading();
  lastBatch.forEach(key => read.add(key));
  store("read", read);
  render();
};
el("undo").onclick = () => {
  lastBatch.forEach(key => read.delete(key));
  lastBatch = [];
  store("read", read);
  render();
};

function actions(item, row) {
  const bar = node("div", "actions");
  const toggle = node("button", "read-toggle");
  row.dataset.key = item.key;
  function paint() {
    const active = read.has(item.key);
    row.classList.toggle("is-read", active);
    toggle.textContent = active ? "已读" : "未读";
    toggle.title = active ? "标为未读" : "标为已读";
    toggle.setAttribute("aria-label", toggle.title);
    toggle.setAttribute("aria-pressed", active);
  }
  function mark(active) {
    if (read.has(item.key) === active) return;
    if (active) read.add(item.key);
    else read.delete(item.key);
    lastBatch = lastBatch.filter(key => key !== item.key);
    store("read", read);
    if (el("read").value) render();
    else {
      paint();
      updateReading();
    }
  }
  toggle.onclick = () => mark(!read.has(item.key));
  for (const anchor of row.querySelectorAll("h3 a, .paper-links a, :scope > div > a")) {
    anchor.addEventListener("click", () => setTimeout(() => mark(true), 0));
    anchor.addEventListener("auxclick", event => {
      if (event.button === 1) setTimeout(() => mark(true), 0);
    });
  }
  paint();
  bar.append(toggle, bookmark(item));
  return bar;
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
  if (view === "digest" && el("read").value) state.set("read", el("read").value);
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
    store("saved", saved);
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
  if (item.kind === "pr") metadata.append(node("span", "delta", "已合并 · " + item.tag));
  if (item.kind === "model") metadata.append(node("span", "", "Hugging Face 创建"));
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
  const matches = reasons(item);
  if (matches.length && ["following", "digest"].includes(view)) {
    content.append(node("div", "matches", "关注 · " + matches.join(" / ")));
  }
  row.append(content);
  row.append(actions(item, row));
  return row;
}

function repoGroup(source, items) {
  const group = node("section", "repository");
  const heading = node("div", "repo-head");
  const title = node("h3");
  const homepage = source.url.replace(/\/(?:releases\.atom|commits\/[^?]+\.atom)(?:\?.*)?$/, "");
  title.append(link(homepage, source.name));
  heading.append(title, node("span", "repo-meta", items.length + " 条动态"));
  heading.append(followButton("repos", source.name));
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
        node("div", "repo-meta", [item.kind === "pr" ? "已合并 PR · " + item.tag : item.tag, date(item.published)].filter(Boolean).join(" · ")));
      row.append(content);
      row.append(actions(item, row));
      return row;
    }));
    toggle.setAttribute("aria-expanded", open);
    toggle.textContent = open ? "收起动态" : "查看其余 " + (items.length - 2) + " 条";
  }
  toggle.onclick = () => {
    if (expanded.has(source.name)) expanded.delete(source.name);
    else expanded.add(source.name);
    update();
    updateReading();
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
    if (!["repo", "pr"].includes(item.kind)) {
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
  const priority = item => (reasons(item).length ? 2 : 0) + (read.has(item.key) ? 0 : 1);
  const sections = ranking.highlights(data.items.filter(matchesRead), now, priority);
  const total = sections.reduce((n, [, items]) => n + items.length, 0);
  el("count").textContent = "近 7 天 · " + total + " 条精选";
  entries.replaceChildren();
  const targets = {"论文精选": "paper", "框架发布": "repo", "重要 PR": "pr", "技术与公司动态": "all"};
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

function matchesRead(item) {
  const mode = el("read").value;
  return !mode || read.has(item.key) === (mode === "read");
}

function fillSelect(id, label, values, labels = {}) {
  const select = el(id);
  const current = select.options.length > 1 ? select.value : params.get(id);
  const options = values.map(value => new Option(labels[value] || value, value));
  select.replaceChildren(new Option(label, ""), ...options);
  if (values.includes(current)) select.value = current;
}

function configureFilters() {
  el("filters").hidden = ["sources", "digest"].includes(view);
  el("topic").hidden = ["repo", "pr"].includes(view);
  el("ranking").hidden = view === "sources";
  el("reading").hidden = view === "sources";
  el("sort").hidden = view !== "paper";
  el("company").hidden = ["repo", "pr", "digest", "sources"].includes(view);
  el("type").hidden = !["following", "companies", "saved", "repo", "all"].includes(view);
  el("repository").hidden = !["pr", "repo"].includes(view);
  el("impact").hidden = view !== "pr";
  if (!data.sources.length) return;

  const kinds = ["news", "blog", "paper", "model"];
  if (view !== "companies") kinds.push("repo", "pr");
  fillSelect("type", "全部类型", view === "repo" ? ["repo", "pr"] : kinds,
    {...views, repo: "发布与提交"});
  fillSelect("company", "所有公司", companyNames());
  fillSelect("repository", "全部仓库", repoNames());
  fillSelect("impact", "全部改动", [...new Set(data.items.filter(i => i.kind === "pr").map(i => i.tag))].sort());
  saveFilters();
}

function renderContext() {
  const panel = el("context");
  panel.replaceChildren();
  panel.hidden = !["following", "companies", "pr"].includes(view);
  if (panel.hidden) return;
  const header = node("div", "context-head");
  const info = node("p", "hint");
  panel.append(header, info);
  if (view === "following") {
    const values = Object.values(follows).flat();
    const edit = node("button", "follow", "编辑关注");
    edit.disabled = !data.sources.length;
    edit.onclick = openSettings;
    header.append(node("h2", "", values.length + " 个关注条件"), edit);
    info.textContent = values.length ? values.join(" · ") : "选择公司、仓库、研究方向或自定义关键词。";
  } else if (view === "companies") {
    const selected = el("company").value;
    if (selected) {
      const items = data.items.filter(i => i.companies?.includes(selected));
      header.append(node("h2", "", selected), followButton("companies", selected));
      info.textContent = ["news", "blog", "paper", "model"].map(kind =>
        views[kind] + " " + items.filter(i => i.kind === kind).length).join(" · ");
    } else {
      info.textContent = companyNames().length + " 家公司与团队 · 按时间查看官方更新、相关论文和公开模型。";
    }
  } else {
    const repo = el("repository").value;
    if (repo) header.append(node("h2", "", repo), followButton("repos", repo));
    info.textContent = "追踪 " + repoNames().length + " 个仓库，按合并时间排列。根据 PR 标题和标签识别重要改动。";
  }
}

function matchesView(item) {
  switch (view) {
    case "all": return true;
    case "companies": return Boolean(item.companies?.length);
    case "following": return reasons(item).length > 0;
    case "saved": return saved.has(item.key);
    case "repo": return ["repo", "pr"].includes(item.kind);
    default: return item.kind === view;
  }
}

function render() {
  renderFeed();
  updateReading();
}

function renderFeed() {
  const checked = data.sources.filter(source => source.checked);
  const latest = checked.map(source => source.checked).sort().at(-1);
  const successful = checked.filter(source => source.ok).length;
  const status = latest ? "上次检查 " + date(latest, true) + " · " +
    successful + "/" + data.sources.length + " 个源成功" : "等待首次更新";
  el("status").textContent = notice || ((data.syncing || refreshing) ? "正在更新订阅源…" : status);
  el("feed-title").textContent = views[view];
  el("preferences").disabled = !data.sources.length;
  el("refresh").hidden = staticSite;
  el("refresh").disabled = data.syncing || refreshing;
  el("refresh-label").textContent = el("refresh").disabled ? "更新中…" : "立即更新";
  configureFilters();
  renderContext();
  const selected = id => el(id).hidden ? "" : el(id).value;
  const company = selected("company");
  const type = selected("type");
  const repo = selected("repository");
  const impact = selected("impact");
  const entries = el("entries");
  el("more").hidden = true;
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
  let items = data.items.filter(item =>
    ranking.within(item, period, now) &&
    (!topic || ranking.topics(item).includes(topic)) &&
    matchesView(item) && matchesRead(item) &&
    (!company || item.companies?.includes(company)) &&
    (!type || item.kind === type) &&
    (!repo || item.source === repo) &&
    (!impact || item.tag === impact) &&
    (!query || [item.title, item.summary, item.source, item.tag, item.key, item.url, ...(item.authors || []),
      ...(item.institutions || []), ...(item.companies || [])].join(" ").toLowerCase().includes(query)));
  if (view === "paper") items = ranking.papers(items, el("sort").value, now);
  const rows = collectRows(items, query || company || period || type || repo || el("read").value);
  el("count").textContent = view === "repo" ? rows.length + " 个仓库 · " + items.length + " 条动态" :
    items.length + " 条资讯";
  entries.replaceChildren(...rows.slice(0, limit).map(row => row.item ? article(row.item) : repoGroup(row.source, row.items)));
  if (!rows.length) {
    let message = "没有匹配的资讯，试试更换筛选条件。";
    if (view === "following" && !Object.values(follows).flat().length) message = "添加关注后，匹配的动态会出现在这里。";
    if (view === "saved" && !saved.size) message = "点击星标即可收藏资讯。";
    if (!data.sources.length) message = "正在读取资讯…";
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

for (const button of document.querySelectorAll("[data-view]")) {
  button.onclick = () => {
    const next = button.dataset.view;
    if (view !== next) {
      for (const id of ["impact", "type", "repository"]) el(id).value = "";
      if (["following", "companies", "pr", "digest", "saved", "repo"].includes(next) ||
          ["digest", "following", "saved", "repo", "pr", "sources"].includes(view)) {
        for (const id of ["company", "period", "topic", "search"]) el(id).value = "";
      }
    }
    navigate(next);
  };
}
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

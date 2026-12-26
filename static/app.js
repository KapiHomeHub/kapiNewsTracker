"use strict";

const views = {
  digest: "今日精选", all: "资讯动态", news: "LLM 新闻", paper: "论文", blog: "技术博客",
  following: "我的关注", companies: "公司追踪", model: "模型", pr: "重要 PR",
  repo: "开源仓库", saved: "我的收藏", sources: "订阅源"
};
const batchSize = 10;
const parentView = {all: "digest", news: "companies", model: "companies", pr: "repo", saved: "following", sources: "following"};
let lastVisit = "";
try { lastVisit = localStorage.getItem("kapi.lastVisit") || ""; } catch {}
const isNew = item => Boolean(lastVisit && item.first_seen && item.first_seen > lastVisit);
const staticSite = document.documentElement.dataset.mode === "static";
const el = id => document.getElementById(id);
const expanded = new Set();
let data = {items: [], sources: []};
const params = new URLSearchParams(location.search);
const controls = ["search", "topic", "period", "company", "sort", "type", "impact", "repository", "read", "tier", "scope", "category", "brief"];
for (const label of ranking.labels) el("topic").add(new Option(label, label));
for (const id of controls) {
  const value = params.get(id);
  if (value && (id === "search" || Array.from(el(id).options).some(option => option.value === value))) {
    el(id).value = value;
  }
}
let view = Object.hasOwn(views, params.get("view")) ? params.get("view") : "digest";
if (view === "repo" && params.get("type") === "pr") view = "pr";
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
  if (view === "digest") {
    const count = [...el("entries").querySelectorAll(".entry:not(.is-read)")].length;
    el("count").textContent = el("count").textContent.replace(/\d+ 未读/, count + " 未读");
  }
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
  for (const anchor of row.querySelectorAll("h3 a, .paper-links a, .brief-original, :scope > div > a")) {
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
  const parent = parentView[view] || view;
  for (const button of document.querySelectorAll("[data-view]")) {
    const group = button.dataset.group;
    button.hidden = Boolean(group && group !== parent);
    if (button.dataset.view === (group ? view : parent)) button.setAttribute("aria-current", "page");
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
      if (!control.hidden && control.value && !(id === "sort" && control.value === "recommended")) {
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

function technicalBrief(item) {
  const brief = item.brief;
  const block = node("div", "technical");
  const paper = item.kind === "paper";
  const summary = node("details", "brief");
  const label = node("summary", "", "中文技术摘要");
  label.append(node("span", "brief-source", paper ? "据 arXiv 摘要" : "据 PR 说明"));
  summary.append(label);
  const preview = node("div", "brief-preview", brief.problem.text);
  const fields = [["problem", "问题"], ["method", "核心方法"], ["result", paper ? "实验效果" : "测试结果"]];
  const list = node("dl");
  for (const [field, name] of fields) {
    const section = brief[field];
    const value = node("dd", "", section?.text || "未提取到可核实的结果，暂不判断效果。");
    if (section) {
      const evidence = node("details", "quotes");
      evidence.append(node("summary", "", "对照原文"));
      for (const text of section.quotes) {
        const quote = node("blockquote", "", text);
        quote.lang = "en";
        evidence.append(quote);
      }
      value.append(evidence);
    }
    list.append(node("dt", "", name), value);
  }
  list.append(node("dt", "advice", "工程建议"), node("dd", "advice", brief.practice));
  const footer = node("div", "brief-footer");
  const source = link(brief.url, paper ? "查看 arXiv 原文 ↗" : "查看合并 PR ↗");
  source.className = "brief-original";
  footer.append(source, node("span", "", (brief.model ? brief.model + " 自动生成 · " : "") +
    "结果来自作者，未经复现。建议为工程解读。"));
  summary.append(list, footer);
  block.append(summary, preview);
  return block;
}

function article(item) {
  const row = node("article", "entry");
  const content = node("div");
  const metadata = node("div", "eyeline");
  metadata.append(node("span", "kind", views[item.kind]), node("span", "", item.source));
  if (isNew(item)) metadata.append(node("span", "delta", "新增"));
  if (item.kind === "pr") {
    const pr = curation.pull(item);
    metadata.append(node("span", "level level-" + pr.level, pr.label), node("span", "", "已合并"));
  }
  if (["blog", "news"].includes(item.kind)) metadata.append(node("span", "", curation.story(item)));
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
  const modelGroup = item.related && item.kind === "model" && item.related.every(i => i.kind === "model");
  title.append(link(item.url, modelGroup ? curation.modelName(item.title) : item.title));
  content.append(metadata, title);
  if (item.kind === "paper") {
    const details = node("div", "paper-links");
    if (/^arxiv:\d{4}\.\d{4,5}$/.test(item.key)) {
      const id = item.key.slice(6);
      details.append(link("https://arxiv.org/abs/" + id, "arXiv " + id),
        link("https://arxiv.org/pdf/" + id, "PDF"));
    }
    if (item.code) details.append(link(item.code, "代码"));
    if (view === "digest" || (view === "paper" && el("sort").value === "recommended")) {
      const signals = ranking.recommendation(item, referenceTime()).reasons;
      if (signals.length) details.append(node("span", "delta", signals.join(" · ")));
    } else {
      for (const label of ranking.topics(item).slice(0, 2)) details.append(node("span", "", label));
    }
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
  if (item.brief) content.append(technicalBrief(item));
  else if ((view === "digest" && item.kind === "paper") ||
           (item.kind === "pr" && curation.pull(item).level <= 1)) {
    content.append(node("div", "hint", "暂无通过校验的中文摘要，可点击标题查阅原文。"));
  }
  if (item.kind === "pr" && (item.summary || item.evidence?.paths?.length)) {
    const details = node("details", "evidence");
    details.append(node("summary", "", "查看 PR 描述与改动线索"));
    if (item.summary) details.append(node("p", "full", item.summary));
    for (const path of item.evidence?.paths || []) details.append(node("div", "hint", path));
    content.append(details);
  } else if (item.brief && item.summary) {
    const original = node("details", "evidence");
    original.append(node("summary", "", "英文摘要摘录"), node("p", "full", item.summary));
    content.append(original);
  } else if (item.summary) {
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
  if (item.related) {
    const group = node("details", "event-links");
    const heading = node("summary", "", (modelGroup ? "模型格式" : "相关来源") + " · " + (item.related.length + 1));
    const list = node("ul", "repo-updates");
    group.append(heading, list);
    group.ontoggle = () => {
      list.replaceChildren();
      if (group.open) {
        const original = node("li");
        original.append(link(item.url, item.source + " · " + item.title));
        original.firstChild.onclick = () => {
          if (!read.has(item.key)) row.querySelector(".read-toggle").click();
        };
        list.append(original, ...item.related.map(updateRow));
      }
      updateReading();
    };
    content.append(group);
  }
  return row;
}

function updateRow(item) {
  const row = node("li");
  const content = node("div");
  content.append(link(item.url, item.title),
    node("div", "repo-meta", [item.source, item.tag, date(item.published)].filter(Boolean).join(" · ")));
  row.append(content, actions(item, row));
  return row;
}

function repoGroup(source, items, now, filtered) {
  const group = node("section", "repository");
  const heading = node("div", "repo-head");
  const title = node("h3");
  const homepage = source.url.split(/\/(?:releases\.atom|commits\/)/)[0];
  title.append(link(homepage, source.name));
  const stable = curation.latest(items);
  const history = items.filter(item => item !== stable);
  const version = node("div", "version");
  if (stable) {
    const content = node("div");
    content.append(link(stable.url, "v" + curation.version(stable)), node("span", "", date(stable.published)));
    version.append(content, actions(stable, version));
  } else version.append(node("span", "", "暂无匹配稳定版"));
  const prCount = data.items.filter(i => i.kind === "pr" && i.source === source.name &&
    ranking.within(i, 7, now) && curation.pull(i).level < 2).length;
  const prs = node("button", "repo-action", "近 7 天重要 PR · " + prCount);
  prs.onclick = () => {
    resetFilters();
    el("repository").value = source.name;
    el("period").value = "7";
    navigate("pr");
    window.scrollTo(0, 0);
  };
  heading.append(title, version, prs, followButton("repos", source.name));
  group.append(heading);
  if (!items.length) return group;
  const list = node("ul", "repo-updates");
  const toggle = node("button", "repo-action");
  function update() {
    const open = filtered || expanded.has(source.name);
    list.replaceChildren(...(open ? history.map(updateRow) : []));
    if (open && stable) {
      const notes = node("li");
      notes.append(node("div", "release-notes", stable.summary || stable.title));
      list.prepend(notes);
    }
    toggle.setAttribute("aria-expanded", open);
    toggle.textContent = open ? "收起" : "版本说明与历史 · " + items.length;
  }
  toggle.hidden = Boolean(filtered);
  toggle.onclick = () => {
    if (expanded.has(source.name)) expanded.delete(source.name);
    else expanded.add(source.name);
    update();
    updateReading();
  };
  update();
  group.append(toggle, list);
  return group;
}

function renderRepos(entries, items, now, filtered, showHistory) {
  const sources = data.sources.filter(s => s.kind === "repo");
  const sections = [];
  let count = 0;
  for (const name of curation.families) {
    const repos = sources.filter(s => curation.family(s.name) === name)
      .map(source => ({source, rows: items.filter(i => i.source === source.name)}))
      .filter(group => !filtered || group.rows.length)
      .sort((a, b) => Number(follows.repos.includes(b.source.name)) - Number(follows.repos.includes(a.source.name)));
    if (!repos.length) continue;
    count += repos.length;
    const heading = node("div", "section-title");
    heading.append(node("h2", "", name + " · " + repos.length));
    const extra = name === curation.families[2] && !filtered;
    if (extra) {
      const toggle = node("button", "repo-action", expanded.has(name) ? "收起" : "展开");
      toggle.setAttribute("aria-expanded", expanded.has(name));
      toggle.onclick = () => {
        if (expanded.has(name)) expanded.delete(name);
        else expanded.add(name);
        render();
      };
      heading.append(toggle);
    }
    sections.push(heading);
    if (!extra || expanded.has(name)) {
      for (const {source, rows} of repos) sections.push(repoGroup(source, rows, now, showHistory));
    }
  }
  el("count").textContent = count + " 个仓库 · 仅版本与提交";
  entries.replaceChildren(...sections);
  if (!count) entries.append(node("div", "empty", "暂无匹配版本或提交。"));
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

function resetFilters() {
  for (const id of controls) el(id).value = id === "sort" ? "recommended" : "";
}

function preference(item) {
  return (reasons(item).length ? 2 : 0) + (read.has(item.key) ? 0 : 1) + (isNew(item) ? 0.25 : 0);
}

function referenceTime() {
  const latest = data.sources.map(s => s.checked).filter(Boolean).sort().at(-1);
  return staticSite && latest ? Date.parse(latest) : Date.now();
}

function renderDigest(entries, now) {
  const sections = ranking.highlights(data.items.filter(matchesRead), now, preference);
  const picks = sections.flatMap(([, items]) => items);
  const fresh = picks.filter(isNew).length;
  el("count").textContent = "近 7 天 · " + picks.length + " 条精选 · " +
    picks.filter(i => !read.has(i.key)).length + " 未读" + (fresh ? " · " + fresh + " 新增" : "");
  entries.replaceChildren();
  const targets = {"优先检查": "pr", "论文精选": "paper", "框架发布": "repo",
    "重要 PR": "pr", "公司与新闻": "all", "技术博客": "blog"};
  for (const [title, items] of sections) {
    const heading = node("div", "section-title");
    const more = node("button", "repo-action", "查看全部 →");
    more.onclick = () => {
      resetFilters();
      if (title === "优先检查") el("tier").value = "P0";
      navigate(targets[title]);
      window.scrollTo(0, 0);
    };
    heading.append(node("h2", "", title + " · " + items.length), more);
    entries.append(heading, ...items.map(article));
  }
  if (!picks.length) entries.append(node("div", "empty", data.items.length ?
    "近 7 天暂无匹配精选，可切换至全部资讯查看历史。" : "正在读取资讯…"));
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
  el("type").hidden = !["following", "companies", "saved", "all"].includes(view);
  el("repository").hidden = !["pr", "repo"].includes(view);
  el("tier").hidden = el("impact").hidden = view !== "pr";
  el("category").hidden = view !== "blog";
  el("brief").hidden = !["paper", "pr"].includes(view);
  el("scope").hidden = !["news", "blog", "companies", "model", "following"].includes(view);
  const searching = Boolean(el("search").value.trim());
  el("scope").options[0].text = searching ? "搜索全部" : "精选";
  el("tier").options[0].text = searching ? "搜索全部" : "P0 + P1";
  if (!data.sources.length) return;

  const kinds = ["news", "blog", "paper", "model"];
  if (view !== "companies") kinds.push("repo", "pr");
  fillSelect("category", "全部分类", ["算法解读", "工程实践", "技术复盘", "模型报告", "其他"]);
  fillSelect("type", "全部类型", kinds,
    {...views, repo: "发布与提交"});
  fillSelect("company", "所有公司", companyNames());
  fillSelect("repository", "全部仓库", repoNames());
  fillSelect("impact", "全部改动", [...new Set(data.items.filter(i => i.kind === "pr").map(i => curation.pull(i).reason))].sort());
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
    info.textContent = "P0 优先检查训练正确性，P1 关注重要改动。选择全部 PR 或搜索，可查一般更新与维护项。";
  }
}

function matchesView(item) {
  switch (view) {
    case "all": return true;
    case "companies": return Boolean(item.companies?.length);
    case "following": return reasons(item).length > 0;
    case "saved": return saved.has(item.key);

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
  const category = selected("category");
  const tier = selected("tier");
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
    (!selected("brief") || item.brief) &&
    (!company || item.companies?.includes(company)) &&
    (!type || item.kind === type) &&
    (!repo || item.source === repo) &&
    (!impact || curation.pull(item).reason === impact) &&
    (!category || curation.blog(item) === category) &&
    (!query || [item.title, item.summary, item.source, item.tag, item.key, item.url, ...(item.evidence?.paths || []), ...(item.authors || []),
      item.brief?.problem.text, item.brief?.method.text, item.brief?.result?.text, item.brief?.practice,
      ...(item.institutions || []), ...(item.companies || [])].join(" ").toLowerCase().includes(query)));
  if (view === "repo") {
    renderRepos(entries, items, now, Boolean(query || period || repo || el("read").value), Boolean(query || period || el("read").value));
    return;
  }
  const total = items.length;
  if (view === "paper") items = ranking.papers(items, el("sort").value, now, preference);
  if (view === "pr") {
    const level = item => curation.pull(item).level;
    if (tier && tier !== "all") items = items.filter(item => "P" + level(item) === tier);
    if (!tier && !query && !impact) items = items.filter(item => level(item) <= 1);
    items.sort((a, b) => level(a) - level(b));
  }
  const curated = !el("scope").hidden && !query && !selected("scope") && !category;
  if (curated) {
    items = curation.events(items.filter(i => {
      if (view === "following" && reasons(i).some(reason => follows.keywords.includes(reason))) return true;
      if (i.kind === "pr") return curation.pull(i).level < 2;
      if (i.kind === "repo") return Boolean(curation.version(i));
      return curation.story(i) !== "其他";
    }));
  }
  el("count").textContent = items.length + (curated ? " 组" : " 条资讯") +
    (items.length < total ? " · 原始 " + total + " 条" : "");
  const visible = view === "pr" && !tier ? Math.max(limit, items.filter(i => !curation.pull(i).level).length) : limit;
  entries.replaceChildren(...items.slice(0, visible).map(article));
  if (!items.length) {
    let message = "没有匹配的资讯，试试更换筛选条件。";
    if (total && curated) message = "暂无精选，选择「全部原始条目」查看匹配内容。";
    if (total && view === "pr") message = "暂无此级别的改动，选择「全部 PR」查看所有匹配内容。";
    if (view === "following" && !Object.values(follows).flat().length) message = "添加关注后，匹配的动态会出现在这里。";
    if (view === "saved" && !saved.size) message = "点击星标即可收藏资讯。";
    if (!data.sources.length) message = "正在读取资讯…";
    entries.append(node("div", "empty", message));
  }
  el("more").hidden = items.length <= visible;
  limit = visible;
}

async function load(force = false) {
  try {
    const response = await fetch(staticSite ? "./feed.json" : "/api/feed");
    if (!response.ok) throw new Error();
    const updated = await response.json();
    if (!force && !notice && JSON.stringify(updated) === JSON.stringify(data)) return;
    data = updated;
    const latest = data.sources.map(s => s.checked).filter(Boolean).sort().at(-1);
    if (latest) {
      try { localStorage.setItem("kapi.lastVisit", latest); } catch {}
    }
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
      const mode = el("read").value;
      resetFilters();
      el("read").value = mode;
    }
    navigate(next);
  };
}
for (const id of controls) {
  el(id).addEventListener(id === "search" ? "input" : "change", () => {
    if (id === "tier") el("impact").value = "";
    if (id === "impact" && el("impact").value) el("tier").value = "all";
    if (id === "category") el("scope").value = el("category").value ? "all" : "";
    if (id === "scope") el("category").value = "";
    limit = batchSize;
    render();
  });
}
el("more").onclick = () => { limit += batchSize; render(); };
navigate(view);
load();
if (!staticSite) setInterval(load, 15000);

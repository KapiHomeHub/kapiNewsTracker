"""Collect public RL and LLM feeds and serve a local dashboard."""
import argparse
import concurrent.futures
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from html.parser import HTMLParser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import sqlite3
import threading
import time
from http.client import HTTPException
from urllib.error import HTTPError
from urllib.parse import parse_qs, urlencode, urljoin, urlsplit
import xml.etree.ElementTree as ET

import briefs
from engineering import configured_sources, model_records, pull_records, pull_evidence
from research import ARXIV_ID, article_urls, download, listing_dates, normalize_names, paper_metadata, read_article

ROOT = Path(__file__).resolve().parent
DB = Path(os.environ.get("KAPI_DB", ROOT / "data" / "tracker.sqlite3"))
SOURCES = Path(os.environ.get("KAPI_SOURCES", ROOT / "sources.json"))
RL = re.compile(r"\b(?:RL|RLHF|RLAIF|RLVR|GRPO|DAPO|GSPO|REINFORCE|PPO|MDP|DQN|multi-armed bandit|actor.critic|policy gradient|reward model|reinforcement learning|policy optimization)\b", re.I)
LLM = re.compile(
    r"\b(?:llms?|large language models?|language models?|foundation models?|"
    r"generative AI|AI agents?|agentic|reasoning models?|post[- ]training|"
    r"fine[- ]tun(?:e|ed|ing)|inference engines?|GPT[\w-]*|ChatGPT|Claude|"
    r"Gemini|Gemma|Llama|Qwen|DeepSeek|Mistral|Nemotron|Codex|Grok)\b",
    re.I,
)
FETCH_ERRORS = (OSError, HTTPException, EOFError, ValueError, ET.ParseError)
LOCK = threading.Lock()
FIELDS = ("key", "kind", "title", "summary", "source", "url", "published", "votes", "tag")


class PlainText(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts = []

    def handle_data(self, data):
        self.parts.append(data)


def plain(value):
    parser = PlainText()
    parser.feed(value or "")
    return " ".join(" ".join(parser.parts).split())


def iso(value):
    if not value:
        return ""
    try:
        date = datetime.fromisoformat(value)
    except ValueError:
        try:
            date = parsedate_to_datetime(value)
        except (ValueError, TypeError, OverflowError):
            return ""
    if date.tzinfo is None:
        date = date.replace(tzinfo=timezone.utc)
    return date.astimezone(timezone.utc).isoformat()


def now():
    return datetime.now(timezone.utc)


def item(kind, title, summary, source, url, published, votes=0, tag=""):
    if not title or not url or urlsplit(url).scheme not in ("http", "https"):
        return None
    match = re.search(r"arxiv\.org/(?:abs|pdf)/([^?#]+?)(?:v\d+)?(?:\.pdf)?$", url)
    key = "arxiv:" + match[1] if kind == "paper" and match else url.rstrip("/")
    return dict(zip(FIELDS, (key, kind, title, summary[:1200], source, url,
                             iso(published), votes, tag)))


def feed_items(source, payload):
    name, kind = source["name"], source["kind"]
    if kind == "trending":
        for record in json.loads(payload):
            paper = record["paper"]
            title, summary = paper.get("title", ""), paper.get("summary", "")
            if RL.search(title + " " + summary):
                row = item("paper", title, summary, name,
                           "https://huggingface.co/papers/" + paper["id"],
                           paper.get("publishedAt") or record.get("publishedAt"),
                           int(paper.get("upvotes") or 0), "Daily Papers")
                if row:
                    row["authors"] = normalize_names(a.get("name") for a in paper.get("authors", []))
                    row["stars"] = paper.get("githubStars")
                    row["code"] = paper.get("githubRepo")
                    yield row
        return

    root = ET.fromstring(payload)
    if root.tag.rsplit("}", 1)[-1].lower() not in {"rss", "feed"}:
        raise ValueError("Expected an RSS or Atom feed")
    for node in (root.findall("{*}entry") or root.findall("./{*}channel/{*}item"))[:source.get("limit", 30)]:
        def field(*names):
            for key in names:
                element = node.find("{*}" + key)
                if element is not None:
                    value = "".join(element.itertext()).strip()
                    if value:
                        return value
            return ""

        link = next((el.get("href") or (el.text or "").strip()
                     for el in node.findall("{*}link")
                     if el.get("rel", "alternate") == "alternate"), "")
        title = plain(field("title"))
        summary = plain(field("summary", "description", "content"))
        topic = {"blog": RL, "news": LLM}.get(kind)
        if topic and not source.get("engineering") and not source.get("papers") and not topic.search(title + " " + summary):
            continue
        if kind == "repo":
            tag = "开发动态" if "/commits/" in source["url"] else "版本发布"
            summary = summary or f"查看 {name} 的{tag}及改动详情。"
        else:
            tag = {"paper": "预印本", "blog": "技术博客", "news": "LLM 新闻"}[kind]
        row = item(kind, title, summary, name, urljoin(source["url"], link) if link else "",
                   field("published", "pubDate", "updated", "date"), tag=tag)
        if row and kind == "paper":
            row["authors"] = normalize_names(a.text for a in node.findall("{*}author/{*}name"))
            row["affiliations"] = normalize_names(a.text for a in node.findall("{*}author/{*}affiliation"))
        if row:
            yield row


def read_feed(source):
    # Some upstreams occasionally serve a challenge page or a truncated XML response.
    for attempt in range(2):
        try:
            payload = download(source["url"])
            rows = list(feed_items(source, payload))
            return rows, payload
        except HTTPError as error:
            if attempt or error.code != 404 or urlsplit(source["url"]).hostname != "export.arxiv.org":
                raise
            time.sleep(3)
        except (ET.ParseError, ValueError):
            if attempt:
                raise
            time.sleep(3)


def arxiv_pages(source, previous):
    parsed = urlsplit(source["url"])
    params = parse_qs(parsed.query)
    size = int(params["max_results"][0])
    # Revisit recent submission dates because announcements can lag over weekends.
    cutoff = (previous - timedelta(days=4) if previous else now() - timedelta(days=7)).isoformat()
    collected = {}
    for start in range(0, size * 20, size):
        if start:
            time.sleep(3)
        params["start"] = [str(start)]
        url = parsed._replace(query=urlencode(params, doseq=True)).geturl()
        rows, payload = read_feed(dict(source, url=url, limit=size))
        root = ET.fromstring(payload)
        total = int(root.findtext("{*}totalResults", "-1"))
        if not rows or any(not row["key"].startswith("arxiv:") or not row["published"] for row in rows):
            raise ValueError("arXiv 未返回有效论文")
        if len(rows) != len(root.findall("{*}entry")) or int(root.findtext("{*}startIndex", str(start))) != start:
            raise ValueError("arXiv 分页不完整")
        collected.update((row["key"], row) for row in rows)
        if rows[-1]["published"] <= cutoff or 0 <= total <= start + len(rows):
            return list(collected.values())
        if len(rows) != size:
            raise ValueError("arXiv 返回短页，等待下次补采")
    raise ValueError("arXiv 回溯超出分页上限")


def fetch(source, previous=None):
    if source["kind"] in ("pr", "model"):
        records = pull_records(source, previous) if source["kind"] == "pr" else model_records(source)
        rows = [item(source["kind"], source=source.get("repo", source["name"]), **record)
                for record in records]
        return [row for row in rows if row], set(source.get("papers", [])), 0
    if source.get("paginate"):
        return arxiv_pages(source, previous), set(), 0
    missed = 0
    paper_ids = list(source.get("papers", []))
    if source.get("article_path"):
        listing = download(source["url"])
        articles = article_urls(source, listing)
        dates = listing_dates(source, listing) if source["kind"] == "blog" else {}
        rows = []
        if not articles:
            raise ValueError("No official article links found")
        with concurrent.futures.ThreadPoolExecutor(max_workers=3) as workers:
            jobs = {workers.submit(read_article, url): url for url in articles}
            for job in concurrent.futures.as_completed(jobs):
                url = jobs[job]
                try:
                    title, summary, published, ids = job.result()
                    published = published or dates.get(url.rstrip("/"), "")
                except FETCH_ERRORS:
                    missed += 1
                    continue
                if source["kind"] == "company":
                    paper_ids.extend(ids)
                kind = "blog" if source["kind"] == "blog" or "/blog/" in urlsplit(url).path else "news"
                row = item(kind, title, summary, source["name"], url, published,
                           tag="官方博客" if kind == "blog" else "官方新闻")
                if row:
                    rows.append(row)
                else:
                    missed += 1
        if not rows:
            raise ValueError("No official articles could be read")
    else:
        rows, payload = read_feed(source)
        if source["kind"] == "trending":
            for row in rows:
                row["key"] = "arxiv:" + re.sub(r"v\d+$", "", row["url"].rsplit("/", 1)[-1])
        if source.get("papers"):
            paper_ids.extend(ARXIV_ID.findall(payload.decode("utf-8", errors="replace"))[:12])
    return rows, set(paper_ids), missed


def connect():
    DB.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(DB)
    conn.row_factory = sqlite3.Row
    conn.executescript("""
        CREATE TABLE IF NOT EXISTS items (
            key TEXT PRIMARY KEY, kind TEXT, title TEXT, summary TEXT, source TEXT,
            url TEXT, published TEXT, votes INTEGER, tag TEXT
        );
        CREATE TABLE IF NOT EXISTS technical_briefs (key TEXT PRIMARY KEY, title TEXT NOT NULL, brief TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS brief_attempts (key TEXT PRIMARY KEY, attempt TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS first_seen (key TEXT PRIMARY KEY, seen TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS pr_details (key TEXT PRIMARY KEY, details TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS status (
            name TEXT PRIMARY KEY, checked TEXT, ok INTEGER, detail TEXT
        );
        CREATE TABLE IF NOT EXISTS paper_companies (
            key TEXT NOT NULL, company TEXT NOT NULL, PRIMARY KEY (key, company)
        );
        CREATE TABLE IF NOT EXISTS checkpoints (name TEXT PRIMARY KEY, checked TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS paper_details (
            key TEXT PRIMARY KEY, authors TEXT, affiliations TEXT, stars INTEGER, code TEXT
        );
        CREATE TABLE IF NOT EXISTS metrics (
            key TEXT, day TEXT, votes INTEGER, stars INTEGER, citations INTEGER, provider TEXT,
            PRIMARY KEY (key, day)
        );
        CREATE TABLE IF NOT EXISTS paper_metadata (
            key TEXT PRIMARY KEY, institutions TEXT NOT NULL, citation_count INTEGER,
            citation_source TEXT NOT NULL, citation_url TEXT NOT NULL, checked TEXT NOT NULL
        );
    """)
    return conn


def save_items(conn, rows):
    seen = now().isoformat()
    conn.executemany("INSERT OR IGNORE INTO technical_briefs VALUES (?, ?, ?)",
                     [(row["key"], row["title"], json.dumps(row["brief"])) for row in rows
                      if row.get("brief") and row["key"] not in briefs.REVIEWED])
    conn.executemany("INSERT OR IGNORE INTO first_seen VALUES (?, ?)",
                     [(row["key"], row.get("first_seen", seen) or "") for row in rows])
    conn.executemany("INSERT OR REPLACE INTO pr_details VALUES (?, ?)",
                     [(row["key"], json.dumps(row["evidence"])) for row in rows if row.get("evidence")])
    conn.executemany("""
        INSERT INTO items VALUES (:key,:kind,:title,:summary,:source,:url,:published,:votes,:tag)
        ON CONFLICT(key) DO UPDATE SET
            title=excluded.title, summary=CASE WHEN excluded.kind='pr' AND excluded.summary=''
                THEN items.summary ELSE excluded.summary END, source=excluded.source,
            url=excluded.url, published=excluded.published, votes=excluded.votes, tag=excluded.tag
        WHERE items.tag != 'Daily Papers' OR excluded.tag = 'Daily Papers'
    """, rows)
    conn.executemany("""
        INSERT INTO paper_details VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET
            authors=COALESCE(excluded.authors, authors),
            affiliations=COALESCE(excluded.affiliations, affiliations),
            stars=COALESCE(excluded.stars, stars),
            code=COALESCE(excluded.code, code)
    """, [(row["key"], json.dumps(row["authors"]) if row.get("authors") else None,
           json.dumps(row["affiliations"]) if row.get("affiliations") else None,
           row.get("stars"), row.get("code")) for row in rows if row["kind"] == "paper"])


def save_company_papers(conn, companies, report):
    pending = sorted({key for keys in companies.values() for key in keys})
    found = set()
    try:
        for offset in range(0, len(pending), 40):
            ids = pending[offset:offset + 40]
            url = "https://export.arxiv.org/api/query?" + urlencode(
                {"id_list": ",".join(ids), "max_results": len(ids)})
            source = {"name": "arXiv", "kind": "paper", "url": url, "limit": len(ids)}
            time.sleep(3)
            batch, _ = read_feed(source)
            rows = [row for row in batch if row["key"][6:] in ids]
            save_items(conn, rows)
            found.update(row["key"] for row in rows)
            conn.commit()
        names = [
            ("arxiv:" + key, company) for company, keys in companies.items()
            for key in keys if "arxiv:" + key in found
        ]
        conn.executemany("INSERT OR IGNORE INTO paper_companies VALUES (?, ?)", names)
        ok, detail = len(found) == len(pending), f"{len(found)}/{len(pending)} 篇公司相关预印本"
    except FETCH_ERRORS as error:
        ok, detail = False, str(error)
    conn.execute("INSERT OR REPLACE INTO status VALUES (?,?,?,?)",
                 ("公司论文 · arXiv", now().isoformat(), ok, detail))
    if ok:
        conn.execute("INSERT OR REPLACE INTO checkpoints VALUES (?, ?)", ("公司论文 · arXiv", now().isoformat()))
    report["公司论文 · arXiv"] = ok
    conn.commit()


def refresh_daily_papers(conn, current):
    # Papers disappear from the daily list quickly. Revisit recently featured IDs.
    rows = conn.execute("""
        SELECT key FROM items WHERE tag='Daily Papers' AND published >= ?
        ORDER BY published DESC LIMIT 50
    """, ((now() - timedelta(days=10)).isoformat(),))
    keys = [row["key"] for row in rows if row["key"] not in current]

    def lookup(key):
        paper = json.loads(download("https://huggingface.co/api/papers/" + key[6:], attempts=1))
        if key != "arxiv:" + paper["id"]:
            raise ValueError("Unexpected paper ID")
        return paper

    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
        jobs = {pool.submit(lookup, key): key for key in keys}
        for job in concurrent.futures.as_completed(jobs):
            try:
                paper = job.result()
                authors = normalize_names(author.get("name") for author in paper.get("authors") or [])
                votes = int(paper["upvotes"])
            except (*FETCH_ERRORS, KeyError, TypeError, AttributeError):
                continue
            conn.execute("UPDATE items SET votes=? WHERE key=?", (votes, jobs[job]))
            conn.execute("""
                INSERT INTO paper_details VALUES (?, ?, NULL, ?, ?)
                ON CONFLICT(key) DO UPDATE SET
                    authors=COALESCE(excluded.authors, authors),
                    stars=COALESCE(excluded.stars, stars), code=COALESCE(excluded.code, code)
            """, (jobs[job], json.dumps(authors) if authors else None,
                  paper.get("githubStars"), paper.get("githubRepo")))
            conn.commit()


def refresh_paper_metadata(conn):
    threshold = (now() - timedelta(days=3)).isoformat()
    keys = [row["key"] for row in conn.execute("""
        SELECT i.key FROM items i LEFT JOIN paper_metadata m ON m.key = i.key
        WHERE i.kind = 'paper' AND i.key LIKE 'arxiv:%' AND (m.checked IS NULL OR m.checked < ?)
        ORDER BY m.checked IS NULL DESC,
                 EXISTS (SELECT 1 FROM paper_companies c WHERE c.key = i.key) DESC,
                 m.checked ASC, i.published DESC LIMIT 90
    """, (threshold,))]
    with concurrent.futures.ThreadPoolExecutor(max_workers=5) as pool:
        jobs = {pool.submit(paper_metadata, key[6:]): key for key in keys}
        for job in concurrent.futures.as_completed(jobs):
            try:
                institutions, count, source, url, observed = job.result()
            except (KeyError, TypeError, AttributeError, ValueError):
                continue
            if not observed:
                continue
            conn.execute("""
                INSERT INTO paper_metadata VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT(key) DO UPDATE SET
                    institutions=CASE WHEN excluded.institutions='[]' THEN institutions ELSE excluded.institutions END,
                    citation_count=COALESCE(excluded.citation_count, citation_count),
                    citation_source=CASE WHEN excluded.citation_count IS NULL THEN citation_source ELSE excluded.citation_source END,
                    citation_url=CASE WHEN excluded.citation_count IS NULL THEN citation_url ELSE excluded.citation_url END,
                    checked=excluded.checked
                WHERE citation_source != 'OpenAlex' OR excluded.citation_source = 'OpenAlex'
            """, (jobs[job], json.dumps(institutions, ensure_ascii=False), count, source, url, now().isoformat()))
            conn.commit()


def enrich_pulls(conn):
    # Keep the unauthenticated hourly allowance for collecting the actual feeds.
    if not os.environ.get("TRACKER_GITHUB_TOKEN"):
        return
    rows = conn.execute("""
        SELECT i.* FROM items i LEFT JOIN pr_details d ON i.key=d.key
        WHERE kind='pr' AND d.key IS NULL ORDER BY published DESC LIMIT 36
    """).fetchall()
    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
        jobs = {pool.submit(pull_evidence, row): row["key"] for row in rows}
        for job in concurrent.futures.as_completed(jobs):
            try:
                evidence, summary = job.result()
            except (*FETCH_ERRORS, KeyError, TypeError, AttributeError):
                continue
            conn.execute("INSERT OR REPLACE INTO pr_details VALUES (?, ?)", (jobs[job], json.dumps(evidence)))
            conn.execute("UPDATE items SET summary=? WHERE key=?", (summary, jobs[job]))
    conn.commit()


def sync():
    if not LOCK.acquire(blocking=False):
        return None
    try:
        sources = configured_sources(json.loads(SOURCES.read_text()))
        report, companies, daily = {}, {}, set()
        with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool, connect() as conn:
            start = now()
            # An existing database predates per-item timestamps.
            conn.execute("INSERT OR IGNORE INTO first_seen SELECT key, '' FROM items")
            conn.commit()
            previous = {row["name"]: datetime.fromisoformat(row["checked"])
                        for row in conn.execute("SELECT * FROM checkpoints")}
            jobs = {pool.submit(fetch, src, previous.get(src["name"])): src for src in sources}
            for job in concurrent.futures.as_completed(jobs):
                source = jobs[job]
                name = source["name"]
                try:
                    rows, paper_ids, missed = job.result()
                except (*FETCH_ERRORS, KeyError, TypeError, AttributeError) as error:
                    report[name], detail = False, str(error)
                    paper_ids = set(source.get("papers", []))
                else:
                    report[name], detail = not missed, f"{len(rows)} 条相关资讯"
                    if source["kind"] == "trending":
                        daily.update(row["key"] for row in rows)
                    if missed:
                        detail += f"，{missed} 篇读取失败"
                    else:
                        conn.execute("INSERT OR REPLACE INTO checkpoints VALUES (?, ?)", (name, start.isoformat()))
                    save_items(conn, rows)
                if paper_ids:
                    companies.setdefault(source.get("company", name), set()).update(paper_ids)
                conn.execute("INSERT OR REPLACE INTO status VALUES (?,?,?,?)",
                             (name, now().isoformat(), report[name], detail))
                conn.commit()
            enrich_pulls(conn)
            if companies:
                save_company_papers(conn, companies, report)
            if daily:
                refresh_daily_papers(conn, daily)
            refresh_paper_metadata(conn)
            conn.execute("""
                INSERT OR REPLACE INTO metrics
                SELECT i.key, ?, CASE WHEN i.tag = 'Daily Papers' THEN i.votes END,
                       d.stars, m.citation_count, m.citation_source
                FROM items i LEFT JOIN paper_details d ON d.key=i.key
                LEFT JOIN paper_metadata m ON m.key=i.key
                WHERE i.kind='paper' AND i.published >= ?
            """, (start.date().isoformat(), (start - timedelta(days=35)).isoformat()))
            conn.execute("DELETE FROM metrics WHERE day < ?", ((start.date() - timedelta(days=8)).isoformat(),))
        return report
    finally:
        LOCK.release()


def dashboard():
    sources = configured_sources(json.loads(SOURCES.read_text()))
    if any(source.get("papers") for source in sources):
        sources.append({"name": "公司论文 · arXiv", "kind": "paper", "url": "https://arxiv.org/"})
    active_repos = {source["name"] for source in sources if source["kind"] == "repo"}
    with connect() as conn:
        entries = [
            dict(row) for row in conn.execute("SELECT items.*, seen AS first_seen FROM items LEFT JOIN first_seen USING(key) ORDER BY published DESC, key")
            if row["kind"] not in ("repo", "pr") or row["source"] in active_repos
        ]
        briefs.attach(conn, entries)
        evidence = {r["key"]: json.loads(r["details"]) for r in conn.execute("SELECT * FROM pr_details")}
        for entry in entries:
            if entry["key"] in evidence:
                entry["evidence"] = evidence[entry["key"]]
        metadata = {row["key"]: dict(row) for row in conn.execute("SELECT * FROM paper_metadata")}
        companies = {}
        for row in conn.execute("SELECT * FROM paper_companies ORDER BY company"):
            companies.setdefault(row["key"], []).append(row["company"])
        for entry in entries:
            if entry["kind"] != "paper":
                continue
            info = metadata.get(entry["key"], {})
            entry.update(institutions=normalize_names(json.loads(info.get("institutions", "[]"))),
                         citations=info.get("citation_count"), citation_source=info.get("citation_source"),
                         citation_url=info.get("citation_url"), companies=companies.get(entry["key"], []))
        details = {row["key"]: row for row in conn.execute("SELECT * FROM paper_details")}
        baseline = {}
        for sample in conn.execute("SELECT * FROM metrics WHERE day >= ? AND day < ? ORDER BY day",
                                   ((now().date()-timedelta(days=7)).isoformat(), now().date().isoformat())):
            baseline.setdefault(sample["key"], sample)
        for entry in entries:
            if entry["kind"] != "paper":
                continue
            extra = details.get(entry["key"])
            if extra:
                entry["authors"] = json.loads(extra["authors"] or "[]")
                entry["institutions"] = normalize_names(entry["institutions"] + json.loads(extra["affiliations"] or "[]"))
                entry.update(stars=extra["stars"], code=extra["code"])
            prior = baseline.get(entry["key"])
            if prior:
                growth = {}
                for field in ("votes", "stars", "citations"):
                    if field == "citations" and prior["provider"] != entry["citation_source"]:
                        continue
                    if entry.get(field) is not None and prior[field] is not None:
                        growth[field] = max(0, entry[field] - prior[field])
                entry.update(growth=growth, baseline=prior["day"])
        owners = {source["name"]: source["company"] for source in sources if source.get("company")}
        affiliations = {}
        for source in sources:
            if company := source.get("company"):
                names = affiliations.setdefault(company, {company.split("（")[0]})
                names.update(source.get("aliases", []))
        patterns = {company: re.compile(r"^(?:" + "|".join(map(re.escape, names)) + r")(?=\W|$)", re.I)
                    for company, names in affiliations.items()}
        for entry in entries:
            if entry["kind"] == "paper":
                related = {owners.get(name, name) for name in entry["companies"]}
                related.update(company for company, pattern in patterns.items()
                               if any(pattern.match(name) for name in entry["institutions"]))
                entry["companies"] = sorted(related)
            elif entry["source"] in owners:
                entry["companies"] = [owners[entry["source"]]]
        previous = dict(conn.execute("SELECT name, checked FROM checkpoints"))
        for source in sources:
            source["last_success"] = previous.get(source["name"])
        statuses = [dict(row) for row in conn.execute("SELECT * FROM status ORDER BY name")]
    by_name = {status["name"]: status for status in statuses}
    return {
        "items": entries,
        "sources": [dict(source, **{
            k: v for k, v in by_name.get(source["name"], {}).items() if k != "name"
        }) for source in sources],
        "syncing": LOCK.locked(),
        "next_sync": NEXT_SYNC,
    }


NEXT_SYNC = None


def schedule(hours, immediate):
    global NEXT_SYNC
    if not immediate:
        NEXT_SYNC = (now() + timedelta(hours=hours)).isoformat()
        threading.Event().wait(hours * 3600)
    while True:
        try:
            sync()
        except (OSError, ValueError, sqlite3.Error) as error:
            print(f"Scheduled refresh failed: {error}", flush=True)
        NEXT_SYNC = (now() + timedelta(hours=hours)).isoformat()
        threading.Event().wait(hours * 3600)


class Handler(BaseHTTPRequestHandler):
    def send_data(self, data, content_type, status=200):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def send_json(self, data, status=200):
        self.send_data(json.dumps(data, ensure_ascii=False).encode(), "application/json; charset=utf-8", status)

    def do_GET(self):
        path = urlsplit(self.path).path
        files = {"/": ("index.html", "text/html"), "/app.js": ("app.js", "application/javascript"),
                 "/library.js": ("library.js", "application/javascript"),
                 "/curation.js": ("curation.js", "application/javascript"),
                 "/ranking.js": ("ranking.js", "application/javascript"),
                 "/style.css": ("style.css", "text/css")}
        if path == "/api/feed":
            self.send_json(dashboard())
        elif path in files:
            name, content_type = files[path]
            self.send_data((ROOT / "static" / name).read_bytes(), content_type + "; charset=utf-8")
        else:
            self.send_error(404)

    def do_POST(self):
        if self.path != "/api/refresh":
            self.send_error(404)
            return
        if self.headers.get("X-Kapi-Refresh") != "1":
            self.send_json({"error": "Missing refresh header"}, 403)
            return
        result = sync()
        self.send_json({"sources": result}, 200 if result is not None else 409)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("command", choices=["serve", "refresh"], nargs="?", default="serve")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", default=3000, type=int)
    parser.add_argument("--every", default=6, type=float, help="Hours between pulls, 0 disables background refresh")
    parser.add_argument("--no-initial-refresh", action="store_true")
    args = parser.parse_args()
    if not 0 <= args.every <= 8760:
        parser.error("--every must be between 0 and 8760 hours")
    if args.command == "refresh":
        result = sync()
        print(json.dumps(result, ensure_ascii=False))
        return 0 if result and all(result.values()) else 3
    with ThreadingHTTPServer((args.host, args.port), Handler) as server:
        if args.every:
            threading.Thread(target=schedule, args=(args.every, not args.no_initial_refresh), daemon=True).start()
        print(f"News Tracker listening on {args.host}:{server.server_port}", flush=True)
        server.serve_forever()


if __name__ == "__main__":
    raise SystemExit(main())

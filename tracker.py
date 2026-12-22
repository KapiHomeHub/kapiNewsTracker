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
from urllib.parse import urljoin, urlsplit
from urllib.parse import urlencode
import xml.etree.ElementTree as ET

from research import ARXIV_ID, article_urls, download, normalize_names, paper_metadata, read_article

ROOT = Path(__file__).resolve().parent
DB = Path(os.environ.get("KAPI_DB", ROOT / "data" / "tracker.sqlite3"))
SOURCES = Path(os.environ.get("KAPI_SOURCES", ROOT / "sources.json"))
RL = re.compile(r"\b(?:RL|RLHF|RLAIF|GRPO|PPO|MDP|DQN|multi-armed bandit|actor.critic|policy gradient|reward model|reinforcement learning|policy optimization)\b", re.I)
LLM = re.compile(
    r"\b(?:llms?|large language models?|language models?|foundation models?|"
    r"generative AI|AI agents?|agentic|reasoning models?|post[- ]training|"
    r"fine[- ]tun(?:e|ed|ing)|inference engines?|GPT[\w-]*|ChatGPT|Claude|"
    r"Gemini|Gemma|Llama|Qwen|DeepSeek|Mistral|Nemotron|Codex|Grok)\b",
    re.I,
)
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
        for row in json.loads(payload):
            paper = row["paper"]
            title, summary = paper.get("title", ""), paper.get("summary", "")
            if RL.search(title + " " + summary):
                yield item("paper", title, summary, name,
                           "https://huggingface.co/papers/" + paper["id"],
                           paper.get("publishedAt") or row.get("publishedAt"),
                           int(paper.get("upvotes") or 0), "Daily Papers")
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
        if topic and not source.get("papers") and not topic.search(title + " " + summary):
            continue
        if kind == "repo":
            tag = "开发动态" if "/commits/" in source["url"] else "版本发布"
            summary = summary or f"查看 {name} 的{tag}及改动详情。"
        else:
            tag = {"paper": "预印本", "blog": "技术博客", "news": "LLM 新闻"}[kind]
        yield item(kind, title, summary, name, urljoin(source["url"], link) if link else "",
                   field("published", "pubDate", "updated", "date"), tag=tag)


def fetch(source):
    payload = download(source["url"])
    paper_ids = list(source.get("papers", []))
    if source["kind"] == "company":
        articles = article_urls(source, payload)
        rows = []
        if not articles:
            raise ValueError("No official article links found")
        with concurrent.futures.ThreadPoolExecutor(max_workers=3) as workers:
            jobs = {workers.submit(read_article, url): url for url in articles}
            for job in concurrent.futures.as_completed(jobs):
                url = jobs[job]
                try:
                    title, summary, published, ids = job.result()
                except (OSError, ValueError):
                    continue
                paper_ids.extend(ids)
                kind = "blog" if "/blog/" in urlsplit(url).path else "news"
                row = item(kind, title, summary, source["name"], url, published,
                           tag="官方博客" if kind == "blog" else "官方新闻")
                if row:
                    rows.append(row)
        if not rows:
            raise ValueError("No official articles could be read")
    else:
        rows = [row for row in feed_items(source, payload) if row]
        if source["kind"] == "trending":
            for row in rows:
                row["key"] = "arxiv:" + re.sub(r"v\d+$", "", row["url"].rsplit("/", 1)[-1])
        if source.get("papers"):
            paper_ids.extend(ARXIV_ID.findall(payload.decode("utf-8", errors="replace"))[:12])
    return rows, set(paper_ids)


def connect():
    DB.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(DB)
    conn.row_factory = sqlite3.Row
    conn.executescript("""
        CREATE TABLE IF NOT EXISTS items (
            key TEXT PRIMARY KEY, kind TEXT, title TEXT, summary TEXT, source TEXT,
            url TEXT, published TEXT, votes INTEGER, tag TEXT
        );
        CREATE TABLE IF NOT EXISTS status (
            name TEXT PRIMARY KEY, checked TEXT, ok INTEGER, detail TEXT
        );
        CREATE TABLE IF NOT EXISTS paper_companies (
            key TEXT NOT NULL, company TEXT NOT NULL, PRIMARY KEY (key, company)
        );
        CREATE TABLE IF NOT EXISTS paper_metadata (
            key TEXT PRIMARY KEY, institutions TEXT NOT NULL, citation_count INTEGER,
            citation_source TEXT NOT NULL, citation_url TEXT NOT NULL, checked TEXT NOT NULL
        );
    """)
    return conn


def save_items(conn, rows):
    conn.executemany("""
        INSERT INTO items VALUES (:key,:kind,:title,:summary,:source,:url,:published,:votes,:tag)
        ON CONFLICT(key) DO UPDATE SET
            title=excluded.title, summary=excluded.summary, source=excluded.source,
            url=excluded.url, published=excluded.published, votes=excluded.votes, tag=excluded.tag
        WHERE items.tag != 'Daily Papers' OR excluded.tag = 'Daily Papers'
    """, rows)


def save_company_papers(conn, companies, report):
    pending = sorted({key for keys in companies.values() for key in keys})
    found = set()
    try:
        for offset in range(0, len(pending), 40):
            ids = pending[offset:offset + 40]
            url = "https://export.arxiv.org/api/query?" + urlencode(
                {"id_list": ",".join(ids), "max_results": len(ids)})
            source = {"name": "arXiv", "kind": "paper", "url": url, "limit": len(ids)}
            rows = [row for row in feed_items(source, download(url)) if row and row["key"][6:] in ids]
            save_items(conn, rows)
            found.update(row["key"] for row in rows)
            conn.commit()
        names = [
            ("arxiv:" + key, company) for company, keys in companies.items()
            for key in keys if "arxiv:" + key in found
        ]
        conn.executemany("INSERT OR IGNORE INTO paper_companies VALUES (?, ?)", names)
        ok, detail = bool(found), f"{len(found)} 篇公司相关预印本"
    except (OSError, ValueError, ET.ParseError) as error:
        ok, detail = False, str(error)
    conn.execute("INSERT OR REPLACE INTO status VALUES (?,?,?,?)",
                 ("公司论文 · arXiv", now().isoformat(), ok, detail))
    report["公司论文 · arXiv"] = ok
    conn.commit()


def refresh_paper_metadata(conn):
    threshold = (now() - timedelta(days=3)).isoformat()
    keys = [row["key"] for row in conn.execute("""
        SELECT i.key FROM items i LEFT JOIN paper_metadata m ON m.key = i.key
        WHERE i.kind = 'paper' AND i.key LIKE 'arxiv:%' AND (m.checked IS NULL OR m.checked < ?)
        ORDER BY m.checked IS NULL DESC,
                 EXISTS (SELECT 1 FROM paper_companies c WHERE c.key = i.key) DESC,
                 i.published DESC LIMIT 55
    """, (threshold,))]
    with concurrent.futures.ThreadPoolExecutor(max_workers=5) as pool:
        jobs = {pool.submit(paper_metadata, key[6:]): key for key in keys}
        for job in concurrent.futures.as_completed(jobs):
            institutions, count, source, url, observed = job.result()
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


def sync():
    if not LOCK.acquire(blocking=False):
        return None
    try:
        sources = json.loads(SOURCES.read_text())
        report, companies = {}, {}
        with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool, connect() as conn:
            jobs = {pool.submit(fetch, source): source for source in sources}
            for job in concurrent.futures.as_completed(jobs):
                source = jobs[job]
                name = source["name"]
                try:
                    rows, paper_ids = job.result()
                except (OSError, ValueError, ET.ParseError) as error:
                    report[name], detail = False, str(error)
                    paper_ids = set(source.get("papers", []))
                else:
                    report[name], detail = True, f"{len(rows)} 条相关资讯"
                    save_items(conn, rows)
                if paper_ids:
                    companies[name] = paper_ids
                conn.execute("INSERT OR REPLACE INTO status VALUES (?,?,?,?)",
                             (name, now().isoformat(), report[name], detail))
                conn.commit()
            if companies:
                save_company_papers(conn, companies, report)
            refresh_paper_metadata(conn)
        return report
    finally:
        LOCK.release()


def dashboard():
    sources = json.loads(SOURCES.read_text())
    if any(source.get("papers") for source in sources):
        sources.append({"name": "公司论文 · arXiv", "kind": "paper", "url": "https://arxiv.org/"})
    active_repos = {source["name"] for source in sources if source["kind"] == "repo"}
    with connect() as conn:
        entries = [
            dict(row) for row in conn.execute("SELECT * FROM items ORDER BY published DESC, key")
            if row["kind"] != "repo" or row["source"] in active_repos
        ]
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
        return 0 if result and all(result.values()) else 1
    with ThreadingHTTPServer((args.host, args.port), Handler) as server:
        if args.every:
            threading.Thread(target=schedule, args=(args.every, not args.no_initial_refresh), daemon=True).start()
        print(f"News Tracker listening on {args.host}:{server.server_port}", flush=True)
        server.serve_forever()


if __name__ == "__main__":
    raise SystemExit(main())

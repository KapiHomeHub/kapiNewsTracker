"""Read official announcement pages and look up arXiv DOI metadata."""
from datetime import datetime
from html.parser import HTMLParser
import gzip
import os
from http.client import HTTPException
import time
from urllib.error import HTTPError
import json
import re
from urllib.parse import quote, urljoin, urlsplit
from urllib.request import Request, urlopen

ARXIV_ID = re.compile(r"(?:https?://)?(?:www\.)?arxiv\.org/(?:abs|pdf|html)/(\d{4}\.\d{4,5})(?:v\d+)?(?:\.pdf)?", re.I)


def download(url, attempts=3):
    request = Request(url, headers={"User-Agent": "NewsTracker/1.2", "Accept": "*/*"})
    token = os.environ.get("TRACKER_GITHUB_TOKEN")
    if token and urlsplit(url).netloc == "api.github.com" and urlsplit(url).scheme == "https":
        request.add_unredirected_header("Authorization", "Bearer " + token)
    for attempt in range(attempts):
        try:
            with urlopen(request, timeout=12) as response:
                stream = response
                if response.headers.get("Content-Encoding", "").lower() == "gzip":
                    stream = gzip.GzipFile(fileobj=response)
                content = stream.read(6_000_001)
                if len(content) > 6_000_000:
                    raise ValueError("Response exceeds the 6 MB limit")
                return content
        except (OSError, HTTPException, EOFError) as error:
            if attempt + 1 == attempts:
                raise
            delay = 2 ** attempt
            if isinstance(error, HTTPError):
                if error.code not in (408, 429, 500, 502, 503, 504):
                    raise
                retry = error.headers.get("Retry-After")
                if retry:
                    if not retry.isdigit() or int(retry) > 30:
                        raise
                    delay = max(delay, int(retry))
            time.sleep(delay)


class Page(HTMLParser):
    def __init__(self, content):
        super().__init__(convert_charrefs=True)
        self.meta = {}
        self.timestamp = ""
        self.links = []
        self.schema = []
        self._script = None
        self._link = None
        self.feed(content.decode("utf-8", errors="replace"))

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == "time" and not self.timestamp:
            self.timestamp = attrs.get("datetime") or ""
        if tag == "a" and attrs.get("href"):
            self._link = [attrs["href"], []]
        elif tag == "meta" and attrs.get("content"):
            key = attrs.get("property") or attrs.get("name")
            if key:
                self.meta.setdefault(key.lower(), attrs["content"])
        elif tag == "script" and attrs.get("type") == "application/ld+json":
            self._script = []

    def handle_endtag(self, tag):
        if tag == "a" and self._link:
            href, parts = self._link
            self.links.append((href, " ".join(parts)))
            self._link = None
        elif tag == "script" and self._script is not None:
            try:
                self.schema.append(json.loads("".join(self._script)))
            except ValueError:
                pass
            self._script = None

    def handle_data(self, data):
        if self._script is not None:
            self._script.append(data)
        elif self._link is not None and data.strip():
            self._link[1].append(data.strip())


def schema_date(value):
    if isinstance(value, dict):
        return value.get("datePublished") or schema_date(value.get("@graph"))
    if isinstance(value, list):
        return next((date for node in value if (date := schema_date(node))), "")
    return ""


def listing_dates(source, content):
    dates = {}
    for href, label in Page(content).links:
        match = re.search(r"\b([A-Za-z]{3,9}) (\d{1,2}), (\d{4})\b", label)
        if match:
            month, day, year = match.groups()
            try:
                date = datetime.strptime(f"{month[:3]} {day} {year}", "%b %d %Y")
            except ValueError:
                continue
            dates[urljoin(source["url"], href).rstrip("/")] = date.date().isoformat()
    return dates


def article_urls(source, content):
    index = source["url"]
    host = urlsplit(index).hostname.removeprefix("www.")
    urls = {}
    for href, _ in Page(content).links:
        parsed = urlsplit(urljoin(index, href))
        if parsed.scheme != "https" or (parsed.hostname or "").removeprefix("www.") != host:
            continue
        if re.fullmatch(source["article_path"], parsed.path):
            path = parsed.path.rstrip("/")
            urls[path] = urljoin(index, parsed.path)
    return list(urls.values())[:12]


def read_article(url):
    page = Page(download(url))
    title = page.meta.get("og:title") or page.meta.get("twitter:title")
    summary = page.meta.get("description") or page.meta.get("og:description") or ""
    published = page.meta.get("article:published_time") or schema_date(page.schema) or page.timestamp
    if not published and urlsplit(url).hostname == "api-docs.deepseek.com":
        for href, label in page.links:
            match = re.search(r"\d{4}/\d{2}/\d{2}", label)
            if match and urljoin(url, href).rstrip("/") == url.rstrip("/"):
                published = datetime.strptime(match[0], "%Y/%m/%d").isoformat()
                break
    report_ids = []
    for href, label in page.links:
        match = ARXIV_ID.search(href)
        if match and re.search(r"\b(?:technical report|research paper|paper|arxiv)\b", label, re.I):
            report_ids.append(match[1])
    return title, summary, published, report_ids


def normalize_names(names):
    return list(dict.fromkeys(name.strip() for name in names if isinstance(name, str)
                              and any(char.isalnum() for char in name)))


def paper_metadata(arxiv_id):
    doi = "10.48550/arxiv." + arxiv_id
    institutions, count, provider, link = [], None, "", ""
    observed = False
    try:
        work = json.loads(download("https://api.openalex.org/works/https://doi.org/" + quote(doi, safe="/"), attempts=1))
        institutions = normalize_names(i.get("display_name") for author in work.get("authorships", [])
                                       for i in author.get("institutions", []))
        if not institutions:
            institutions = normalize_names(
                name for author in work.get("authorships", [])
                for name in author.get("raw_affiliation_strings") or []
            )
        count = work.get("cited_by_count")
        if count is not None:
            provider, link = "OpenAlex", work.get("id", "")
        observed = True
    except (OSError, HTTPException, EOFError, ValueError):
        pass

    if not institutions or count is None:
        try:
            record = json.loads(download("https://api.datacite.org/dois/" + quote(doi, safe="/"), attempts=1))["data"]["attributes"]
            creators = record.get("creators", [])
            if not institutions:
                institutions = normalize_names(
                    [aff.get("name") if isinstance(aff, dict) else aff
                     for creator in creators for aff in (creator.get("affiliation") or [])]
                    + [creator.get("name") for creator in creators if creator.get("nameType") == "Organizational"]
                )
            if count is None and record.get("citationCount") is not None:
                count, provider, link = record["citationCount"], "DataCite", "https://commons.datacite.org/doi.org/" + doi
            observed = True
        except (OSError, HTTPException, EOFError, ValueError, KeyError):
            pass

    return institutions, count, provider, link, observed

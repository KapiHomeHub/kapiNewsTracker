"""Public model repositories and high-impact merged pull requests."""
from datetime import datetime, timedelta, timezone
import json
import re
from urllib.parse import urlencode, urlsplit

from research import download


def configured_sources(config):
    sources = []
    for source in config:
        sources.append(source)
        if source.get("pulls"):
            org, project = urlsplit(source["url"]).path.strip("/").split("/")[:2]
            if not re.fullmatch(r"[\w.-]+/[\w.-]+", org + "/" + project):
                raise ValueError("Invalid GitHub project")
            sources.append({
                "kind": "pr", "name": source["name"] + " · PR", "repo": source["name"],
                "url": f"https://github.com/{org}/{project}/pulls",
            })
    return sources


def model_records(source):
    org = source["organization"]
    query = urlencode(dict(author=org, sort="createdAt", direction=-1, limit=12))
    models = json.loads(download("https://huggingface.co/api/models?" + query))
    if not isinstance(models, list) or not models:
        raise ValueError("未找到公开模型")
    for model in models:
        owner, _, name = model["id"].partition("/")
        if owner.lower() != org.lower() or not name or model.get("private"):
            continue
        tags = model.get("tags") or []
        references = [tag[6:] for tag in tags if re.fullmatch(r"arxiv:\d{4}\.\d{4,5}", tag)]
        details = [model.get("pipeline_tag"), model.get("library_name")]
        details.extend(tag for tag in tags if tag.startswith("license:"))
        if references:
            details.append("模型卡引用 " + "、".join(references[:3]))
        yield dict(title=name, url="https://huggingface.co/" + model["id"], tag="模型仓库",
                   published=model["createdAt"], summary=" · ".join(filter(None, details)))


SKIP = re.compile(
    r"^(?:\[[^]]+\]\s*)*(?:docs?|ci|chore|tests?|style|lint|typo|build|deps)(?:\b|:)|"
    r"^\[(?:docs?|ci|tests?|chore)\]|\b(?:readme|typos?|pre-commit|dependabot)\b|^bump\b|--help\b", re.I)
RULES = [
    ("兼容性变更", r"breaking[ -]change|\bdeprecat\w*|remove.{0,40}support|drop.{0,30}support|migration"),
    ("稳定性修复", r"\b(?:oom|nans?|non-finite|silent weight drops?|data corruption|deadlock|hangs?|race condition|crash|memory leak|overflow|silent corruption)\b"),
    ("性能优化", r"\b(?:perf|performance|speedup|throughput|latency|faster|accelerat\w*|optimi[sz]e[ds]?|fused)\b|reduce.{0,30}memory"),
    ("训练与推理修复", r"\b(?:fix\w*|correct\w*|prevent|resolve)\b.*(?:rollout|gradient|reward|loss|log.?prob|training|checkpoint|distributed|parallel|attention|inference|quantiz|sampl|kernel|offload|cache|grpo|\bppo\b|reference kl|importance ratio|advantage|entropy|weight sync)"),
    ("算法与框架支持", r"\b(?:add|support|enable|introduce|implement|integrate|feat)\b.*(?:rollout|training|quantiz|reward|policy|async|grpo|\bppo\b|weight sync|dapo|gspo|reinforce|rlvr|distill|vllm|sglang|megatron|fsdp|attention|parallel|inference|kernel|offload|fp8|fp4|model support)"),
]
PATTERNS = [(name, re.compile(pattern, re.I)) for name, pattern in RULES]


def impact(pr):
    title = pr["title"]
    labels = {label["name"].lower() for label in pr.get("labels", [])}
    if not pr.get("merged_at") or pr.get("draft") or (pr.get("user") or {}).get("type") == "Bot":
        return None
    if SKIP.search(title) or labels.intersection({"documentation", "dependencies", "ci", "tests"}):
        return None
    for category, pattern in PATTERNS:
        if pattern.search(title):
            return category
    if labels.intersection({"breaking change", "breaking-change", "breaking"}):
        return "兼容性变更"
    if labels.intersection({"performance", "perf", "optimization"}):
        return "性能优化"
    return None


def pull_records(source, previous):
    # GitHub REST orders closed PRs by last update, not by merge time.
    cutoff = previous - timedelta(minutes=15) if previous else datetime.now(timezone.utc) - timedelta(days=30)
    # Bound catch-up after long outages without losing the newest pages.
    pages = 10 if previous else 2
    for page in range(1, pages + 1):
        query = urlencode(dict(state="closed", sort="updated", direction="desc", per_page=50, page=page))
        url = "https://api.github.com/repos" + urlsplit(source["url"]).path + "?" + query
        prs = json.loads(download(url))
        if not isinstance(prs, list):
            raise ValueError("GitHub PR 数据异常")
        for pr in prs:
            category = impact(pr)
            if not category or datetime.fromisoformat(pr["merged_at"].replace("Z", "+00:00")) < cutoff:
                continue
            yield dict(title=f"#{pr['number']} {pr['title']}", published=pr["merged_at"],
                       tag=category, url=pr["html_url"], summary=pr_summary(pr))
        if len(prs) < 50 or datetime.fromisoformat(prs[-1]["updated_at"].replace("Z", "+00:00")) < cutoff:
            break


def pr_summary(pr):
    body = re.sub(r"<!--.*?-->|\x60\x60\x60.*?\x60\x60\x60", " ", pr.get("body") or "", flags=re.S)
    lines = [line.strip(" #*") for line in body.splitlines()
             if not re.match(r"^\s*(?:#|[-*] \[[ xX]\])", line)]
    # Keep concrete reported results even when the issue description is long.
    body = " ".join(" ".join(lines).split())
    results = [line.strip() for line in body[900:].split(". ") if re.search(
        r"\d+ (?:passed|failed)|\d+(?:\.\d+)?\s*(?:x|×|%) (?:faster|speedup|gain|reduction)", line, re.I)]
    if len(body) > 1200 and results:
        return body[:890] + " … " + " ".join(results)[:300]
    return body[:1200]


def pull_evidence(row):
    """Best-effort context. Never infer test success from a checklist."""
    match = re.fullmatch(r"https://github\.com/([\w.-]+/[\w.-]+)/pull/(\d+)", row["url"])
    if not match:
        raise ValueError("Unknown pull request URL")
    api = f"https://api.github.com/repos/{match[1]}/pulls/{match[2]}"
    files = json.loads(download(api + "/files?per_page=100", attempts=1))
    paths = [f["filename"] for f in files]
    maintenance = re.compile(r"(?:^|/)(?:docs?|tests?|\.github|ci|examples|docker)/|(?:^|/)test_|\.md$", re.I)
    # A full page may have more files. Do not demote a PR on partial evidence.
    only = bool(paths) and len(paths) < 100 and all(map(maintenance.search, paths))
    summary = row["summary"] or pr_summary(json.loads(download(api, attempts=1)))
    return dict(paths=paths[:8], maintenance=only), summary

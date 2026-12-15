"""Small bounded, read-only enrichment for public GitHub links in a news batch."""
import concurrent.futures
import json
import re
import urllib.parse
import urllib.request

GITHUB = re.compile(r"https://github\.com/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+(?:/[A-Za-z0-9_./%+~@-]+)?")


def describe(link):
    parts = urllib.parse.urlsplit(link).path.strip("/").split("/")
    owner, repo = parts[:2]
    endpoint = f"https://api.github.com/repos/{owner}/{repo}"
    if len(parts) == 4 and parts[2] in ("issues","pull") and parts[3].isdigit():
        endpoint += f"/{'issues' if parts[2]=='issues' else 'pulls'}/{parts[3]}"
    elif len(parts) > 4 and parts[2:4] == ["releases","tag"]:
        endpoint += "/releases/tags/" + urllib.parse.quote(urllib.parse.unquote("/".join(parts[4:])),safe="")
    request = urllib.request.Request(endpoint,headers={
        "Accept":"application/vnd.github+json","User-Agent":"Hermes-Workbench"})
    try:
        with urllib.request.urlopen(request,timeout=4) as response:
            data = json.loads(response.read(164_000))
    except (OSError,ValueError):
        return None
    description = data.get("description") or data.get("body") or ""
    return {"link":link,"title":data.get("title") or data.get("name"),
            "description":str(description)[:750],"state":data.get("state")}


def enrich(posts):
    by_post = {p["id"]: list(dict.fromkeys(GITHUB.findall(p["body"]))) for p in posts}
    unique = list(dict.fromkeys(link for links in by_post.values() for link in links))[:4]
    if not unique:
        return 0
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        results = dict(zip(unique,pool.map(describe,unique)))
    for p in posts:
        facts = [results[link] for link in by_post[p["id"]] if results.get(link)]
        if facts:
            p["public_source_metadata"] = facts
    return sum(bool(info) for info in results.values())

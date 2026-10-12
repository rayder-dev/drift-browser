"""Generates the adblock-rust `resources.json` asset from uBlock Origin's
web-accessible (redirect) resources plus our own curated scriptlet set.

Run manually when refreshing the bundled asset; the output is checked in as
src-tauri/assets/adblock-resources.json.
"""
import base64
import json
import re
import sys
import urllib.request

RAW = "https://raw.githubusercontent.com/gorhill/uBlock/master/src"

EXT_MIME = {
    "css": "text/css",
    "gif": "image/gif",
    "html": "text/html",
    "js": "application/javascript",
    "json": "application/json",
    "mp3": "audio/mp3",
    "mp4": "video/mp4",
    "png": "image/png",
    "txt": "text/plain",
    "xml": "text/xml",
}


def fetch(path):
    req = urllib.request.Request(f"{RAW}/{path}", headers={"User-Agent": "gen"})
    with urllib.request.urlopen(req, timeout=90) as r:
        return r.read()


def parse_index(text):
    """Pulls (name, [aliases]) out of redirect-resources.js's exported Map."""
    body = text[text.index("export default new Map(["):]
    entries = []
    for m in re.finditer(r"\[\s*'([^']+)'\s*,\s*\{(.*?)\}\s*\]", body, re.S):
        name, props = m.group(1), m.group(2)
        aliases = []
        am = re.search(r"alias:\s*(\[[^\]]*\]|'[^']*')", props, re.S)
        if am:
            raw = am.group(1)
            aliases = re.findall(r"'([^']+)'", raw)
        entries.append((name, aliases))
    return entries


def main():
    index = parse_index(fetch("js/redirect-resources.js").decode("utf-8"))
    print(f"index entries: {len(index)}", file=sys.stderr)

    resources = []
    for name, aliases in index:
        ext = name.rsplit(".", 1)[-1] if "." in name else ""
        mime = EXT_MIME.get(ext, "application/octet-stream")
        try:
            content = fetch(f"web_accessible_resources/{name}")
        except Exception as e:  # a renamed/removed resource is not fatal
            print(f"  skip {name}: {e}", file=sys.stderr)
            continue
        resources.append({
            "name": name,
            "aliases": aliases,
            "kind": {"mime": mime},
            "content": base64.b64encode(content).decode("ascii"),
        })
        print(f"  + {name} ({len(content)}B, {len(aliases)} aliases)", file=sys.stderr)

    with open("redirects.json", "w", encoding="utf-8") as f:
        json.dump(resources, f, indent=1)
    print(f"wrote {len(resources)} redirect resources", file=sys.stderr)


if __name__ == "__main__":
    main()

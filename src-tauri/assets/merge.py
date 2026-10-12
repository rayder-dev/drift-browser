# -*- coding: utf-8 -*-
"""Merges uBO's redirect resources with our curated scriptlet set into the
single `resources.json` that adblock-rust's `Engine::use_resources` consumes.
"""
import base64
import json
import re

from scriptlets import HELPERS, SCRIPTLETS

out = json.load(open("redirects.json", encoding="utf-8"))

# Aliases the lists still reference but uBO's own index no longer carries.
# `nobab.js`/`bab-defuser.js` were renamed to `nobab2.js` upstream, but rules
# naming the old spellings are still live in EasyList and AdGuard (15 of them
# across the set we ship) and would otherwise be silent no-ops.
EXTRA_ALIASES = {
    "nobab2.js": ["nobab", "bab-defuser"],
}
for r in out:
    for alias in EXTRA_ALIASES.get(r["name"], []):
        if alias not in r["aliases"]:
            r["aliases"].append(alias)

seen = {r["name"] for r in out}

# Every `.fn` entry is a dependency-only helper; everything else is directly
# invokable by a `##+js(...)` filter.
raw = [(n, [], s) for n, s in HELPERS] + [(n, a, s) for n, a, _d, s in SCRIPTLETS]
helper_names = [n for n, _a, _s in raw if n.endswith(".fn")]


def direct_deps(name, source):
    """Helpers this source actually calls, by name-without-suffix."""
    return [
        h for h in helper_names
        if h != name and re.search(r"\b" + re.escape(h[:-3]) + r"\s*\(", source)
    ]


sources = {n: s for n, _a, s in raw}


def transitive(name, acc):
    for dep in direct_deps(name, sources[name]):
        if dep in acc:
            continue
        acc.append(dep)
        transitive(dep, acc)
    return acc


for name, aliases, source in raw:
    if name in seen:
        raise SystemExit(f"scriptlet {name} collides with a redirect resource")
    seen.add(name)
    mime = "fn/javascript" if name.endswith(".fn") else "application/javascript"
    deps = transitive(name, [])
    entry = {
        "name": name,
        "aliases": aliases,
        "kind": {"mime": mime},
        "content": base64.b64encode(source.strip().encode("utf-8")).decode("ascii"),
        "dependencies": deps,
    }
    # `trusted-*` scriptlets can write cookies, inject HTML and rewrite network
    # responses, so they require the permission bit that only filters from
    # vetted lists carry — see engine::TRUSTED_LIST_PERMISSION. Keyed off the
    # name prefix so adding one cannot accidentally ship unguarded.
    if name.startswith("trusted-"):
        entry["permission"] = 1
    out.append(entry)
    print(f"  + {name} deps={deps} aliases={aliases}"
          + (" [TRUSTED]" if name.startswith("trusted-") else ""))

with open("adblock-resources.json", "w", encoding="utf-8") as f:
    json.dump(out, f, separators=(",", ":"))
print(f"total resources: {len(out)}")

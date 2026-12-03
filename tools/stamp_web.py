#!/usr/bin/env python3
"""Stamp deploy-unique URLs/versions into the deployed web artifact.

GitHub Pages serves assets with ``Cache-Control: max-age=600``. A browser or a
CDN edge can therefore keep the previous module graph for ten minutes after a
deploy; the new index then loads a new byop-boot but stale shell/game modules.
This script rewrites every relative ES-module import with ``?v=<build>`` and
gives the service worker the same build version so its caches rotate too.
It is run only in the deploy workflow (and can be run manually for verification).
"""
from __future__ import annotations

import hashlib
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WEB = ROOT / "web"
ENTRY = WEB / "index.html"
SKIP_DIRS = {"vendor", "ui-assets", "language-assets", "icons", "credits", "tutorial-assets", "next", "node_modules", "pyodide", "host"}
IMPORT_RE = re.compile(r"(\bfrom\s*|\bimport\s*)(['\"])(\.{1,2}/[^'\"?]+\.m?js)(\?[^'\"]*)?(['\"])")
DYNAMIC_IMPORT_RE = re.compile(r"(\bimport\s*\(\s*)(['\"])(\.{1,2}/[^'\"?]+\.m?js)(\?[^'\"]*)?(['\"])")


def digest(*names: str) -> str:
    hasher = hashlib.sha256()
    for name in names:
        path = WEB / name if not name.startswith("../") else (WEB / name).resolve()
        if path.is_file():
            hasher.update(path.read_bytes())
    return hasher.hexdigest()[:12]


def module_files() -> list[Path]:
    files = [path for path in WEB.glob("*.mjs") if path.name != "recompiler.worker.js"]
    files.extend(path for path in WEB.glob("*.js") if path.name not in {"sw.js", "recompiler.worker.js"})
    host = WEB / "host"
    if host.is_dir():
        files.extend(host.glob("*.mjs"))
    return files


def stamp_module_graph(build: str) -> int:
    changed = 0
    for path in module_files():
        text = path.read_text(encoding="utf-8")
        updated, count = IMPORT_RE.subn(
            lambda m: f"{m.group(1)}{m.group(2)}{m.group(3)}?v={build}{m.group(5)}", text
        )
        updated, extra = DYNAMIC_IMPORT_RE.subn(
            lambda m: f"{m.group(1)}{m.group(2)}{m.group(3)}?v={build}{m.group(5)}", updated
        )
        count += extra
        if count:
            path.write_text(updated, encoding="utf-8")
            changed += count
    return changed


def stamp_service_worker(build: str) -> None:
    path = WEB / "sw.js"
    if not path.is_file():
        return
    text = path.read_text(encoding="utf-8")
    text = re.sub(r"const VERSION = 'dune-byop-[^']*';", f"const VERSION = 'dune-byop-{build}';", text)
    path.write_text(text, encoding="utf-8")


def main() -> int:
    if not ENTRY.is_file():
        print("stamp: web/index.html is missing", file=sys.stderr)
        return 1
    # The build id must change whenever the runtime or the game-core reference
    # changes, not only when frontend JS does: runtime.wasm/reference/py-package
    # are requested with this id and the service worker caches by URL.
    module_hasher = hashlib.sha256()
    for path in sorted(list(WEB.glob("*.mjs")) + list(WEB.glob("*.js")) + list(WEB.glob("*.css"))
                       + list((WEB / "host").glob("*.mjs")) + list((WEB / "input-feedback").glob("*"))):
        if path.is_file():
            module_hasher.update(path.name.encode())
            module_hasher.update(path.read_bytes())
    build = hashlib.sha256((
        digest("byop-boot.mjs", "shell.js", "app.mjs", "game-ui.mjs",
               "reference.json", "py-src/reference.json",
               "../runtime/wasm/manifest.json", "../runtime/dune-runtime-v2.c.sha256")
        + module_hasher.hexdigest()
    ).encode()).hexdigest()[:12]
    imports = stamp_module_graph(build)
    stamp_service_worker(build)
    html = ENTRY.read_text(encoding="utf-8")
    html = re.sub(r'(src="(?:\./)?byop-boot\.mjs)(\?v=[^"]*)?(")', rf'\1?v={build}\3', html)
    html = re.sub(r'(src="(?:\./)?shell\.js)(\?v=[^"]*)?(")', rf'\1?v={build}\3', html)
    html = re.sub(r"var CURRENT = '[^']*';", f"var CURRENT = 'dune-byop-{build}';", html)
    if 'name="dune-build"' in html:
        html = re.sub(r'<meta name="dune-build" content="[^"]*">',
                      f'<meta name="dune-build" content="{build}">', html, count=1)
    else:
        html = html.replace("<head>", f'<head>\n<meta name="dune-build" content="{build}">', 1)
    ENTRY.write_text(html, encoding="utf-8")
    # The service worker pre-caches exactly the URLs the stamped page requests,
    # so a warm start is served from cache without waiting for the network.
    import shell_assets
    shell_assets.write(WEB)
    print(f"stamp: build {build} -> web/index.html ({imports} import URLs, SW version)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

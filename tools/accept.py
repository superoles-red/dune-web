#!/usr/bin/env python3
"""Single acceptance gate for dune-web.

The point of this script is to make "done" falsifiable. It either produces a
report with every check PASSing, or it exits non-zero. A check that skipped is
never counted as a pass: skipped required work makes the verdict BLOCKED.

Usage:
    python3 tools/accept.py                    # full gate, needs the ROM locally
    python3 tools/accept.py --quick            # static + unit + screens + start
    python3 tools/accept.py --only legacy-start
    python3 tools/accept.py --mode static      # CI-safe, never claims acceptance
    python3 tools/accept.py --promote-baselines --run <run-id> --yes

Results: test-results/accept/<run-id>/{report.json,REPORT.md,logs/,artifacts/,diff/}
Exit: 0 = ACCEPTED, 1 = FAILED, 2 = BLOCKED / NOT VERIFIED, 3 = static-only.
"""
import argparse
import hashlib
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RESULTS = ROOT / "test-results" / "accept"
BASELINES = ROOT / "docs" / "baselines"
ROM_SHA256 = "b1bbe73186e0902fa8b2db0f227bf306e3d6a80fe592f927d1aa9d60c0f335ba"
CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
DEADLINE = int(os.environ.get("ACCEPT_TIMEOUT", "1800"))

BUNDLE_FILES = [
    "web/reference.json",
    "web/py-package.zip",
    "web/runtime/runtime.wasm",
    "web/host/host.mjs",
    "web/vendor/pyodide/pyodide.asm.wasm",
]


def sha256(path):
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for block in iter(lambda: handle.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def git(*args):
    result = subprocess.run(["git"] + list(args), cwd=ROOT, capture_output=True, text=True)
    return result.stdout.strip() if result.returncode == 0 else ""


def find_rom():
    candidates = []
    if os.environ.get("DUNE_ROM"):
        candidates.append(Path(os.environ["DUNE_ROM"]))
    candidates.append(ROOT / ".local" / "wasm-z80" / "http" / "rom.gen")
    for candidate in candidates:
        if candidate.is_file():
            digest = sha256(candidate)
            return candidate, digest, digest == ROM_SHA256
    return None, None, False


def find_baseline_file():
    for candidate in (ROOT / ".local" / "verify" / "dune.c", ROOT / ".local" / "verify" / "build" / "dune.c"):
        if candidate.is_file():
            return candidate
    return None


def pick_python():
    override = os.environ.get("PYTHON")
    if override and Path(override).is_file():
        return override
    for candidate in (Path.home() / ".local" / "bin" / "python3.12",
                      Path("/opt/homebrew/bin/python3.12"),
                      Path("/usr/local/bin/python3.12")):
        if candidate.is_file():
            return str(candidate)
    return sys.executable


def build_checks(args):
    python = pick_python()
    checks = []

    def add(check_id, title, cmd, group="static", required=True, needs=(), env=None,
            artifacts=(), evidence=None):
        checks.append({
            "id": check_id, "title": title, "cmd": cmd, "group": group,
            "required": required, "needs": list(needs), "env": env or {},
            "artifacts": list(artifacts), "evidence": evidence,
        })

    add("no-game-data", "No game data in the repository", [python, "tools/check_no_game_data.py"])
    add("py-compile", "Python sources compile", [python, "-m", "compileall", "-q", "tools", "web/py-src"])
    add("workspace", "Workspace contract (profile, runtime, references)", [python, "tools/check_workspace.py"])
    add("saves", "Save compatibility", ["npm", "test"], group="unit")
    add("input", "Ported input layer",
        ["node", "--test"] + sorted(str(path) for path in (ROOT / "tests" / "input").glob("*.test.mjs")),
        group="unit")
    add("audio", "Host audio", ["node", "--test", "tests/host/audio.test.mjs"], group="unit")
    add("update", "UPDATE GAME build check", ["node", "--test", "tests/host/update.test.mjs"], group="unit")
    add("rom-zip", "ZIP archive with the ROM", ["node", "--test", "tests/host/rom-zip.test.mjs"], group="unit")
    add("wasm-z80", "Z80 emitter", [python, "-m", "unittest", "discover", "-s", "tests/wasm_z80"],
        group="unit", needs=("rom",))
    add("wasm-emitter", "WASM emitter", [python, "-m", "unittest", "discover", "-s", "tests/wasm_emitter"],
        group="unit", needs=("rom",))
    add("wasm-integration", "WASM integration / differential",
        [python, "-m", "unittest", "discover", "-s", "tests/wasm_integration"],
        group="unit", needs=("rom", "baseline"))

    add("browser-smoke", "Browser: ROM -> core -> SHA -> OPFS cache",
        ["node", "tests/browser/smoke.mjs"], group="browser", needs=("rom", "bundle", "chrome"),
        env={"SMOKE_PORT": "4610"},
        artifacts=[("smoke", "test-results/smoke.json"), ("smoke", "test-results/smoke.png")],
        evidence=("smoke.json", "smoke.png"))
    add("browser-screens", "Browser: legacy UI screens",
        ["node", "tests/browser/legacy-screens.mjs"], group="browser", needs=("rom", "bundle", "chrome"),
        env={"LEGACY_PORT": "4611"}, artifacts=[("legacy", "test-results/legacy")],
        evidence=("*.png",))
    add("browser-start", "Browser: campaign start, save, resume, map, reticle",
        ["node", "tests/browser/legacy-start.mjs"], group="browser", needs=("rom", "bundle", "chrome"),
        env={"LEGACY_PORT": "4612", "MAP_PROBE": "1"}, artifacts=[("legacy", "test-results/legacy")],
        evidence=("start.json", "start-01-briefing-end.png", "start-02-mission-map.png",
                  "start-04-resumed.png"))
    add("browser-offline", "Browser: PWA cache and offline reload",
        ["node", "tests/browser/legacy-offline.mjs"], group="browser", needs=("rom", "bundle", "chrome"),
        env={"LEGACY_PORT": "4613"}, artifacts=[("legacy", "test-results/legacy")],
        evidence=("*.png",))
    add("browser-play", "Browser: real gameplay frames, pan, zoom, tap",
        ["node", "tests/browser/play.mjs"], group="browser", needs=("rom", "bundle", "chrome"),
        env={"PLAY_PORT": "4614"}, artifacts=[("play", "test-results/play")],
        evidence=("play.json", "*.png"))
    add("browser-phone", "Browser: phone full-screen map and native flyover presentation",
        ["node", "tests/browser/phone-presentation.mjs"], group="browser", needs=("rom", "bundle", "chrome"),
        env={"PHONE_PORT": "4615"}, artifacts=[("phone", "test-results/phone")],
        evidence=("phone.json", "map-01-fullscreen.png", "map-03-order.png",
                  "flyover-1.png", "movie-01-letterbox.png"))
    add("browser-overscan", "Browser: mission-map overscan at every edge",
        ["node", "tests/browser/overscan.mjs"], group="browser", needs=("rom", "bundle", "chrome"),
        env={"OVERSCAN_PORT": "4616"}, artifacts=[("overscan", "test-results/overscan")],
        evidence=("overscan.json", "01-left.png", "02-right.png", "03-top.png", "04-bottom.png"))
    add("browser-menu-transitions", "Browser: menus/options/pause transitions", ["node", "tests/browser/menu-transitions.mjs"],
        group="browser", needs=("rom", "bundle", "chrome"),
        env={"MENU_PORT": "4626"}, artifacts=[("menu-transitions", "test-results/menu-transitions")],
        evidence=("menu-transitions.json", "02-options.png", "04-pause.png", "06-options-after-pause.png", "08-second-mission.png"))
    add("browser-pause-main", "Browser: fast pause -> main menu",
        ["node", "tests/browser/pause-main.mjs"], group="browser", needs=("rom", "bundle", "chrome"),
        env={"PAUSE_MAIN_PORT": "4624"}, artifacts=[("pause-main", "test-results/pause-main")],
        evidence=("pause-main.json", "01-pause.png", "02-main-menu.png", "03-second-mission.png"))
    add("browser-safearea", "Browser: portrait safe area for the HUD, full-bleed map",
        ["node", "tests/browser/safearea.mjs"], group="browser", needs=("rom", "bundle", "chrome"),
        env={"SAFE_AREA_PORT": "4622"}, artifacts=[("safearea", "test-results/safearea")],
        evidence=("safearea.json", "01-safe-area-map.png", "02-map-in-safe-area.png"))
    add("browser-hud-stability", "Browser: screen-fixed HUD while the map pans",
        ["node", "tests/browser/hud-stability.mjs"], group="browser", needs=("rom", "bundle", "chrome"),
        env={"HUD_STABILITY_PORT": "4627"}, artifacts=[("hud-stability", "test-results/hud-stability")],
        evidence=("hud-stability.json", "01-hud-stable.png"))
    add("browser-startup-latency", "Browser: warm shell start does not wait for the network",
        ["node", "tests/browser/startup-latency.mjs"], group="browser", needs=("bundle", "chrome"),
        env={"STARTUP_PORT": "4628"}, artifacts=[("startup-latency", "test-results/startup-latency")],
        evidence=("startup-latency.json", "01-warm-start.png"))
    add("browser-onboarding", "Browser: install offer and ROM screens (.gen/.zip)",
        ["node", "tests/browser/onboarding.mjs"], group="browser", needs=("rom", "bundle", "chrome"),
        env={"ONBOARD_PORT": "4619"}, artifacts=[("onboarding", "test-results/onboarding")],
        evidence=("onboarding.json", "01-install-ru.png", "04-install-android.png", "05-card.png",
                  "06-rom-help.png", "03-about.png", "08-home-after-zip.png"))

    quick = {"no-game-data", "py-compile", "workspace", "saves", "input", "audio",
             "wasm-z80", "browser-screens", "browser-start"}
    for check in checks:
        if args.quick and check["id"] not in quick:
            check["skipped_by"] = "--quick"
    return checks


def missing_inputs(check, rom, rom_ok, bundle_ok, chrome_ok, baseline):
    missing = []
    for need in check["needs"]:
        if need == "rom" and not (rom_ok and rom):
            missing.append("ROM (DUNE_ROM or .local/wasm-z80/http/rom.gen with the pinned SHA-256)")
        if need == "bundle" and not bundle_ok:
            missing.append("built bundle (npm install && python3 tools/bundle_web.py)")
        if need == "chrome" and not chrome_ok:
            missing.append("Google Chrome at " + CHROME)
        if need == "baseline" and not baseline:
            missing.append("dune-base.c baseline (.local/verify/dune.c)")
    return missing


def run_check(check, run_dir, env_extra):
    log_path = run_dir / "logs" / (check["id"] + ".log")
    log_path.parent.mkdir(parents=True, exist_ok=True)
    started = time.time()
    started_iso = datetime.now(timezone.utc).isoformat()
    env = dict(os.environ)
    env.update(env_extra)
    env.update(check["env"])
    env.setdefault("PYTHONUNBUFFERED", "1")
    status = "PASS"
    note = ""
    output = []
    with open(log_path, "w", encoding="utf-8", errors="replace") as log:
        log.write("$ " + " ".join(check["cmd"]) + "\n")
        try:
            process = subprocess.Popen(
                check["cmd"], cwd=str(ROOT), env=env, stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT, text=True, errors="replace", start_new_session=True)
        except OSError as error:
            log.write(f"failed to start: {error}\n")
            return {"status": "FAIL", "note": f"failed to start: {error}", "log": str(log_path.relative_to(ROOT)),
                    "seconds": 0, "skipped_lines": []}
        try:
            for line in process.stdout:
                log.write(line)
                output.append(line)
                if len(output) > 4000:
                    output = output[-2000:]
            process.wait(timeout=max(1, DEADLINE))
        except subprocess.TimeoutExpired:
            status = "FAIL"
            note = f"timed out after {DEADLINE}s"
            try:
                os.killpg(os.getpgid(process.pid), signal.SIGKILL)
            except OSError:
                pass
            process.wait(timeout=30)
        if process.returncode not in (0, None) and status == "PASS":
            status = "FAIL"
            note = f"exit code {process.returncode}"

    text = "".join(output)
    skipped = [line.strip() for line in text.splitlines()
               if re.search(r"\bSKIPPED\b", line)
               or re.search(r"\.\.\. skipped", line, re.IGNORECASE)
               or re.search(r"\(skipped=[1-9]\d*\)", line)
               or re.search(r"skipped ([1-9]\d*)$", line.strip())]
    hard_skipped = [line for line in skipped if re.search(r"\bSKIPPED\b", line)]
    if status == "PASS" and hard_skipped:
        status = "BLOCKED"
        note = "test reported SKIPPED: " + hard_skipped[-1][:200]
    if status == "PASS" and check["required"] and skipped:
        status = "BLOCKED"
        note = "required work was skipped: " + skipped[-1][:200]
    return {"status": status, "note": note, "log": str(log_path.relative_to(ROOT)),
            "seconds": round(time.time() - started, 1), "skipped_lines": skipped[:20]}


def snapshot_artifacts(check, run_dir, since):
    copied = []
    for name, relative in check["artifacts"]:
        source = ROOT / relative
        if not source.exists():
            continue
        target = run_dir / "artifacts" / check["id"] / name
        target.mkdir(parents=True, exist_ok=True)
        if source.is_dir():
            for item in source.rglob("*"):
                if not item.is_file():
                    continue
                if item.stat().st_mtime + 2 < since:
                    continue
                destination = target / item.relative_to(source)
                destination.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(item, destination)
                copied.append(destination)
        else:
            destination = target / source.name
            shutil.copy2(source, destination)
            copied.append(destination)
    inventory = []
    for item in copied:
        inventory.append({
            "path": str(item.relative_to(run_dir)),
            "bytes": item.stat().st_size,
            "sha256": sha256(item),
        })
    return inventory


def check_evidence(check, run_dir):
    patterns = check.get("evidence") or ()
    if not patterns:
        return []
    base = run_dir / "artifacts" / check["id"]
    problems = []
    for pattern in patterns:
        if pattern.startswith("*"):
            found = list(base.rglob(pattern))
        else:
            found = list(base.rglob(pattern))
        if not found:
            problems.append(f"missing evidence {pattern}")
    for pattern in patterns:
        if pattern == "*.png":
            pngs = list(base.rglob("*.png"))
            if len(pngs) < 1:
                problems.append("no screenshots captured")
    return problems


def load_baseline_manifest():
    path = BASELINES / "manifest.json"
    if not path.is_file():
        return None
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def visual_compare(run_dir, report):
    manifest = load_baseline_manifest()
    if manifest is None:
        return {"status": "NO_BASELINE",
                "note": "docs/baselines/manifest.json is absent; visuals were NOT compared."}
    defaults = manifest.get("defaults", {})
    threshold = int(defaults.get("pixel_delta", 10))
    max_ratio = float(defaults.get("max_ratio", 0.005))
    results = []
    failed = False
    ran = {check["id"] for check in report.get("checks", []) if check.get("status") == "PASS"}
    for suite, suite_config in (manifest.get("suites") or {}).items():
        check_id = suite_config.get("check", "")
        if check_id and check_id not in ran:
            continue
        directory = suite_config.get("dir", "legacy")
        for name, config in (suite_config.get("files") or {}).items():
            baseline = BASELINES / suite / name
            current = run_dir / "artifacts" / check_id / directory / name
            if not baseline.is_file():
                results.append({"suite": suite, "file": name, "status": "FAIL",
                                "note": "baseline file is missing"})
                failed = True
                continue
            if not current.is_file():
                results.append({"suite": suite, "file": name, "status": "FAIL",
                                "note": "current run produced no such screenshot"})
                failed = True
                continue
            diff_path = run_dir / "diff" / suite / (name.replace(".png", ".diff.png"))
            diff_path.parent.mkdir(parents=True, exist_ok=True)
            sys.path.insert(0, str(ROOT / "tools"))
            import pngdiff  # noqa: E402
            ignore = config.get("ignore") or []
            try:
                stats = pngdiff.compare(str(baseline), str(current), threshold, ignore)
                pngdiff.diff_image(str(baseline), str(current), str(diff_path), threshold, ignore)
            except (ValueError, OSError) as error:
                results.append({"suite": suite, "file": name, "status": "FAIL", "note": str(error)})
                failed = True
                continue
            allowed = float(config.get("max_ratio", max_ratio))
            status = "PASS" if (not stats["size_mismatch"] and stats["ratio"] <= allowed) else "FAIL"
            if status == "FAIL":
                failed = True
            results.append({
                "suite": suite, "file": name, "status": status,
                "ratio": round(stats["ratio"], 6), "allowed": allowed,
                "changed": stats["changed"], "pixels": stats["pixels"],
                "bbox": stats["bbox"], "max_delta": stats["max_delta"],
                "diff_image": str(diff_path.relative_to(run_dir)),
                "current": str(current.relative_to(run_dir)),
            })
    return {"status": "FAIL" if failed else "PASS", "results": results,
            "threshold": threshold, "max_ratio": max_ratio}


def promote_baselines(run_id, accepted):
    if not accepted:
        print("Refusing to promote: pass --yes to confirm a human reviewed the run.")
        return 2
    run_dir = RESULTS / run_id
    report_path = run_dir / "report.json"
    if not report_path.is_file():
        print(f"No report at {report_path}")
        return 2
    report = json.loads(report_path.read_text(encoding="utf-8"))
    if report.get("verdict") not in ("ACCEPTED",):
        print(f"Refusing to promote: run verdict is {report.get('verdict')}, not ACCEPTED.")
        return 2
    mapping = {
        "browser-start": ("start", "legacy"),
        "browser-screens": ("screens", "legacy"),
        "browser-play": ("play", "play"),
    }
    suites = {}
    for check_id, (suite, directory) in mapping.items():
        source = run_dir / "artifacts" / check_id / directory
        if not source.is_dir():
            continue
        files = {}
        for item in sorted(source.glob("*.png")):
            destination = BASELINES / suite / item.name
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(item, destination)
            files[item.name] = {"sha256": sha256(destination), "bytes": destination.stat().st_size}
        if files:
            suites[suite] = {"check": check_id, "dir": directory, "files": files}
    if not suites:
        print("No screenshots found in the run to promote.")
        return 2
    BASELINES.mkdir(parents=True, exist_ok=True)
    manifest = {
        "version": 1,
        "created": datetime.now(timezone.utc).isoformat(),
        "commit": report.get("commit", ""),
        "run": run_id,
        "approved_by": "human (--yes)",
        "defaults": {"pixel_delta": 10, "max_ratio": 0.005},
        "suites": suites,
    }
    (BASELINES / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    print(f"Baselines promoted from {run_id}: {sum(len(s['files']) for s in suites.values())} images")
    return 0


def write_report(run_dir, report):
    lines = []
    lines.append(f"# Acceptance run {report['run_id']}")
    lines.append("")
    lines.append(f"- Verdict: **{report['verdict']}**")
    lines.append(f"- Commit: `{report['commit']}`{' (dirty working tree)' if report['dirty'] else ''}")
    lines.append(f"- Started: {report['started']}")
    lines.append(f"- Duration: {report['duration_seconds']} s")
    if report.get("rom"):
        lines.append(f"- ROM: `{report['rom']['path']}` sha256 `{report['rom']['sha256']}`"
                     f"{'' if report['rom']['pinned'] else ' (NOT the pinned dump)'}")
    lines.append("")
    lines.append("## Checks")
    lines.append("")
    lines.append("| Check | Status | Seconds | Note | Log |")
    lines.append("|---|---|---|---|---|")
    for check in report["checks"]:
        note = check.get("note", "")
        log_path = ROOT / check["log"] if check["log"] else None
        log = f"[log]({os.path.relpath(log_path, run_dir)})" if log_path and log_path.exists() else "-"
        lines.append(f"| {check['title']} | {check['status']} | {check['seconds']} | {note} | {log} |")
    lines.append("")
    if report.get("visual"):
        visual = report["visual"]
        lines.append("## Visual comparison")
        lines.append("")
        if visual.get("status") == "NO_BASELINE":
            lines.append("No committed baseline: visuals were not compared.")
        else:
            lines.append(f"Threshold: per-channel delta > {visual['threshold']}; "
                         f"allowed changed pixels {visual['max_ratio'] * 100:.2f}%.")
            lines.append("")
            lines.append("| Suite | Screenshot | Status | Changed | Diff |")
            lines.append("|---|---|---|---|---|")
            for item in visual.get("results", []):
                if "ratio" in item:
                    changed = f"{item['ratio'] * 100:.2f}% ({item['changed']} px)"
                else:
                    changed = "-"
                diff = f"[diff]({item['diff_image']})" if item.get("diff_image") else "-"
                lines.append(f"| {item['suite']} | {item['file']} | {item['status']} | {changed} | {diff} |")
    lines.append("")
    lines.append("## What this run proves")
    lines.append("")
    passed = [check["title"] for check in report["checks"] if check["status"] == "PASS"]
    for title in passed:
        lines.append(f"- PASS: {title}")
    not_verified = [check["title"] for check in report["checks"] if check["status"] != "PASS"]
    if not_verified:
        lines.append("")
        lines.append("## What this run does NOT prove")
        lines.append("")
        for title in not_verified:
            lines.append(f"- NOT VERIFIED: {title}")
    if report.get("uncovered"):
        lines.append("")
        lines.append("## Not covered by this gate")
        lines.append("")
        for item in report["uncovered"]:
            lines.append(f"- {item}")
    (run_dir / "REPORT.md").write_text("\n".join(lines) + "\n", encoding="utf-8")


def main():
    parser = argparse.ArgumentParser(description="dune-web acceptance gate")
    parser.add_argument("--mode", choices=["full", "static"], default="full")
    parser.add_argument("--quick", action="store_true", help="static, unit and the main player path only")
    parser.add_argument("--only", action="append", default=[], help="run only these check ids")
    parser.add_argument("--visual", action="store_true", help="compare screenshots even with --only")
    parser.add_argument("--promote-baselines", action="store_true")
    parser.add_argument("--run", default="")
    parser.add_argument("--yes", action="store_true")
    parser.add_argument("--keep", type=int, default=10, help="keep the newest N run directories")
    args = parser.parse_args()

    if args.promote_baselines:
        return promote_baselines(args.run, args.yes)

    RESULTS.mkdir(parents=True, exist_ok=True)
    rom, rom_sha, rom_ok = find_rom()
    baseline = find_baseline_file()
    bundle_ok = all((ROOT / item).is_file() for item in BUNDLE_FILES)
    chrome_ok = Path(CHROME).is_file()
    commit = git("rev-parse", "--short", "HEAD") or "unknown"
    dirty = bool(git("status", "--porcelain"))
    run_id = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ") + "-" + commit + ("-dirty" if dirty else "")
    run_dir = RESULTS / run_id
    (run_dir / "logs").mkdir(parents=True, exist_ok=True)
    print(f"acceptance run {run_id}")
    print(f"  rom={rom if rom else 'MISSING'} pinned={rom_ok} bundle={bundle_ok} chrome={chrome_ok} "
          f"baseline={baseline if baseline else 'MISSING'}")

    env_extra = {}
    if rom:
        env_extra["DUNE_ROM"] = str(rom)
    if baseline:
        env_extra["DUNE_BASELINE"] = str(baseline)

    checks = build_checks(args)
    if args.mode == "static":
        checks = [check for check in checks if check["group"] == "static"
                  or (check["group"] == "unit" and check["id"] in ("saves", "input", "audio"))]
    if args.only:
        checks = [check for check in checks if check["id"] in args.only]

    report = {
        "run_id": run_id, "started": datetime.now(timezone.utc).isoformat(),
        "commit": commit, "dirty": dirty, "mode": args.mode, "quick": args.quick,
        "rom": {"path": str(rom), "sha256": rom_sha, "pinned": rom_ok} if rom else None,
        "checks": [], "verdict": "PENDING", "visual": None,
    }
    verdict_blocked = False
    verdict_failed = False
    for check in checks:
        if check.get("skipped_by"):
            report["checks"].append({"id": check["id"], "title": check["title"], "status": "SKIPPED",
                                     "note": check["skipped_by"], "seconds": 0, "log": "",
                                     "skipped_lines": []})
            continue
        missing = missing_inputs(check, rom, rom_ok, bundle_ok, chrome_ok, baseline)
        if missing:
            status = "BLOCKED" if check["required"] else "SKIPPED"
            report["checks"].append({"id": check["id"], "title": check["title"], "status": status,
                                     "note": "missing: " + "; ".join(missing), "seconds": 0, "log": "",
                                     "skipped_lines": []})
            print(f"[{status}] {check['id']}: missing {', '.join(missing)}")
            if check["required"]:
                verdict_blocked = True
            continue
        print(f"[RUN ] {check['id']} ...", flush=True)
        started_wall = time.time() - 2
        result = run_check(check, run_dir, env_extra)
        artifacts = snapshot_artifacts(check, run_dir, started_wall)
        evidence_problems = check_evidence(check, run_dir) if result["status"] == "PASS" else []
        if evidence_problems:
            result["status"] = "FAIL"
            result["note"] = "; ".join(evidence_problems)
        result.update({"id": check["id"], "title": check["title"], "artifacts": artifacts})
        report["checks"].append(result)
        print(f"[{result['status']}] {check['id']} {result['seconds']}s {result['note']}")
        if result["status"] == "BLOCKED":
            verdict_blocked = True
        elif result["status"] in ("FAIL",):
            verdict_failed = True

    if args.mode == "full" and (not args.only or args.visual):
        report["visual"] = visual_compare(run_dir, report)
        if report["visual"].get("status") == "FAIL":
            verdict_failed = True

    report["uncovered"] = [
        "Safari/WebKit real build (tests/browser/webkit-legacy.mjs) — run manually before release",
        "Live GitHub Pages deploy and old-site credits checkpoint (tests/browser/legacy-credits.mjs)",
        "Building console / context HUD actions: the pre-BYOP test was removed, a legacy-UI test is still needed",
        "Native defeat flyover: the controlled fixture in phone-presentation drives victory; defeat shares the same presentation path but is not gated",
        "soak/continue/stale-cache suites are not part of this gate yet",
    ]
    if args.mode == "static":
        report["verdict"] = "STATIC-ONLY (NOT ACCEPTED)"
    elif verdict_failed:
        report["verdict"] = "FAILED"
    elif verdict_blocked:
        report["verdict"] = "BLOCKED (not verified)"
    else:
        report["verdict"] = "ACCEPTED"
    report["duration_seconds"] = round((datetime.now(timezone.utc) - datetime.fromisoformat(
        report["started"])).total_seconds(), 1)
    report["finished"] = datetime.now(timezone.utc).isoformat()

    (run_dir / "report.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    write_report(run_dir, report)
    latest = RESULTS / "latest"
    try:
        if latest.is_symlink() or latest.exists():
            latest.unlink()
        latest.symlink_to(run_id, target_is_directory=True)
    except OSError:
        pass

    runs = sorted([path for path in RESULTS.iterdir() if path.is_dir() and path.name != "latest"])
    for stale in runs[:-max(1, args.keep)]:
        shutil.rmtree(stale, ignore_errors=True)

    print("")
    print(f"VERDICT: {report['verdict']}")
    print(f"report: {run_dir / 'REPORT.md'}")
    if report["verdict"] == "ACCEPTED":
        return 0
    if report["verdict"].startswith("STATIC-ONLY"):
        return 3
    if report["verdict"].startswith("BLOCKED"):
        return 2
    return 1


if __name__ == "__main__":
    sys.exit(main())

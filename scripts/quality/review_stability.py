"""Check a run-stability.sh evidence directory without touching the workload."""
import argparse
from datetime import datetime
import json
from pathlib import Path
import time

CYCLES = 24
SLOT = 1200
MIB = 1024 * 1024


def review(rows, mode, code):
    if code is not None and code != 0:
        raise ValueError(f"runner exited {code}")
    phases = ["start"] + ["cycle"] * CYCLES + ["end", "summary"]
    if [row["phase"] for row in rows] != phases[:len(rows)]:
        raise ValueError("unexpected sample order or count")
    if code == 0 and len(rows) != len(phases):
        raise ValueError("missing final evidence")
    previous = 0
    for index, row in enumerate(rows):
        cycle = min(index, CYCLES)
        stamp = datetime.fromisoformat(row["at"].replace("Z", "+00:00")).timestamp()
        if stamp < previous:
            raise ValueError("timestamps moved backwards")
        previous = stamp
        if index == 0:
            start = stamp
        expected = min(max(index - 1, 0), CYCLES) * SLOT
        if mode == "overnight" and abs(stamp - start - expected) >= 300:
            raise ValueError(f"sample {index} outside its overnight slot")
        if row["phase"] == "summary":
            if row["mode"] != mode or row["cycles"] != CYCLES:
                raise ValueError("wrong workload or cycle count")
            for field in ("heap", "rss"):
                if row[field + "GrowthAfterWarmup"] != rows[-2][field] - rows[4][field]:
                    raise ValueError(f"{field} delta inconsistent with measurements")
            if row["heapGrowthAfterWarmup"] >= 32 * MIB:
                raise ValueError("retained heap reached 32 MiB after warmup")
        else:
            if (row["cycle"], row["tasks"], row["prompts"], row["unfinished"]) != (cycle, cycle, 2 * cycle, 0):
                raise ValueError(f"task or call count mismatch at sample {index}")
            if min(row["heap"], row["rss"]) <= 0:
                raise ValueError(f"invalid memory sample {index}")

    if not rows:
        return "Waiting for first sample."
    last = rows[min(len(rows) - 1, CYCLES + 1)]
    lines = [f"Through {last['at']} · {last['cycle']}/{CYCLES} cycles · "
             f"{last['tasks']} tasks · {last['prompts']} model calls · {last['unfinished']} unfinished."]
    if len(rows) > 4:
        lines.append("| MiB | Start | Cycle 4 | Latest | Change since cycle 4 |\n|---|---:|---:|---:|---:|")
        for field, name in (("heap", "JS heap"), ("rss", "Resident memory")):
            first, warm, now = [r[field] / MIB for r in (rows[0], rows[4], last)]
            lines[-1] += f"\n| {name} | {first:.2f} | {warm:.2f} | {now:.2f} | {now-warm:+.2f} |"
        lines.append(f"Task history grew by {last['tasks'] - 4} records after cycle four. "
                     "The 32 MiB threshold applies to final heap growth. Resident memory is reported separately.")
    return "\n\n".join(lines)


def inspect(folder, mode):
    exit_path = folder / "exit-code.txt"
    try:
        code = int(exit_path.read_text()) if exit_path.exists() else None
        samples = (folder / "samples.jsonl").read_text()
        # Ignore an in-flight line only while the runner is active.
        if code is None and not samples.endswith("\n"):
            samples = samples.rpartition("\n")[0]
        details = review([json.loads(s) for s in samples.splitlines()], mode, code)
        return ("Passed" if code == 0 else "Pending"), details
    except (ValueError, KeyError, TypeError, OSError) as error:
        return "Failed", str(error)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=["overnight", "accelerated"])
    parser.add_argument("folder", type=Path)
    parser.add_argument("--watch", action="store_true", help="update review.md until exit or timeout")
    args = parser.parse_args()
    deadline = time.monotonic() + 9 * 3600
    while True:
        status, details = inspect(args.folder, args.mode)
        if status == "Pending" and time.monotonic() >= deadline:
            status, details = "Blocked", "No exit code after nine hours of monitoring.\n\n" + details
        report = f"# Stability review · {args.mode}\n\n**{status}**\n\n{details}\n"
        if args.watch:
            temp = args.folder / "review.tmp"
            temp.write_text(report)
            temp.replace(args.folder / "review.md")
        if status != "Pending" or not args.watch:
            print(report)
            raise SystemExit({"Passed": 0, "Failed": 1}.get(status, 2))
        time.sleep(60)

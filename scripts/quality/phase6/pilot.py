"""Score voluntary, de-identified local records. This tool never contacts participants."""

import argparse
import csv
import hashlib
import json
import re
from datetime import date
from pathlib import Path

HEADERS = {
    "sessions": [
        "session",
        "candidate",
        "first_day",
        "consent",
        "first_time",
        "fresh_profile",
        "ready",
        "coached",
        "install_seconds",
        "model_seconds",
        "open_seconds",
        "verified",
    ],
    "followup": [
        "session",
        "recorded_on",
        "independent_dates",
        "keep_task",
        "double_checked",
        "switched",
        "workaround",
    ],
    "issues": ["session", "observed_on", "kind", "area", "observation"],
}
CRITICAL = {"privacy", "data_loss", "approval", "false_status", "duplicate"}
KINDS = CRITICAL | {"workflow", "accessibility", "performance", "setup", "other"}


def initialise(folder):
    folder.mkdir(parents=True, exist_ok=True)
    paths = {key: folder / (key + ".csv") for key in HEADERS}
    if any(path.exists() for path in paths.values()):
        raise FileExistsError(
            "Use an empty study folder. Existing observations are never overwritten."
        )
    for name, path in paths.items():
        with path.open("x", newline="", encoding="utf-8") as out:
            csv.writer(out, lineterminator="\n").writerow(HEADERS[name])


def rows(folder, table):
    with (folder / (table + ".csv")).open(newline="", encoding="utf-8-sig") as handle:
        reader = csv.DictReader(handle, strict=True)
        if reader.fieldnames != HEADERS[table]:
            raise ValueError(f"Unexpected {table} header")
        for raw in reader:
            if None in raw or None in raw.values():
                raise ValueError(
                    f"{table} line {reader.line_num} has missing or extra fields"
                )
            yield {k: v.strip() for k, v in raw.items()}


def require(test, message):
    if not test:
        raise ValueError(message)


def day(value, today):
    try:
        parsed = date.fromisoformat(value)
    except ValueError:
        raise ValueError("Use an observed date in YYYY-MM-DD format") from None
    require(
        parsed.isoformat() == value and parsed <= today,
        "Use an observed date in YYYY-MM-DD format",
    )
    return parsed


def evaluate(folder, candidate, today):
    require(re.fullmatch("[a-f0-9]{64}", candidate), "Invalid candidate fingerprint")
    starts = {}
    followups = set()
    first_results = return_users = 0
    for record in rows(folder, "sessions"):
        sid = record["session"]
        require(
            re.fullmatch("P(0[1-9]|10)", sid) and sid not in starts,
            "Invalid or duplicate participant",
        )
        require(
            record["candidate"] == candidate,
            "Candidate mismatch. Separate different builds.",
        )
        require(
            record["consent"] == record["first_time"] == "yes",
            "Only consenting first-time users qualify",
        )
        starts[sid] = day(record["first_day"], today)
        for field in ("fresh_profile", "ready", "coached", "verified"):
            require(record[field] in ("yes", "no"), f"{sid} missing yes/no for {field}")
        for field in ("install_seconds", "model_seconds", "open_seconds"):
            value = record[field]
            require(
                not value or re.fullmatch("[0-9]+", value), f"{sid} invalid {field}"
            )
        if record["verified"] == "yes":
            require(record["open_seconds"], f"{sid} needs time to the verified file")
            first_results += int(
                record["coached"] == "no"
                and record["ready"] == "yes"
                and record["fresh_profile"] == "yes"
                and int(record["open_seconds"]) <= 300
            )

    for row in rows(folder, "followup"):
        sid = row["session"]
        require(
            sid in starts and sid not in followups, "Unknown or duplicate follow-up"
        )
        require(
            (day(row["recorded_on"], today) - starts[sid]).days >= 14,
            f"{sid} must finish 14 days before follow-up",
        )
        days = [day(d, today) for d in row["independent_dates"].split()]
        require(len(days) == len(set(days)), f"{sid} duplicate day")
        require(
            all(7 <= (d - starts[sid]).days < 14 for d in days),
            f"{sid} date outside week two",
        )
        followups.add(sid)
        task = re.sub(r"[\W_]+", "", row["keep_task"].casefold())
        named = task not in {
            "",
            "none",
            "na",
            "no",
            "unknown",
            "tbd",
            "nothing",
            "notapplicable",
        }
        return_users += int(len(days) >= 3 and named)

    critical = set()
    issues = 0
    for row in rows(folder, "issues"):
        sid = row["session"]
        require(sid in starts, "Issue has no corresponding session")
        require(
            day(row["observed_on"], today) >= starts[sid], f"{sid} issue before session"
        )
        require(
            row["kind"] in KINDS and row["area"] and row["observation"],
            f"{sid} incomplete issue",
        )
        issues += 1
        if row["kind"] in CRITICAL:
            critical.add(row["kind"])

    status = "PENDING"
    if critical:
        status = "HOLD"
    elif len(followups) == 10:
        status = (
            "TARGETS_MET"
            if first_results >= 9 and return_users >= 7
            else "BELOW_TARGET"
        )
    return {
        "candidate": candidate,
        "status": status,
        "participants": len(starts),
        "followups": len(followups),
        "first_results": first_results,
        "return_users": return_users,
        "issues": issues,
        "critical": sorted(critical),
        "missing_followups": len(starts) - len(followups),
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    parser.add_argument(
        "--init", action="store_true", help="Create three empty logs and stop"
    )
    parser.add_argument("--manifest", type=Path, help="Frozen candidate.sha256 file")
    args = parser.parse_args()
    try:
        if args.init:
            initialise(args.folder)
            raise SystemExit(0)
        if not args.manifest:
            parser.error("supply --manifest to score the pilot")
        fingerprint = hashlib.sha256(args.manifest.read_bytes()).hexdigest()
        report = evaluate(args.folder, fingerprint, date.today())
        print(json.dumps(report, indent=2))
        raise SystemExit({"PENDING": 2, "TARGETS_MET": 0}.get(report["status"], 1))
    except (ValueError, csv.Error, OSError) as exc:
        parser.exit(3, f"Cannot score pilot. {exc}\n")

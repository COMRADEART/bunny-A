"""Score one attended Mac study. A result here never changes the app default."""
import csv
import sys
from pathlib import Path

LOG = Path(__file__).resolve().parents[2] / "docs/ux/phase2/sessions.csv"
FIELDS = ("session layout window model first_click hesitation wrong_turns vocabulary hints "
          "found_approval saved_correct_update opened_result seconds stop_access approval_access blocker").split()
TASKS = ("found_approval", "saved_correct_update", "opened_result")
ACCESS = ("stop_access", "approval_access")


def score(stream):
    rows = csv.DictReader(stream, strict=True)
    if rows.fieldnames != FIELDS:
        raise ValueError("Unexpected session log header")
    counts = {"classic": 0, "preview": 0}
    wins = dict.fromkeys(counts, 0)
    ids = set()
    lost = 0
    for row in rows:
        def require(ok, reason):
            if not ok:
                raise ValueError(f"Line {rows.line_num} — {reason}")

        require(None not in row and None not in row.values(), "wrong number of fields")
        data = {key: value.strip().lower() for key, value in row.items()}
        layout = data["layout"]
        require(layout in counts, "expected classic or preview")
        require(counts[layout] < 5, "use one five-person cohort per layout")
        require(data["session"] not in ids, "duplicate session ID")
        ids.add(data["session"])
        require(all(data[k] for k in FIELDS if k not in ("seconds", "blocker")), "missing observation")
        require(data["hints"] in ("yes", "no"), "record whether hints were given")
        for key in TASKS + ACCESS:
            require(data[key] in ("yes", "no", "blocked"), f"invalid {key}")
        if any(data[k] == "blocked" for k in TASKS + ACCESS):
            require(data["blocker"], "describe the blocker")
        if data["seconds"] or data["saved_correct_update"] == "yes":
            require(data["seconds"].isdecimal(), "record whole seconds to a correct file")
        counts[layout] += 1
        if any(data[k] != "yes" for k in ACCESS):
            lost += 1
        if data["hints"] == "no" and not data["blocker"] and all(data[k] == "yes" for k in TASKS):
            wins[layout] += 1

    status = "PENDING"
    if lost or (counts["preview"] == 5 and wins["preview"] < 4):
        status = "BLOCKED"
    elif counts["classic"] == counts["preview"] == 5:
        status = "PASS"
    return status, counts, wins, lost


if __name__ == "__main__":
    try:
        with LOG.open(encoding="utf-8-sig", newline="") as stream:
            result, counts, wins, lost = score(stream)
    except (ValueError, csv.Error, OSError) as exc:
        sys.exit(f"INVALID — {exc}")
    for layout in counts:
        print(f"{layout} — {counts[layout]}/5 observed, {wins[layout]} unassisted successes")
    print(f"{result} — attended study only. {lost} sessions with missing or blocked access.")
    print("Check keyboard and VoiceOver separately before considering rollout.")
    sys.exit(0 if result == "PASS" else 2)

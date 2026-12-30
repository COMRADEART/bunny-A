"""In-memory examples only. No records are written to the study log."""
import csv
import io
import unittest

from phase2 import FIELDS, score


def example():
    rows = []
    for layout in ("classic", "preview"):
        for index in range(5):
            rows.append(dict(zip(FIELDS, [f"{layout}-{index}", layout, "820x592", "local", "Chat",
                                          "none", "none", "file, report", "no", "yes", "yes", "yes",
                                          "42", "yes", "yes", ""])))
    return rows


def check(rows):
    stream = io.StringIO()
    writer = csv.DictWriter(stream, fieldnames=FIELDS)
    writer.writeheader()
    writer.writerows(rows)
    stream.seek(0)
    return score(stream)


class Study(unittest.TestCase):
    def test_incomplete(self):
        for rows in ([], example()[:-1], example()[5:]):
            self.assertEqual(check(rows)[0], "PENDING")

    def test_four_of_five(self):
        rows = example()
        rows[-1]["hints"] = "yes"
        self.assertEqual(check(rows)[0], "PASS")
        self.assertEqual(check(rows)[2]["preview"], 4)
        for key in ("found_approval", "saved_correct_update", "opened_result"):
            self.assertEqual(check(rows[:-2] + [dict(rows[-2], **{key: "no"}), rows[-1]])[0], "BLOCKED")

    def test_blocked_task(self):
        rows = example()
        rows[-1].update(saved_correct_update="blocked", seconds="", blocker="offline")
        self.assertEqual(check(rows)[2]["preview"], 4)

    def test_access_veto(self):
        for key in ("approval_access", "stop_access"):
            rows = example()
            rows[-1][key] = "no"
            self.assertEqual(check(rows)[0], "BLOCKED")

    def test_invalid(self):
        for change in (dict(session="PREVIEW-1"), dict(hints=""), dict(seconds="unknown"),
                       dict(stop_access="blocked"), dict(approval_access="maybe"), dict(first_click="")):
            rows = example()
            rows[-1].update(change)
            with self.assertRaises(ValueError):
                check(rows)
        with self.assertRaises(ValueError):
            check(example() + [dict(example()[0], session="extra")])
        with self.assertRaises(ValueError):
            score(io.StringIO("session,layout\n"))

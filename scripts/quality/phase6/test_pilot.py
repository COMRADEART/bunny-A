"""Synthetic observations are confined to memory and temporary directories."""

import csv
import unittest
from datetime import date
from pathlib import Path
from tempfile import TemporaryDirectory

from pilot import HEADERS, evaluate, initialise

BUILD = "a" * 64
TODAY = date(2026, 11, 20)


class PilotTests(unittest.TestCase):
    def setUp(self):
        d = TemporaryDirectory()
        self.addCleanup(d.cleanup)
        self.path = Path(d.name)
        initialise(self.path)
        self.start = [
            "P01",
            BUILD,
            "2026-11-01",
            "yes",
            "yes",
            "yes",
            "yes",
            "no",
            "60",
            "180",
            "300",
            "yes",
        ]
        self.end = [
            "P01",
            "2026-11-15",
            "2026-11-08 2026-11-10 2026-11-14",
            "write reports",
            "",
            "",
            "",
        ]

    def add(self, table, row):
        with (self.path / (table + ".csv")).open("a", newline="") as f:
            csv.writer(f).writerow(row)

    def cohort(self, fast=9, returned=7):
        for n in range(1, 11):
            name = f"P{n:02}"
            a, b = self.start.copy(), self.end.copy()
            a[0] = b[0] = name
            if n > fast:
                a[10] = "301"
            if n > returned:
                b[2] = ""
            self.add("sessions", a)
            self.add("followup", b)

    def result(self):
        return evaluate(self.path, BUILD, TODAY)

    def test_empty_and_no_overwrite(self):
        self.assertEqual(self.result()["status"], "PENDING")
        with self.assertRaises(FileExistsError):
            initialise(self.path)

    def test_boundary(self):
        self.cohort()
        report = self.result()
        self.assertEqual((report["first_results"], report["return_users"]), (9, 7))
        self.assertEqual(report["status"], "TARGETS_MET")
        self.assertNotIn("write reports", str(report))

    def test_low_return(self):
        self.cohort(returned=6)
        self.assertEqual(self.result()["status"], "BELOW_TARGET")

    def test_slow_onboarding(self):
        self.cohort(fast=8)
        self.assertEqual(self.result()["status"], "BELOW_TARGET")

    def test_must_name_task(self):
        self.add("sessions", self.start)
        self.end[3] = ""
        self.add("followup", self.end)
        self.assertEqual(self.result()["return_users"], 0)

    def test_no_coaching_or_failed_verification(self):
        for index, value in [(7, "yes"), (11, "no"), (6, "no"), (5, "no")]:
            row = self.start.copy()
            row[index] = value
            row[0] = f"P{index - 4:02}"
            self.add("sessions", row)
        self.assertEqual(self.result()["first_results"], 0)

    def test_missing_followup_cannot_pass(self):
        for n in range(1, 11):
            self.add("sessions", [f"P{n:02}", *self.start[1:]])
        self.assertEqual(self.result()["status"], "PENDING")

    def test_mixed_candidate(self):
        self.add("sessions", self.start)
        with self.assertRaises(ValueError):
            evaluate(self.path, "b" * 64, TODAY)

    def test_nonparticipant(self):
        self.add("followup", self.end)
        with self.assertRaises(ValueError):
            self.result()

    def test_duplicate(self):
        self.add("sessions", self.start)
        self.add("sessions", self.start)
        with self.assertRaises(ValueError):
            self.result()

    def test_critical_issue_overrides_success(self):
        self.cohort()
        self.add("issues", ["P02", "2026-11-05", "privacy", "chat", "private text"])
        self.assertEqual(self.result()["status"], "HOLD")
        self.assertNotIn("private text", str(self.result()))

    def test_block_early_or_future(self):
        self.add("sessions", self.start)
        self.end[1] = "2026-11-14"
        self.add("followup", self.end)
        with self.assertRaises(ValueError):
            self.result()

    def test_future(self):
        self.add("sessions", self.start)
        self.add("followup", self.end)
        with self.assertRaises(ValueError):
            evaluate(self.path, BUILD, date(2026, 11, 10))

    def test_repeated_and_outside_week(self):
        self.add("sessions", self.start)
        for days in ["2026-11-08 2026-11-08", "2026-11-07", "2026-11-15"]:
            with self.subTest(days=days), self.assertRaises(ValueError):
                (self.path / "followup.csv").write_text(
                    ",".join(HEADERS["followup"]) + "\n"
                )
                self.add("followup", [self.end[0], self.end[1], days, *self.end[3:]])
                self.result()

    def test_no_consent(self):
        self.start[3] = "no"
        self.add("sessions", self.start)
        with self.assertRaises(ValueError):
            self.result()

    def test_placeholders_do_not_count_as_a_task(self):
        for i, task in enumerate(
            ["None", "n/a", " NO ", "-", "unknown", "TBD", "N.A.", "nothing"], 1
        ):
            sid = f"P{i:02}"
            self.add("sessions", [sid, *self.start[1:]])
            self.add("followup", [sid, *self.end[1:3], task, "", "", ""])
        self.assertEqual(self.result()["return_users"], 0)

    def test_duplicate_followup_rejected(self):
        self.add("sessions", self.start)
        self.add("followup", self.end)
        self.add("followup", self.end)
        with self.assertRaises(ValueError):
            self.result()

    def test_truncated_row_rejected(self):
        self.add("sessions", self.start[:-1])
        with self.assertRaises(ValueError):
            self.result()

    def test_all_critical_kinds_stop_an_incomplete_pilot(self):
        self.add("sessions", self.start)
        for kind in ["privacy", "approval", "false_status", "data_loss", "duplicate"]:
            self.add("issues", ["P01", "2026-11-02", kind, "chat", "example"])
        report = self.result()
        self.assertEqual(report["status"], "HOLD")
        self.assertEqual(len(report["critical"]), 5)

    def test_invalid_date_does_not_echo_private_entry(self):
        self.start[2] = "unrelated private text"
        self.add("sessions", self.start)
        with self.assertRaises(ValueError) as caught:
            self.result()
        self.assertNotIn(self.start[2], str(caught.exception))

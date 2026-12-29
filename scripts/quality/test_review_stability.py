from datetime import datetime, timezone
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from review_stability import inspect, review, MIB


class ReviewTests(unittest.TestCase):
    def setUp(self):
        self.rows = []
        for i, phase in enumerate(["start"] + ["cycle"] * 24 + ["end", "summary"]):
            cycle = min(i, 24)
            at = datetime.fromtimestamp(max(0, min(i - 1, 24)) * 1200, timezone.utc)
            self.rows.append(dict(phase=phase, cycle=cycle, tasks=cycle, prompts=cycle * 2,
                                  unfinished=0, heap=100 + cycle, rss=200, at=at.isoformat()))
        self.rows[-1].update(mode="overnight", cycles=24, heapGrowthAfterWarmup=20, rssGrowthAfterWarmup=0)

    def test_complete(self):
        self.assertIn("24/24 cycles", review(self.rows, "overnight", 0))

    def test_in_progress_and_exit(self):
        with TemporaryDirectory() as path:
            folder = Path(path)
            samples = folder / "samples.jsonl"
            data = "\n".join(map(json.dumps, self.rows)) + "\n"
            samples.write_text(data + '{"pha')
            self.assertEqual(inspect(folder, "overnight")[0], "Pending")
            (folder / "exit-code.txt").write_text("0\n")
            self.assertEqual(inspect(folder, "overnight")[0], "Failed")
            samples.write_text(data)
            self.assertEqual(inspect(folder, "overnight")[0], "Passed")
            (folder / "exit-code.txt").write_text("1\n")
            self.assertEqual(inspect(folder, "overnight")[0], "Failed")

    def test_summary_alone_does_not_pass(self):
        with TemporaryDirectory() as path:
            folder = Path(path)
            (folder / "samples.jsonl").write_text("\n".join(map(json.dumps, self.rows)) + "\n")
            self.assertEqual(inspect(folder, "overnight")[0], "Pending")

    def test_incomplete_and_duplicate(self):
        for rows in [self.rows[:-1], self.rows[:4] + self.rows[3:], self.rows[1:]]:
            with self.assertRaises(ValueError):
                review(rows, "overnight", 0)

    def test_counts(self):
        for field in ["cycle", "tasks", "prompts", "unfinished"]:
            with self.subTest(field=field), self.assertRaises(ValueError):
                rows = self.rows.copy()
                rows[3] = dict(rows[3], **{field: 1})
                review(rows, "overnight", 0)

    def test_accelerated_is_separate(self):
        for row in self.rows:
            row["at"] = self.rows[0]["at"]
        self.rows[-1]["mode"] = "accelerated"
        self.assertIn("24/24", review(self.rows, "accelerated", 0))
        with self.assertRaises(ValueError):
            review(self.rows, "overnight", 0)

    def test_bad_summary(self):
        self.rows[-1]["rssGrowthAfterWarmup"] = 99
        with self.assertRaisesRegex(ValueError, "rss"):
            review(self.rows, "overnight", 0)

    def test_heap_limit(self):
        self.rows[-2]["heap"] = self.rows[4]["heap"] + 32 * MIB
        self.rows[-1]["heapGrowthAfterWarmup"] = 32 * MIB
        with self.assertRaisesRegex(ValueError, "32 MiB"):
            review(self.rows, "overnight", 0)

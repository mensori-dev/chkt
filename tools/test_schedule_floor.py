from copy import deepcopy
import unittest
from build import check_day, count_lessons


class ScheduleFloorTest(unittest.TestCase):
    def setUp(self):
        self.short = {"file": "5_pyatnica.pdf", "date": "2026-12-25",
                      "groups": {f"G-{i}": [{"n": 1, "time": "08:00-09:30", "subject": "Algebra"}
                                             for _ in range(1 + (i < 27))] for i in range(43)}}
        self.thu = deepcopy(self.short)
        self.thu.update(file="4_chetverg.pdf", date="2026-12-24")
        for lessons in self.thu["groups"].values():
            lessons.append(dict(lessons[0]))
        self.prior = [self.thu]

    def test_exact_boundaries_and_regular_day(self):
        self.assertEqual(count_lessons(self.short), 70)
        self.assertIsNone(check_day(self.short, self.prior))
        self.assertIsNone(check_day(self.thu))
        self.short["groups"]["G-0"].pop()
        self.assertIsNotNone(check_day(self.short, self.prior))
        for size in (70, 79, 80):
            groups = self.short["groups"]
            for i, g in enumerate(groups):
                groups[g] = [{"n": 1, "time": "08:00-09:30", "subject": "Algebra"}]*(1+(i<size-43))
            self.short.update(date="2026-12-24", file="4_chetverg.pdf")
            self.assertEqual(check_day(self.short, self.prior) is None, size==80)

    def test_needs_same_week_and_actual_group_set(self):
        self.assertIsNotNone(check_day(self.short, []))
        self.thu["date"] = "2026-12-17"
        self.assertIsNotNone(check_day(self.short, self.prior))
        self.thu["date"] = "2026-12-24"
        self.short["groups"]["other"] = self.short["groups"].pop("G-0")
        self.assertIsNotNone(check_day(self.short, self.prior))
        self.short["groups"]["G-1"] += self.short["groups"].pop("other")
        self.assertEqual(count_lessons(self.short), 70)
        self.assertIsNotNone(check_day(self.short, self.prior))

    def test_wrong_date_or_filename_does_not_get_exception(self):
        self.short["date"] = "2026-12-24"
        self.assertIsNotNone(check_day(self.short, self.prior))
        self.short.update(date="2026-12-25", file="4_chetverg.pdf")
        self.assertIsNotNone(check_day(self.short, self.prior))

    def test_empty_and_invalid_entries(self):
        empty = dict(self.short, groups={})
        self.assertIsNotNone(check_day(empty, self.prior))
        lesson = self.short["groups"]["G-0"][0]
        lesson["time"] = ""
        self.assertIsNotNone(check_day(self.short, self.prior))
        lesson.update(time="08:00-09:30", subject="")
        self.assertIsNotNone(check_day(self.short, self.prior))

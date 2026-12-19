import unittest

from parser import build_lessons


class ExamRowsTest(unittest.TestCase):
    def test_start_time_in_pair_column_keeps_groups_and_continuations(self):
        rows = [
            ["ТД-11", "4 п.", "История Сам.раб.", "Титова Е.А.", "-"],
            ["Веб-11", "08.00", "Информатика", "Павлова Ж.А.,", "310,"],
            ["", "", "ЭКЗАМЕН", "Чендышева М.В.", "315"],
            ["СТ-11", "08.00", "МатематикаЭКЗАМЕН", "Мисюк Т.М.", "303"],
            ["Т-11", "08.00", "Обществознание", "Плеханов В.В.", "217"],
            ["", "", "ЭКЗАМЕН", "", ""],
            ["ПКД-", "1 п.", "История Сам.раб.", "Жирнов А.С.", "-"],
            ["11", "2 п.", "Литература Сам.раб.", "Плотникова Е.В.", "-"],
            ["Ф-21", "14.00", "Статистика", "Абрамова Н.Ю.", "301"],
            ["", "", "ЭКЗАМЕН", "", ""],
            ["Т-21", "09.00", "История России", "Жирнов А.С.", "321"],
            ["", "", "ЭКЗАМЕН", "", ""],
        ]
        groups = build_lessons([{"cells": cells} for cells in rows])
        self.assertEqual(list(groups), ["ТД-11", "Веб-11", "СТ-11", "Т-11", "ПКД-11", "Ф-21", "Т-21"])
        self.assertEqual(groups["ТД-11"][0]["subject"], "История Сам.раб.")
        self.assertEqual(groups["ТД-11"][0]["teacher"], "Титова Е.А.")
        self.assertEqual([lesson["n"] for lesson in groups["ПКД-11"]], [1, 2])
        for group, subject in {
            "Веб-11": "08:00 Информатика ЭКЗАМЕН",
            "СТ-11": "08:00 МатематикаЭКЗАМЕН",
            "Т-11": "08:00 Обществознание ЭКЗАМЕН",
            "Ф-21": "14:00 Статистика ЭКЗАМЕН",
            "Т-21": "09:00 История России ЭКЗАМЕН",
        }.items():
            with self.subTest(group=group):
                lesson, = groups[group]
                self.assertEqual(lesson["n"], 0)
                self.assertEqual(lesson["subject"], subject)
                self.assertNotIn("time", lesson)
                self.assertIn("exam", lesson["flags"])
        self.assertEqual(groups["Веб-11"][0]["teacher"], "Павлова Ж.А., Чендышева М.В.")
        self.assertEqual(groups["Веб-11"][0]["room"], "310, 315")


if __name__ == "__main__":
    unittest.main()

"""Functional guard tests. Run with the optional layout Python and -I -B."""

from pathlib import Path
import importlib.util
import runpy
import unittest

WORKER = Path(__file__).resolve().parents[1] / "sidecars/parser/babeldoc_local.py"


@unittest.skipUnless(importlib.util.find_spec("babeldoc"), "requires optional layout runtime")
class LocalLayout(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.api = runpy.run_path(str(WORKER))

    def test_paired_experiment_results_do_not_swap_or_merge(self):
        for sep in (" and ", "/"):
            source = f"<b1> from 20%{sep}30% to 75%{sep}83.0%, respectively. More."
            parts, slots = self.api["translation_parts"](source, "zh-Hans")
            self.assertEqual("".join(parts), "<b1> 分别从 20% 和 30% 变为 75% 和 83.0%。 More.")
            self.assertEqual([parts[i].strip() for i in slots], ["More."])
            parts, _ = self.api["translation_parts"](source, "fr")
            self.assertEqual("".join(parts), source)

    def test_paired_change_uses_direction_only_if_both_ordered_pairs_agree(self):
        for verb, values, expected in (
            ("rises", "31% and 42%", "升至"),
            ("dropped", "10% and 18%", "降至"),
            ("increased", "90% and 25%", "变为"),
        ):
            source = f"accuracy {verb} from 20% and 30% to {values}."
            parts, slots = self.api["translation_parts"](source, "zh-Hans")
            self.assertEqual([parts[i].strip() for i in slots], ["accuracy"])
            self.assertIn(expected, "".join(parts))
            self.assertEqual(self.api["percentages"](source), self.api["percentages"]("".join(parts)))

    def test_rendered_text_uses_actual_glyphs_for_inline_notation(self):
        alignment = runpy.run_path(str(WORKER.with_name("babeldoc_alignment.py")))
        word = "π0.5 的准确率为 100%"
        parts = [{"pdf_character": {"char_unicode": char,
                  "box": {"x": i * 10, "x2": i * 10 + 9, "y": 20, "y2": 32}}}
                 for i, char in enumerate(word)]
        glyphs = []
        lines = alignment["paragraph_lines"](parts, [], glyphs)
        self.assertEqual(len(lines), 1)
        self.assertEqual("".join(glyphs), word)

    def test_semantic_ranges_and_changed_values(self):
        pct = self.api["percentages"]
        self.assertEqual(pct("from 15 to 30%"), pct("15% 至 30％"))
        self.assertEqual(pct("12–35%"), pct("12%到35%"))
        self.assertNotEqual(pct("25–35%"), pct("20–35%"))
        self.assertNotEqual(pct("37.1% and 12%"), pct("12% 和 37.1%"))
        repair = self.api["repair_percentages"]
        self.assertEqual(repair("9 of 50 (18%)", "40%", self.fail), "50 次中有 9 次（18%）")
        self.assertEqual(repair("10–30%", "10%至30%", self.fail), "10%至30%")
        self.assertEqual(repair("30% success", "过半", lambda _: ["成功率 90%"]), "过半")

    def test_figure_labels_and_paper_terms(self):
        terms = self.api["declared_terms"]("We introduce Whole-Body Dexterity (WBD).")
        self.assertEqual(self.api["defined_translation"]("We study Whole-Body Dexterity (WBD).", terms), "We study WBD.")
        self.assertEqual(self.api["restore_terms"]("Whole-Body Dexterity (WBD)", "WBD", terms), "全身灵巧操作（WBD）")
        self.assertEqual(self.api["declared_terms"]("Not defined by this paper."), {})
        self.assertEqual(self.api["robot_terms"]("discrimination accuracy", "歧视"), "辨别准确率")
        self.assertEqual(self.api["academic_translation"]("Transformer", "变压器", True, False, set()), "Transformer")
        self.assertEqual(self.api["academic_translation"]("Transformer", "变压器", False, False, set()), "变压器")

    def test_acronym_repair_is_document_scoped_and_preserves_percentages(self):
        # Use names other than those in the Windows acceptance papers.
        names = set(self.api["CITED_METHOD"].findall("We tested ECHO [17] and PACE [7, 18]."))
        self.assertEqual(names, {"ECHO", "PACE"})
        repair = self.api["repair_percentages"]
        self.assertEqual(repair("ECHO", "回声", self.fail, names), "ECHO")
        self.assertEqual(repair("ECHO", "回声", self.fail, set()), "回声")
        self.assertEqual(repair("ECHOES", "回声", self.fail, names), "回声")
        self.assertEqual(repair("Use ECHO", "采用ECHO", self.fail, names), "采用ECHO")
        requests = []
        def respond(batch):
            requests.append(batch)
            return ["采用", "成功率"]
        result = repair("Using ECHO achieved 9 of 50 (18%)", "回声 19%", respond, names)
        self.assertEqual(requests, [["Using", "achieved"]])
        self.assertEqual(result, "采用ECHO成功率50 次中有 9 次（18%）")
        self.assertEqual(repair("Using ECHO", "回声", lambda _: ["<b1>"], names), "回声")
        self.assertEqual(repair("Using ECHO", "回声", lambda _: ["ECHO"], names), "回声")
        self.assertEqual(self.api["robot_terms"]("shoulder tap trials", "肩部水龙头试验"), "触肩试验")
        self.assertEqual(self.api["robot_terms"]("water tap", "水龙头"), "水龙头")

    def test_author_names_come_from_local_metadata(self):
        author = self.api["author_block"]
        self.assertTrue(author("Alex Yuan<b1>Mei Gao<b2>", ["Alex Yuan","Mei Gao"]))
        self.assertFalse(author("Alex Yuan<b1>Abstract: Results", ["Alex Yuan"]))
        self.assertFalse(author("Introduction", []))

    def test_transient_http_retry_and_permanent_gap_do_not_poison_cache(self):
        cls = self.api["LocalTranslator"]
        import threading
        worker = object.__new__(cls)
        worker.inference = threading.Semaphore(1)
        worker.lock = threading.Lock()
        worker.broken, worker.recovered = False, 0
        tries = []
        def do(text):
            tries.append(text)
            if len(tries) == 1:
                raise TimeoutError("temporary")
            return "译文"
        worker._do_translate = do
        self.assertEqual(worker.do_translate("original"), "译文")
        self.assertEqual(worker.recovered, 1)
        self.assertEqual(tries, ["original", "original"])


if __name__ == "__main__":
    unittest.main()


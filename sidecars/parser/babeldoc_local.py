"""Optional BabelDOC 0.7.1 worker for Scholar's local translation engine."""

import json
import os
import re
import sys
import threading
import time
import http.client
from importlib.metadata import version
from pathlib import Path
from unicodedata import normalize
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener

import pymupdf
from babeldoc import _rust_il
from babeldoc.assets.assets import generate_all_assets_file_list
from babeldoc.const import CACHE_FOLDER
from babeldoc.docvision.base_doclayout import DocLayoutModel
from babeldoc.format.pdf.high_level import do_translate, get_translation_stage
from babeldoc.progress_monitor import ProgressMonitor
from babeldoc.format.pdf.translation_config import TranslationConfig, WatermarkOutputMode
from babeldoc.translator.translator import BaseTranslator, set_translate_rate_limiter


ML_CONTEXT = re.compile(r"\b(?:self-attention|multi-head attention|neural networks?|sequence transduction|language models?)\b", re.I)
ELECTRICAL_CONTEXT = re.compile(r"\b(?:voltage|windings?|substation|power grid|magnetic core)\b", re.I)
AI_TERMS = {
    "self-attention": "自注意力",
    "self-attention (restricted)": "受限自注意力",
    "sequential operations": "顺序操作",
    "operations": "操作",
    "train steps": "训练步数",
    "train": "训练",
}
MODEL_LABEL = re.compile(r"(MoE|GNMT\s*\+\s*RL|Deep-Att\s*\+\s*PosUnk|ConvS2S|ByteNet)(\s+Ensemble)?(\s*\[\d+\])?", re.I)
TRANSFORMER = re.compile(r"(?:\b|(?<=\bthe))transformers?\b", re.I)
TRANSFORMER_MISTRANSLATIONS = re.compile(r"《变形金刚》|变形金刚|变压器|变形机器人")
STYLE_TAGS = re.compile(r"(</?b\d+>)")
METHOD_NAMES = re.compile(r"^\s*[•●]\s*([A-Z][A-Za-z0-9-]{2,24})\.(?=\s|$)", re.M)
METHOD_LABEL = re.compile(r"([A-Z][A-Za-z0-9-]{2,24})(\s*\[\d+\])?")
POROUS_FLOW = re.compile(r"\bporous\b", re.I)
FLUID_CONTEXT = re.compile(r"\b(?:vortex shedding|darcy number|recirculation region)\b", re.I)
BLEED = re.compile(r"\bbleed(?:ing)?\b", re.I)
BASE_BLEED = re.compile(r"\bbase\s+bleed\b", re.I)
BASE_BLEED_MISTRANSLATIONS = re.compile(r"(?:基础|基底|基体|生物)\s*出血")
BLEED_MISTRANSLATIONS = re.compile(r"出血流|透血流|渗血流|出血|血流")


ACRONYM = re.compile(r"\(([A-Z][A-Z0-9-]{1,15})\)")
# A paper often introduces a baseline as "NAME [n]" without expanding
# the abbreviation. Lock just those spellings in that document.
CITED_METHOD = re.compile(r"\b([A-Z][A-Z0-9-]{2,18})\s*\[\d+(?:\s*,\s*\d+)*\]")
METHOD_TOKEN = re.compile(r"(?<![A-Za-z0-9-])[A-Z][A-Z0-9-]{2,18}(?![A-Za-z0-9-])")
SYMBOL_LABEL = re.compile(r"([A-Z][A-Z0-9-]{1,15})(?:\s*(?:\[%?\]|\(%\)|%|[↑↓±]|\[\d+]))*")
PERCENT = re.compile(r"(?<![\d.])(\d+(?:\.\d+)?)\s*%")



# Values expanded for comparison only, never for presentation. 25–35% and
# 25% 至 35% express the same two endpoints. A different endpoint still fails.
PCT_RANGE = re.compile(r"(?<![\d.])(\d+(?:\.\d+)?)\s*%?\s*(?:[-–—~至到]|to\b)\s*(\d+(?:\.\d+)?)\s*%", re.I)
LOCK_VALUE = re.compile(
    r"(?<![\d.])(?:(\d+)\s+(?:out\s+)?of\s+(\d+)(?:\s+trials)?\s*\(\s*(\d+(?:\.\d+)?\s*%)\s*\)"
    r"|(?:\d+(?:\.\d+)?\s*%?\s*(?:[-–—~]|to\b)\s*)?\d+(?:\.\d+)?\s*%)", re.I)


def percentages(text):
    text = PCT_RANGE.sub(r"\1% \2%", normalize("NFKC", text))
    return PERCENT.findall(text)


def repair_percentages(original, translated, translate, methods=()):
    """Retry one batch only when a value or a document-specific label went missing."""
    names = set(METHOD_TOKEN.findall(original)).intersection(methods) if methods else set()
    def labels(text):
        return sorted(token for token in METHOD_TOKEN.findall(text) if token in names)
    missing = bool(names) and labels(original) != labels(translated)
    changed = "%" in original and percentages(original) != percentages(translated)
    if not changed and not missing:
        return translated
    pattern = LOCK_VALUE
    if names:
        alternatives = "|".join(map(re.escape, sorted(names)))
        pattern = re.compile(
            "(?:" + LOCK_VALUE.pattern + r")|(?-i:(?<![A-Za-z0-9-])(?:"
            + alternatives + r")(?![A-Za-z0-9-]))", re.I)
    parts, slots, pending, start = [], [], [], 0
    for match in pattern.finditer(original):
        fragment = original[start:match.start()]
        if re.search(r"[A-Za-z]", fragment):
            slots.append(len(parts))
            pending.append(fragment.strip())
        parts.append(fragment)
        if match[1]:
            parts.append(f"{match[2]} 次中有 {match[1]} 次（{match[3]}）")
        else:
            parts.append(re.sub(r"\s+to\s+", "–", match[0], flags=re.I))
        start = match.end()
    fragment = original[start:]
    if re.search(r"[A-Za-z]", fragment):
        slots.append(len(parts))
        pending.append(fragment.strip())
    parts.append(fragment)
    if not start or len(pending) > 14:
        return translated
    results = translate(pending) if pending else []
    if not isinstance(results, list) or len(results) != len(pending):
        return translated
    for index, answer in zip(slots, results):
        if not isinstance(answer, str) or not answer.strip() or STYLE_TAGS.search(answer):
            return translated
        left = parts[index].lstrip()[:1]
        if left in (",", ";") and not answer.lstrip().startswith((",", "，", "；")):
            answer = ("，" if left == "," else "；") + answer
        if left == "." and not answer.lstrip().startswith((".", "。")):
            answer = "。" + answer
        parts[index] = answer.strip()
    candidate = "".join(parts)
    if names and labels(original) != labels(candidate):
        return translated
    return candidate if percentages(original) == percentages(candidate) else translated


def author_block(text, authors):
    # Trust exact names in the PDF's own Author field, never infer a person's
    # name from arbitrary capitalized text or translate an entire abstract.
    if len(text) > 1700 or re.search(r"\b(?:abstract|introduction)\b", text, re.I):
        return False
    plain = STYLE_TAGS.sub(" ", text).strip()
    return any(plain.startswith(name) for name in authors) and (
        len(plain) < 130 or sum(name in plain for name in authors) >= 2 or "@" in plain
    )


def paper_terms(source):
    with pymupdf.open(source) as document:
        opening = normalize("NFKC", " ".join(document[i].get_text() for i in range(min(2, len(document)))))
        names = {
            name
            for page in document
            for name in METHOD_NAMES.findall(page.get_text())
            if sum(char.isupper() for char in name) >= 2
        }
        for page in document:
            text = page.get_text()
            names.update(ACRONYM.findall(text))
            names.update(CITED_METHOD.findall(text))
    return (
        bool(TRANSFORMER.search(opening) and ML_CONTEXT.search(opening)),
        bool(POROUS_FLOW.search(opening) and FLUID_CONTEXT.search(opening)),
        names,
    )


def academic_translation(source, result, ml_paper, porous_flow, methods):
    symbol = SYMBOL_LABEL.fullmatch(source)
    if symbol and symbol[1] in methods:
        return source
    label = METHOD_LABEL.fullmatch(source)
    if label and label[1] in methods:
        return source
    normalized = normalize("NFKC", source) if porous_flow else ""
    if BLEED.search(normalized):
        if BASE_BLEED.search(normalized):
            result = BASE_BLEED_MISTRANSLATIONS.sub("底部排流", result)
        result = BLEED_MISTRANSLATIONS.sub("渗流", result)
    if not ml_paper or ELECTRICAL_CONTEXT.search(source):
        return result
    label = MODEL_LABEL.fullmatch(source)
    if label:
        model, ensemble, citation = label.groups()
        return model + (" 集成" if ensemble else "") + (citation or "")
    if term := AI_TERMS.get(source.casefold()):
        return term
    if TRANSFORMER.search(source):
        return TRANSFORMER_MISTRANSLATIONS.sub("Transformer", result)
    return result


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


# Constrain only structures that can be recovered from the document. In
# particular an "A and B to C and D" comparison has two ordered baselines.
PERCENT_PAIR = r"\d+(?:\.\d+)?\s*%"
PARALLEL_CHANGE = re.compile(
    rf"\bfrom\s*({PERCENT_PAIR})\s*(?:and|/)\s*({PERCENT_PAIR})\s+to\s*"
    rf"({PERCENT_PAIR})\s*(?:and|/)\s*({PERCENT_PAIR})(?:,\s*respectively)?", re.I)
# Include the verb when a paired comparison follows. Translating a fragment
# ending at "accuracy rises" produces a duplicate verb before the locked values.
CHANGE_VERB = re.compile(
    r"\b(?:increases?|increased|rises?|rose|improves?|improved|decreases?|decreased|"
    r"drops?|dropped|falls?|fell|declines?|declined)\s+$", re.I)
ROBOTICS = re.compile(r"\b(?:robot(?:s|ic|ics)?|manipulation|embodied)\b", re.I)
VISION_LANGUAGE = re.compile(r"\b(?:VLA|vision[\s-]+language|grounding)\b", re.I)
WORD_BREAK = re.compile(r"\b([a-zA-Z]{2,})-\s+([a-z]{2,})\b")
KEEP_HYPHEN = frozenset(
    "real single multi double triple dual pre post intra inter object target task source "
    "trajectory vision language image data end goal state self fine large small cross zero one two "
    "few low high non open well long short off on out in-domain".split()
)
ROBOT_TERMS = {
    "instruction grounding": "指令与目标对齐",
    "target-object discrimination": "目标物体辨别",
    "target-object discrimination accuracy": "目标物体辨别准确率",
    "visual grounding": "视觉定位",
    "vision-language-action": "视觉-语言-动作",
    "vision-language-action (vla)": "视觉-语言-动作（VLA）",
    "quantitative performance": "定量结果",
    "whole-body dexterity": "全身灵巧操作",
    "whole-body manipulation": "全身操作",
    "shoulder tap": "触肩",
    "underarm stow": "腋下夹持",
    "dexterous manipulation": "灵巧操作",
    "object manipulation": "物体操作",
    "out-of-distribution": "分布外",
    "discrimination accuracy": "辨别准确率",
    "task success rate": "任务成功率",
    "sim-to-real": "仿真到现实",
    "target object": "目标物体",
    "progress": "进度",
}


def join_words(text, vocabulary):
    def repair(match):
        left, right = match.groups()
        merged = left + right
        if merged.lower() in vocabulary:
            return merged
        if left.lower() in KEEP_HYPHEN or (left + "-" + right).lower() in vocabulary:
            return left + "-" + right
        return merged
    return WORD_BREAK.sub(repair, text)


def headers_from_words(words):
    """Only consider widely spaced aligned text above a row of numbers."""
    lines = {}
    for x1, y1, x2, y2, word, *_ in words:
        if word and y2 > y1:
            lines.setdefault(round(y1), []).append((x1, x2, y2-y1, word))
    result = {}
    for y, items in lines.items():
        if len(items) < 3:
            continue
        group = []
        for left, right, size, text in sorted(items):
            if not re.fullmatch(r"[A-Za-z][A-Za-z0-9.+-]{0,15}", text):
                group = []
                continue
            if group and not size * 0.64 <= left-group[-1][1] <= size * 2.7:
                group = []
            group.append((left, right, size, text))
            if not 3 <= len(group) <= 10:
                continue
            # A row of column titles has at least two numeric neighbors below.
            count = sum(
                1 for row, next_items in lines.items() if y < row <= y+size*3.0
                for x, _, _, value in next_items
                if group[0][0]-size <= x <= right and re.search(r"\d", value)
            )
            if count >= 2:
                result[" ".join(w for _, _, _, w in group)] = [
                    (w, round((x-group[0][0])/size, 1)) for x, _, _, w in group
                ]
    return result



def declared_terms(body):
    # Bind a term to its abbreviation only if this paper defines the pair.
    # A term seen with two different abbreviations is left to the translator.
    found = {}
    for phrase, chinese in ROBOT_TERMS.items():
        if " " not in phrase and "-" not in phrase:
            continue
        pattern = r"(?i:\b" + re.escape(phrase) + r")\s*\(([A-Z][A-Z0-9-]{1,15})\)"
        names = set(re.findall(pattern, body))
        if len(names) == 1:
            found[phrase] = (names.pop(), chinese)
    return found


def defined_translation(text, definitions):
    for phrase, (abbr, chinese) in definitions.items():
        if phrase not in text.casefold():
            continue
        if text.casefold() == phrase:
            return chinese
        definition = re.compile(r"(?i:\b" + re.escape(phrase) + r")\s*\(" + re.escape(abbr) + r"\)")
        if definition.search(text):
            text = definition.sub(abbr, text)
    return text


def restore_terms(source, result, definitions):
    for phrase, (abbr, chinese) in definitions.items():
        if phrase not in source.casefold():
            continue
        if source.strip().casefold() == phrase:
            return chinese
        if re.search(r"(?i:\b" + re.escape(phrase) + r")\s*\(" + re.escape(abbr) + r"\)", source):
            result = re.sub(r"(?<![A-Za-z0-9])" + re.escape(abbr) + r"(?![A-Za-z0-9])",
                            chinese + "（" + abbr + "）", result, count=1)
    return result


def paper_features(source):
    vocabulary, headers = set(), {}
    with pymupdf.open(source) as document:
        for page in document:
            words = page.get_text("words")
            vocabulary.update(w[4].lower().strip(".,:;()[]") for w in words)
            headers.update(headers_from_words(words))
        intro = " ".join(document[i].get_text() for i in range(min(2, len(document))))
        authors = [s.strip() for s in (document.metadata.get("author") or "").split(";") if 3 <= len(s.strip()) < 120]
    robotics = bool(ROBOTICS.search(intro) and (VISION_LANGUAGE.search(intro) or re.search(r"\b(?:humanoid|dexterous|grasping)\b", intro, re.I)))
    definitions = declared_terms(" ".join(intro.split())) if robotics else {}
    return vocabulary, headers, robotics, authors, definitions


def robot_terms(source, text):
    clean = source.casefold()
    if clean in ROBOT_TERMS:
        return ROBOT_TERMS[clean]
    if "discrimination" in clean:
        text = text.replace("歧视", "辨别").replace("目标对象辨别的准确率", "目标物体辨别准确率").replace("辨别的准确性", "辨别准确率")
        text = text.replace("目标对象辨别", "目标物体辨别")
    if "out-of-distribution" in clean:
        text = text.replace("外向分布", "分布外").replace("分布之外的设置", "分布外设置")
    if "triple-object" in clean:
        text = text.replace("三维对象", "三物体").replace("三对象", "三物体").replace("triple-object", "三物体")
    if "whole-body dexterity" in clean:
        text = re.sub(r"全(?:体|身性?|机身)(?:透光|性巧度|灵巧性?|灵活性)(?!操作)", "全身灵巧操作", text)
    if "shoulder tap" in clean:
        text = re.sub(r"肩部?(?:轻拍|水龙头)", "触肩", text)
    if "grounding" in clean:
        text = text.replace("指令接地", "指令与目标对齐").replace("目标对象接地", "目标物体定位")
    if "embodied" in clean:
        text = text.replace("实体人工智能", "具身智能").replace("体现智能", "具身智能")
    if "vision-language-action" in clean:
        text = text.replace("视觉语言行动", "视觉-语言-动作").replace("视觉语言(VLA)", "视觉-语言-动作（VLA）")
    return text


def translation_parts(text, target):
    """Keep the BabelDOC tags in their own slots, never send them to a model."""
    pieces, pending = [], []
    def add(fragment):
        if re.search(r"[A-Za-z]", fragment):
            pending.append(len(pieces))
        pieces.append(fragment)
    for part in STYLE_TAGS.split(text):
        if STYLE_TAGS.fullmatch(part):
            pieces.append(part)
            continue
        offset = 0
        if target == "zh-Hans":
            for change in PARALLEL_CHANGE.finditer(part):
                lead = part[offset:change.start()]
                verb = CHANGE_VERB.search(lead)
                add(lead[:verb.start()].rstrip() if verb else lead)
                a, b, c, d = (re.sub(r"\s+", "", v) for v in change.groups())
                direction = "变为"
                if verb:
                    old_a, old_b, new_a, new_b = (float(v[:-1]) for v in (a, b, c, d))
                    if old_a < new_a and old_b < new_b:
                        direction = "升至"
                    elif old_a > new_a and old_b > new_b:
                        direction = "降至"
                pieces.append(f"分别从 {a} 和 {b} {direction} {c} 和 {d}")
                offset = change.end()
                if part[offset:offset+1] in (".", ",", ";") and not re.match(r"\.\d", part[offset:]):
                    pieces.append({".": "。", ",": "，", ";": "；"}[part[offset]])
                    offset += 1
        add(part[offset:])
    return pieces, pending


class LocalTranslator(BaseTranslator):
    name = "scholar-local-v6"

    def __init__(self, endpoint, token, target, terms=None, features=None):
        layout_language = {"zh-Hans": "zh-CN", "zh-Hant": "zh-TW", "ko": "ko-KR"}
        super().__init__("en", layout_language.get(target, target), False)
        self.target = target
        self.add_cache_impact_parameters("model", "firefox")
        if terms:
            self.add_cache_impact_parameters("terminology", [terms[0], terms[1], sorted(terms[2])])
        self.terms = terms
        self.words, self.headers, self.robots, self.authors, self.definitions = features or (set(), {}, False, [], {})
        if target != "zh-Hans":
            self.definitions = {}
        self.add_cache_impact_parameters("definitions", sorted(self.definitions.items()))
        self.add_cache_impact_parameters("robotics", self.robots)
        address = urlsplit(endpoint)
        path = "/translate/batch"
        if (address.scheme != "http" or address.hostname != "127.0.0.1" or address.path != path
                or address.username or address.password or address.query or address.fragment or not address.port):
            raise ValueError("Expected Scholar's local MTranServer endpoint")
        self.endpoint = endpoint
        self.token = token
        self.failures = 0
        self.preserved = 0
        self.lock = threading.Lock()
        self.inference = threading.Semaphore(1)
        self.recovered = 0
        self.calls = 0
        self.broken = False

    def do_llm_translate(self, text, rate_limit_params=None):
        raise NotImplementedError

    def translate(self, text, ignore_cache=False, rate_limit_params=None):
        if author_block(text, self.authors):
            return text
        text = join_words(text, self.words)
        with self.lock:
            self.calls += 1
        try:
            result = super().translate(text, ignore_cache, rate_limit_params)
        except (ValueError, TypeError, IndexError, KeyError, OSError, http.client.HTTPException):
            # Do not let BaseTranslator cache an untranslated fallback.
            with self.lock:
                self.failures += 1
            return text
        if self.terms is None:
            return result
        # Do not publish a different experimental percentage because a model
        # dropped, repeated, or rounded a number. Keep the entire formatted run.
        if percentages(text) != percentages(result):
            with self.lock:
                self.preserved += 1
            return text
        source, translated = STYLE_TAGS.split(text), STYLE_TAGS.split(result)
        if source[1::2] != translated[1::2]:
            return result
        for index in range(0, len(source), 2):
            part = translated[index]
            corrected = academic_translation(source[index].strip(), part.strip(), *self.terms)
            if self.robots:
                corrected = robot_terms(source[index].strip(), corrected)
            if corrected != part.strip():
                translated[index] = part[:len(part) - len(part.lstrip())] + corrected + part[len(part.rstrip()):]
        return "".join(translated)

    def _post(self, data):
        request = Request(self.endpoint, json.dumps(data).encode(), {
            "Content-Type": "application/json", "Authorization": f"Bearer {self.token}"})
        timeout = 100
        with build_opener(ProxyHandler({}), NoRedirect()).open(request, timeout=timeout) as response:
            return json.loads(response.read(2 * 1024 * 1024))

    def _translate_batch(self, fragments):
        payload = {"texts": fragments, "from": "en", "to": self.target, "html": False}
        data = self._post(payload)
        return data.get("translatedText", data.get("results"))

    def _do_translate(self, text):
        parts, indices = translation_parts(text, self.target)
        if not indices:
            return "".join(parts)
        fragments = [parts[i].strip() for i in indices]
        header = self.headers.get(text.strip()) if self.target == "zh-Hans" else None
        if header:
            values = self._translate_batch([word for word, _ in header])
            if not values or len(values) != len(header):
                raise ValueError("Missing table header")
            line, advance = "", 0
            for value, (word, x) in zip(values, header):
                if self.terms and word in self.terms[2]:
                    value = word
                if not value.strip() or STYLE_TAGS.search(value):
                    raise ValueError("Invalid table header")
                # Approximate the original inter-column gaps in ems.
                gap = max(1, round((x - advance) * 2)) if line else 0
                line += " " * gap + value.strip()
                advance += gap / 2 + sum(1 if ord(c) > 127 else 0.55 for c in value.strip())
            return line
        translated = self._translate_batch([defined_translation(f, self.definitions) for f in fragments])
        if not isinstance(translated, list) or len(translated) != len(fragments):
            raise ValueError("Invalid MTranServer translation response")
        for original, value in zip(fragments, translated):
            # A formula or style boundary can isolate the definite article.
            # Chinese commonly omits it, so an empty translation is valid here.
            omittable = self.target in ("zh-Hans", "zh-Hant") and original.casefold() == "the"
            if not isinstance(value, str) or STYLE_TAGS.search(value) or (not value.strip() and not omittable):
                raise ValueError("Invalid MTranServer translation response")
        for index, result in zip(indices, translated):
            part = parts[index]
            result = restore_terms(part.strip(), result, self.definitions)
            if self.target == "zh-Hans":
                result = repair_percentages(part.strip(), result, self._translate_batch,
                                            self.terms[2] if self.terms else ())
            parts[index] = part[:len(part) - len(part.lstrip())] + result.strip() + part[len(part.rstrip()):]
        return "".join(parts)


    def do_translate(self, text, rate_limit_params=None):
        # Requests wait outside the HTTP timeout. The local engines run just
        # one inference at a time even when the layout library queues many.
        with self.inference:
            if self.broken:
                raise OSError("Local engine unavailable")
            try:
                return self._do_translate(text)
            except (OSError, http.client.HTTPException) as error:
                if isinstance(error, ConnectionRefusedError):
                    self.broken = True
                    raise
                time.sleep(0.3)
                result = self._do_translate(text)
                with self.lock:
                    self.recovered += 1
                return result


class AlignmentConfig(TranslationConfig):
    def get_stage_capture_file_path(self, stage):
        if stage in ("paragraph", "typesetting"):
            return super().get_stage_capture_file_path(stage)
        return None


def run_layout(config):
    # Drive BabelDOC on the worker's main thread. Its 0.7.1 async wrapper can
    # wait indefinitely for a finish event after the last page was written.
    percent = 0.0

    def progress(**event):
        nonlocal percent
        if not event["type"].startswith("progress_"):
            return
        total = event.get("stage_total") or 0
        current = event.get("stage_current") or 0
        # A second typesetting pass may reuse the first pass's stage total.
        if current > total:
            return
        percent = max(percent, min(100.0, event.get("overall_progress") or 0))
        info = [event["stage"], percent, current, total]
        print("SCHOLAR_PROGRESS " + json.dumps(info), flush=True)

    with ProgressMonitor(get_translation_stage(config), progress_change_callback=progress,
                         report_interval=0.25) as monitor:
        return do_translate(monitor, config)


def main():
    source, work = map(Path, sys.argv[1:])
    if version("BabelDOC") != "0.7.1" or any(
        not (CACHE_FOLDER / category / asset["name"]).is_file()
        for category, assets in generate_all_assets_file_list().items()
        for asset in assets
    ):
        sys.exit(3)
    target = os.environ.get("SCHOLAR_MTRAN_TARGET", "zh-Hans")
    translator = LocalTranslator(
        os.environ["SCHOLAR_MTRAN_ENDPOINT"], os.environ["SCHOLAR_MTRAN_TOKEN"],
        target, paper_terms(source) if target == "zh-Hans" else None, paper_features(source),
    )
    set_translate_rate_limiter(12)
    config = AlignmentConfig(
        translator=translator, input_file=source, lang_in="en", lang_out=translator.lang_out,
        doc_layout_model=DocLayoutModel.load_onnx(), output_dir=work,
        working_dir=work / "layout", no_dual=True, qps=4,
        use_rich_pbar=False, auto_extract_glossary=False,
        capture_stages=_rust_il.stage_capture_enabled(), capture_dir=work / "capture",
        watermark_output_mode=WatermarkOutputMode.NoWatermark,
    )
    result = run_layout(config)
    output = result.mono_pdf_path
    if not output or not Path(output).is_file() or translator.broken or (translator.failures and translator.failures >= translator.calls):
        raise RuntimeError("Local translation did not complete")
    (work / "quality.json").write_text(json.dumps({
        "preserved": translator.preserved, "incomplete": translator.failures,
        "recovered": translator.recovered, "calls": translator.calls,
    }), encoding="utf-8")
    Path(output).replace(work / "translated.pdf")


if __name__ == "__main__":
    main()

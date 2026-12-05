"""Optional BabelDOC 0.7.1 worker for Scholar's local translation engine."""

import json
import os
import re
import sys
from importlib.metadata import version
from pathlib import Path
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener

import pymupdf
from babeldoc import _rust_il
from babeldoc.assets.assets import generate_all_assets_file_list
from babeldoc.const import CACHE_FOLDER
from babeldoc.docvision.base_doclayout import DocLayoutModel
from babeldoc.format.pdf.high_level import translate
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


def paper_uses_ml_terms(source):
    with pymupdf.open(source) as document:
        text = " ".join(document[i].get_text() for i in range(min(2, len(document))))
    return bool(TRANSFORMER.search(text) and ML_CONTEXT.search(text))


def academic_translation(source, result, ml_paper):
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


class LocalTranslator(BaseTranslator):
    name = "scholar-mtran-v1"

    def __init__(self, endpoint, token, target, ml_paper=False):
        layout_language = {"zh-Hans": "zh-CN", "zh-Hant": "zh-TW", "ko": "ko-KR"}
        super().__init__("en", layout_language.get(target, target), False)
        self.target = target
        self.model = f"en_{target}"
        self.ml_paper = target == "zh-Hans" and ml_paper
        address = urlsplit(endpoint)
        if address.scheme != "http" or address.hostname != "127.0.0.1" or address.path != "/translate/batch":
            raise ValueError("Expected Scholar's local MTranServer endpoint")
        self.endpoint = endpoint
        self.token = token
        self.failures = 0

    def do_llm_translate(self, text, rate_limit_params=None):
        raise NotImplementedError

    def translate(self, text, ignore_cache=False, rate_limit_params=None):
        result = super().translate(text, ignore_cache, rate_limit_params)
        if not self.ml_paper:
            return result
        source, translated = STYLE_TAGS.split(text), STYLE_TAGS.split(result)
        if source[1::2] != translated[1::2]:
            return result
        for index in range(0, len(source), 2):
            part = translated[index]
            corrected = academic_translation(source[index].strip(), part.strip(), self.ml_paper)
            if corrected != part.strip():
                translated[index] = part[:len(part) - len(part.lstrip())] + corrected + part[len(part.rstrip()):]
        return "".join(translated)

    def do_translate(self, text, rate_limit_params=None):
        # BabelDOC reconstructs formula and style runs from these exact tags.
        parts = STYLE_TAGS.split(text)
        indices = [i for i in range(0, len(parts), 2) if re.search(r"[A-Za-z]", parts[i])]
        if not indices:
            return text
        fragments = [parts[i].strip() for i in indices]
        payload = json.dumps({"texts": fragments, "from": "en", "to": self.target, "html": False})
        request = Request(self.endpoint, payload.encode(), {"Content-Type": "application/json", "Authorization": f"Bearer {self.token}"})
        try:
            with build_opener(ProxyHandler({}), NoRedirect()).open(request, timeout=30) as response:
                data = json.loads(response.read(2 * 1024 * 1024))
            translated = data.get("translatedText", data.get("results"))
            if not isinstance(translated, list) or len(translated) != len(fragments):
                raise ValueError("Invalid MTranServer translation response")
            for original, value in zip(fragments, translated):
                # A formula or style boundary can isolate the definite article.
                # Chinese commonly omits it, so an empty translation is valid here.
                omittable = self.target in ("zh-Hans", "zh-Hant") and original.casefold() == "the"
                if not isinstance(value, str) or STYLE_TAGS.search(value) or (not value.strip() and not omittable):
                    raise ValueError("Invalid MTranServer translation response")
        except Exception:
            self.failures += 1
            raise
        for index, result in zip(indices, translated):
            part = parts[index]
            parts[index] = part[:len(part) - len(part.lstrip())] + result.strip() + part[len(part.rstrip()):]
        return "".join(parts)


class AlignmentConfig(TranslationConfig):
    def get_stage_capture_file_path(self, stage):
        if stage in ("paragraph", "typesetting"):
            return super().get_stage_capture_file_path(stage)
        return None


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
        target, target == "zh-Hans" and paper_uses_ml_terms(source),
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
    result = translate(config)
    output = result.mono_pdf_path
    if translator.failures or not output or not Path(output).is_file():
        raise RuntimeError("Local translation did not complete")
    Path(output).replace(work / "translated.pdf")


if __name__ == "__main__":
    main()

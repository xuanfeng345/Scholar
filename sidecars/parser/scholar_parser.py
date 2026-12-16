"""One local PDF per process. stdout is versioned JSONL; no network operations."""
import json
import sys
import math
from layout_blocks import line_text, text_groups

# Windows console defaults may be CP936; IPC is always UTF-8, including frozen builds.
sys.stdin.reconfigure(encoding='utf-8')
sys.stdout.reconfigure(encoding='utf-8')

def send(message):
    print(json.dumps(message, ensure_ascii=False), flush=True)

def bibliographic_info(document):
    import re
    metadata = document.metadata or {}

    def clean(name, limit):
        value = " ".join((metadata.get(name) or "").split())
        if not value or len(value.encode("utf-8")) > limit:
            return ""
        if any(ord(c) < 32 or c in "\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069" for c in value):
            return ""
        return value

    title = clean("title", 768)
    if (len(title) < 4 or re.search(r"(?i)^(?:untitled|无标题|microsoft (?:word|powerpoint)|template|document\d*$)|\.(?:docx?|pdf|tex)$", title)):
        title = ""
    authors = clean("author", 1536)
    if authors.casefold() in {"admin", "administrator", "user", "unknown", "anonymous", "author", "windows"}:
        authors = ""
    year = ""
    # CreationDate often means a later print or download. Only use an
    # explicit modern arXiv submission identifier from the title page.
    if document.page_count:
        try:
            page = document[0].get_text()[:16000]
            match = re.search(r"(?m)^\s*arXiv:\s*(\d{2})(?:0[1-9]|1[0-2])\.\d{4,5}(?:v\d+)?\s+\[[^]\r\n]{1,50}\]", page)
            if match:
                year = "20" + match[1]
        except Exception:
            pass
    return {"title":title, "authors":authors, "year":year}


def main():
    import pymupdf
    # MuPDF diagnostics must not be mixed into the JSONL response.
    pymupdf.set_messages(stream=sys.stderr)
    pymupdf.set_log(stream=sys.stderr)
    line = sys.stdin.readline(16385)
    if len(line) > 16384:
        raise ValueError('Request exceeds limit')
    request = json.loads(line)
    if request.get("protocol_version") == 1 and request.get("method") == "metadata":
        with pymupdf.open(request["path"]) as document:
            if not document.needs_pass:
                send(bibliographic_info(document))
        return
    if request.get('protocol_version') == 1 and request.get('method') == 'pdf_artifact':
        from translated_pdf import run
        send({'type': 'artifact', 'data': run(request['manifest'])})
        return
    if request.get('protocol_version') != 1 or request.get('method') != 'parse':
        raise ValueError('Unsupported parser protocol')
    request_id = request['request_id']
    with pymupdf.open(request['path']) as doc:
        if doc.needs_pass:
            raise ValueError('加密 PDF 仍可在阅读器中输入密码阅读；当前解析任务不保存或接收密码')
        if doc.page_count > 100000:
            raise ValueError('PDF page count exceeds limit')
        for index, page in enumerate(doc):
            original_rotation = page.rotation
            # Extraction coordinates are unrotated. Normalize the in-memory
            # page transform before inverting it; never save the document.
            if original_rotation:
                page.set_rotation(0)
            inverse = ~page.transformation_matrix
            blocks = page.get_text('blocks', sort=True)
            text = '\n'.join(b[4] for b in blocks if len(b) > 6 and b[6] == 0)
            if len(text.encode('utf-8')) > 4 * 1024 * 1024:
                raise ValueError('Page text exceeds limit')
            anchors = []
            for group, eligible in text_groups(page, sort=True):
                lines, quads, low = [], [], False
                for line in group:
                    value = line_text(line)
                    if not value.strip():
                        continue
                    rect = pymupdf.Rect(line['bbox']) * inverse
                    quad = [round(v, 4) for v in rect]
                    if not all(math.isfinite(v) and abs(v) < 100000 for v in quad) or rect.is_empty:
                        low = True
                        continue
                    lines.append(value)
                    quads.append(quad)
                    low |= any(abs(a-b) > .001 for a, b in zip(line.get('dir', (1, 0)), (1, 0)))
                    low |= '\ufffd' in value or '\x00' in value
                value = '\n'.join(lines).strip()
                if value and quads:
                    anchors.append({'text': value, 'quads': quads,
                                    'confidence': ('low' if low else 'high'),
                                    'protected': not eligible})
            # Overprinted text blocks do not form an unambiguous click target.
            for i, left in enumerate(anchors):
                a = pymupdf.Rect(min(q[0] for q in left['quads']), min(q[1] for q in left['quads']), max(q[2] for q in left['quads']), max(q[3] for q in left['quads']))
                for right in anchors[i+1:]:
                    b = pymupdf.Rect(min(q[0] for q in right['quads']), min(q[1] for q in right['quads']), max(q[2] for q in right['quads']), max(q[3] for q in right['quads']))
                    if (a & b).get_area() > min(a.get_area(), b.get_area()) * .45:
                        left['confidence'] = right['confidence'] = 'low'
            for anchor in anchors:
                if anchor.pop('protected'):
                    anchor['confidence'] = 'protected-' + anchor['confidence']
            send({'type': 'page', 'request_id': request_id, 'page': index,
                  'total': doc.page_count, 'text': text,
                  'width': page.rect.width, 'height': page.rect.height,
                  'rotation': original_rotation, 'blocks': anchors,
                  'blocks_version': 'pdf-blocks-v2'})
        send({'type': 'result', 'request_id': request_id, 'total': doc.page_count,
              'parser': f'pymupdf-{pymupdf.VersionBind}'})

if __name__ == '__main__':
    try:
        main()
    except Exception as exc:
        send({'type': 'error', 'message': str(exc)[:2000]})
        sys.exit(1)

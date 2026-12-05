# 科研 PDF 翻译与版面对照

截图使用的公开论文是 [Attention Is All You Need](https://arxiv.org/abs/1706.03762)。第 13 页的注意力图由矢量路径与旋转文本组成。旧版把竖排词、标点及 `<pad>` 和 `<EOS>` 作为独立翻译段落。返回空内容的单段会终止旧队列。第 6 页原生文字混有数学字体，旧版对含数学字体的整块正文采取原位保护。

| 项目 | 参考范围 |
| --- | --- |
| [BabelDOC](https://github.com/funstory-ai/BabelDOC) | AGPL-3.0。以版面中间结构记载正文、数学、字形及定位元数据，可用于后续复杂公式与布局引擎接口设计。 |
| [PDFMathTranslate-next](https://github.com/PDFMathTranslate/PDFMathTranslate-next) | AGPL-3.0。把版面识别、公式处理、翻译引擎和 PDF 重建串联起来，适合作为独立高级引擎评估。 |
| [Zotero PDF2zh](https://github.com/guaguastandup/zotero-pdf2zh) | Zotero 到翻译后端的集成示例，可参考任务交互和文件返回流程。 |
| [Translate for Zotero](https://github.com/windingwind/zotero-pdf-translate) | 展示选区翻译和多后端接法。整页保版的能力还取决于版面处理引擎。 |

当前轻量实现先从原生文字层识别正文与说明文字，跳过方向不匹配的图内标签、表格单元格、页码、公式和包含数学符号的行。公式行之前和之后的文字可以分别翻译。翻译失败的单段留待补译，其他段落继续。译文 PDF 使用同一分组规则回写，可用空间以内排版。混排公式行被整体保留，以免改变符号和上下标。

翻译由随 Windows 便携包提供的本机 MTranServer 完成。复杂版面由可选 BabelDOC 组件识别和重排。

验收分别记录原始索引块、可译块、已译块、送入排版块和成功替换块。对截图关联区域应验证矢量图、表格内容和公式的渲染。测试输出位于 `output/pdf/public-layout-qa`。

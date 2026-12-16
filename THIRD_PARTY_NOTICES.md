# Third-party notices

Scholar source is offered under AGPL-3.0-only; see LICENSE. Third-party components retain their own licenses and copyrights. The Scholar icon and application interface are original project assets. PaperQuay and Papercut branding and source modules are not copied into this implementation.

The translated PDF writer uses Droid Sans Fallback from the bundled MuPDF runtime and embeds a subset in the generated PDF. The Android Open Source Project credits and Apache-2.0 terms are documented in the [MuPDF Droid font NOTICE](https://github.com/ArtifexSoftware/mupdf/blob/master/resources/fonts/droid/NOTICE).

The application uses Tauri and Rust crates, React, PDF.js, SQLite via rusqlite, a local PyMuPDF parser, and reqwest/native-tls for user-triggered model API requests. On Windows TLS uses Schannel and credentials use the operating system DPAPI. PDF.js is Apache-2.0; its bundled assets may contain additional file-level notices. The PyMuPDF/MuPDF build is used under its AGPL route. The frozen parser includes CPython under the PSF license and the PyInstaller bootloader under its license with the bootloader exception. See the collected license texts under licenses/.

licenses/DEPENDENCIES.json is a generated inventory of Windows build inputs, including development dependencies. It is a superset of runtime components. Packages exclude the Rust/MSVC SDKs, local libraries and credentials.

The advanced layout component ships BabelDOC 0.7.1 under its upstream terms with its `stage-capture` build feature enabled. The runtime contains the dependency metadata and license files. See the [BabelDOC source](https://github.com/funstory-ai/BabelDOC/tree/v0.7.1) and [Windows build instructions](docs/WINDOWS_SETUP.md) for the wheel and asset preparation.

The Windows packages include the [Pi model SDK](https://github.com/earendil-works/pi/tree/main/packages/ai) 1.6.0 under the MIT license. See `pi-engine/PI-LICENSE.txt` and `pi-engine/licenses/` for bundled notices. Its pinned build inputs and integration are in `sidecars/pi-runtime`.

The Windows x64 offline translation runtime includes MTranServer 5.7.1 (Apache-2.0), Node.js, ONNX Runtime and a pinned metadata catalog for Mozilla Firefox Translations. Users fetch individual language packs from Mozilla or import the corresponding archives after installation. See [the catalog](sidecars/parser/firefox-records.json), [pack instructions](docs/LOCAL_MODELS.md), `translation-engine/THIRD_PARTY_NOTICES.txt` and the supplied MPL-2.0 text. Build the package with `scripts/package-portable-translation.py`.

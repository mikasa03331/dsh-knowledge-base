# Third-party notices

This project includes code adapted from third-party open-source software.
Those portions remain under their own licenses.

## dsh-pdf-mineru

`src/pagevision-worker.mjs` is adapted from the PDF.js worker in
[dsh-pdf-mineru](https://github.com/Yurzi/dsh-pdf-mineru), with changes to the
canvas limits and output handling.

- Copyright (c) 2026 Yurzi
- License: MIT
- Source: <https://github.com/Yurzi/dsh-pdf-mineru>

```text
MIT License

Copyright (c) 2026 Yurzi

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Runtime dependencies

These packages are installed separately and are not vendored in this
repository. Their own license files are included in the installed packages.

- [`pdfjs-dist`](https://github.com/mozilla/pdf.js) 6.3.289 — Apache-2.0
- [`@napi-rs/canvas`](https://github.com/Brooooooklyn/canvas) 1.0.9 — MIT

The optional MinerU integration communicates with an installed
[`dsh-pdf-mineru`](https://github.com/Yurzi/dsh-pdf-mineru) bundle and uses
that bundle's configuration and credentials. It does not include that
bundle's code beyond the adapted renderer described above.

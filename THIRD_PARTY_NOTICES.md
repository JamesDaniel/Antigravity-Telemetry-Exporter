# Third-Party Notices

This project may incorporate or adapt code from the following open-source projects. When adding code derived from these repositories, record the adapted files below and retain their copyright and permission notices in all distributions.

---

## antigravity-cockpit

- **Repository:** https://github.com/DF-Guan/antigravity-cockpit
- **License:** MIT License
- **Adapted Files:**
  - `src/telemetry/quotaClient.js` (adapted from `src/services/quotaService.js`)
  - `src/telemetry/sqliteReader.js` (`node:sqlite` read-only pattern adapted from `src/services/tokenScanner.js`)
  - `src/ui/statusBar.js` (status bar layout adapted from `src/ui/statusBar.js`)
  - `src/extension.js` (public programmatic API return pattern adapted from `src/extension.js`)

```text
MIT License

Copyright (c) 2026 DF-Guan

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

---

## Antigravity-Telemetry

- **Repository:** https://github.com/harshmann10/Antigravity-Telemetry
- **License:** MIT License
- **Adapted Files:**
  - `src/telemetry/roots.js` (adapted from `telemetryReader.js`)
  - `src/telemetry/protobuf.js` (adapted from `telemetryReader.js`)
  - `src/telemetry/sqliteReader.js` (adapted from `telemetryReader.js`)
  - `src/telemetry/activityReader.js` (adapted from `telemetryReader.js`)
  - `src/telemetry/sessionAnalyzer.js` (adapted from `telemetryReader.js`)
  - `src/telemetry/watchers.js` (adapted from `extension.js`)
  - `src/ui/statusBar.js` (status bar item pattern adapted from `extension.js`)
  - `src/ui/dashboardPanel.js` and `src/ui/webview/*` (webview panel, nonce CSP, and `postMessage` update pattern adapted from `extension.js` / `dashboardHtml.js`)

```text
MIT License

Copyright (c) 2026 Harsh Mann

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

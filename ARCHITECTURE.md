# Architecture & Modularity Conventions

This extension is intentionally structured around **small, single-responsibility modules** so that both human maintainers and AI tools can read, understand, and edit any component with minimal context.

## Reference Repositories

- `antigravity-cockpit/` and `Antigravity-Telemetry/` are **read-only local references** excluded via `.gitignore` and `.vscodeignore`.
- Do not modify files inside those directories. When adapting code from them, extract only the needed logic into focused modules under `src/` and record attribution in `THIRD_PARTY_NOTICES.md`.

## Directory Map & Dependency Direction

Dependencies flow strictly downward (no circular imports):

```text
src/extension.js          (thin composition root: activate / deactivate only)
  ├── src/commands/       (one small file per VS Code command + index registry)
  ├── src/ui/             (status bar & split webview HTML/CSS/JS modules)
  ├── src/telemetry/      (local readers, SQLite/protobuf decoders, quota IPC)
  ├── src/exporters/      (export formatters and output sinks)
  ├── src/config/         (workspace configuration & validation)
  └── src/utils/          (shared cross-cutting helpers such as logging)
```

## Small-File Rules

1. **Keep `src/extension.js` thin:** Only wire lifecycle, logger, configuration, and command/UI registrations.
2. **One concern per file:** Target ~50–200 lines per module. Split distinct parsers, formatters, and UI views into separate files.
3. **Separate webview assets:** Keep HTML templates, stylesheets, and client-side scripts in distinct files under `src/ui/` rather than embedding large markup/script strings inside JS modules.
4. **Mirror tests per module:** Add a small `test/<module>.test.js` file using Node's built-in `node:test` runner and `test/helpers/vscodeStub.js` for each new module.

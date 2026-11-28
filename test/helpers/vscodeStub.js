const Module = require('module');

/**
 * Installs a lightweight `vscode` module stub for dependency-free Node unit tests.
 *
 * @param {object} [overrides]
 */
function installVscodeStub(overrides = {}) {
  const registeredCommands = new Map();
  const loggedLines = [];
  const infoMessages = [];
  const statusBarItems = [];
  const configStore = new Map(Object.entries(overrides.config || {}));

  class MarkdownString {
    constructor(value = '') {
      this.value = value;
      this.isTrusted = false;
    }
  }

  const vscodeStub = {
    StatusBarAlignment: { Left: 1, Right: 2 },
    MarkdownString,
    Uri: {
      file: (fsPath) => ({ fsPath })
    },
    window: {
      createOutputChannel: (name) => ({
        name,
        appendLine: (line) => loggedLines.push(line),
        show: () => {},
        dispose: () => {}
      }),
      createStatusBarItem: (alignment, priority) => {
        const item = {
          alignment,
          priority,
          text: '',
          tooltip: undefined,
          command: undefined,
          visible: false,
          showCalls: 0,
          show() { this.visible = true; this.showCalls++; },
          hide() { this.visible = false; },
          dispose() { this.visible = false; }
        };
        statusBarItems.push(item);
        return item;
      },
      showInformationMessage: (msg) => {
        infoMessages.push(msg);
        return Promise.resolve(undefined);
      },
      showQuickPick: (items) => {
        if (overrides.quickPickResult !== undefined) {
          return Promise.resolve(overrides.quickPickResult);
        }
        return Promise.resolve(items[0]);
      },
      showOpenDialog: () => Promise.resolve(overrides.openDialogResult || undefined)
    },
    commands: {
      registerCommand: (id, handler) => {
        registeredCommands.set(id, handler);
        return { dispose: () => registeredCommands.delete(id) };
      }
    },
    workspace: {
      getConfiguration: (section) => ({
        get: (key, defaultValue) => {
          const fullKey = `${section}.${key}`;
          if (configStore.has(fullKey)) return configStore.get(fullKey);
          if (configStore.has(key)) return configStore.get(key);
          return defaultValue;
        }
      })
    },
    ...overrides.vscode
  };

  const originalLoad = Module._load;
  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === 'vscode') {
      return vscodeStub;
    }
    return originalLoad.call(this, request, parent, isMain);
  };

  return {
    vscode: vscodeStub,
    registeredCommands,
    loggedLines,
    infoMessages,
    statusBarItems,
    restore() {
      Module._load = originalLoad;
    }
  };
}

module.exports = { installVscodeStub };

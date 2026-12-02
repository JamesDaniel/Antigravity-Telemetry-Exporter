const Module = require('module');
const path = require('path');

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
  const webviewPanels = [];
  const configStore = new Map(Object.entries(overrides.config || {}));

  class MarkdownString {
    constructor(value = '') {
      this.value = value;
      this.isTrusted = false;
    }
  }

  const vscodeStub = {
    StatusBarAlignment: { Left: 1, Right: 2 },
    ViewColumn: { Active: -1, One: 1 },
    ConfigurationTarget: { Global: 1, Workspace: 2 },
    MarkdownString,
    Uri: {
      file: (fsPath) => ({ fsPath }),
      joinPath: (base, ...segments) => ({
        fsPath: path.join((base && base.fsPath) || '', ...segments),
        toString() {
          return `vscode-webview://${this.fsPath}`;
        }
      })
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
      createWebviewPanel: (viewType, title, showOptions, options) => {
        const messageHandlers = [];
        const viewStateHandlers = [];
        const disposeHandlers = [];
        const postedMessages = [];
        const panel = {
          viewType,
          title,
          showOptions,
          options,
          visible: true,
          revealCalls: 0,
          postedMessages,
          webview: {
            cspSource: 'vscode-webview:',
            html: '',
            asWebviewUri: (uri) => ({
              fsPath: uri.fsPath,
              toString: () => `vscode-webview://${uri.fsPath}`
            }),
            postMessage: (msg) => {
              postedMessages.push(msg);
              return Promise.resolve(true);
            },
            onDidReceiveMessage: (fn) => {
              messageHandlers.push(fn);
              return { dispose: () => {} };
            }
          },
          _emitMessage: async (msg) => {
            for (const fn of messageHandlers) {
              await fn(msg);
            }
          },
          _emitViewState: (visible) => {
            panel.visible = visible;
            for (const fn of viewStateHandlers) {
              fn({ webviewPanel: panel });
            }
          },
          reveal: () => {
            panel.revealCalls++;
            panel.visible = true;
          },
          onDidChangeViewState: (fn) => {
            viewStateHandlers.push(fn);
            return { dispose: () => {} };
          },
          onDidDispose: (fn) => {
            disposeHandlers.push(fn);
            return { dispose: () => {} };
          },
          dispose: () => {
            panel.visible = false;
            for (const fn of disposeHandlers) fn();
          }
        };
        webviewPanels.push(panel);
        return panel;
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
        },
        update: (key, value) => {
          configStore.set(`${section}.${key}`, value);
          return Promise.resolve();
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
    webviewPanels,
    restore() {
      Module._load = originalLoad;
    }
  };
}

module.exports = { installVscodeStub };

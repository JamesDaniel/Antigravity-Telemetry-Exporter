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
  const configStore = new Map(Object.entries(overrides.config || {}));

  const vscodeStub = {
    window: {
      createOutputChannel: (name) => ({
        name,
        appendLine: (line) => loggedLines.push(line),
        show: () => {},
        dispose: () => {}
      }),
      showInformationMessage: (msg) => {
        infoMessages.push(msg);
        return Promise.resolve(undefined);
      }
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
    restore() {
      Module._load = originalLoad;
    }
  };
}

module.exports = { installVscodeStub };

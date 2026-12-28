const {
  ipcMain,
  webContents,
  app,
  BrowserWindow,
  screen,
  Menu,
  Tray,
  shell,
} = require("electron");
const packageJson = require("../../../package.json");
const path = require("path");
const url = require("url");
const { getAppTrayImagePath } = require("../modules/filesystem");
const { getLogFilePath } = require("../modules/logger");

/**
 * @param s {WindowService}
 */
module.exports = function (s) {
  s.mainWindow = s.createMainWindow({
    webPreferences: {
      preload: path.join(__dirname, "../", "modules", "preload.js"),
    },
  });
  // Shown with its first screen, not before (#107).
  s.awaitFirstScreen(s.mainWindow);

  const isDebugMode = process.env.NODE_ENV !== "production";

  const trayImagePath = getAppTrayImagePath();
  s.tray = new Tray(trayImagePath);
  s.tray.on("click", () => {
    s.mainWindow.show();
  });
  s.tray.setContextMenu(
    Menu.buildFromTemplate([
      {
        label: `Thread - ${packageJson.version}${
          isDebugMode ? " [Debug]" : ""
        }`,
        enabled: false,
      },
      {
        label: "지금 잠그기",
        click: function () {
          // Same as 설정 > 데이터 및 보안 > 앱 잠금; ignored when no account/vault is open.
          Promise.resolve().then(() => s.ipcService?.vaultWorkspaceService?.lock()).catch(() => {});
        },
      },
      {
        label: "업데이트 확인",
        click: function () {
          Promise.resolve().then(() => s.ipcService?.releaseAlertService?.checkFromTray()).catch(() => {});
        },
      },
      {
        label: "로그 보기",
        click: function () {
          const logFilePath = getLogFilePath();
          if (logFilePath) shell.showItemInFolder(logFilePath);
        },
      },
      {
        label: "종료",
        click: function () {
          s.mainWindow.close();
          app.quit();
          s.ipcService?.vaultWorkspaceService?.saveBeforeExit();
          app.exit();
        },
      },
    ])
  );

  s.setWindowStateChangeListener(s.mainWindow);
  // s.mainWindow.webContents.session.clearCache(() => {});
};

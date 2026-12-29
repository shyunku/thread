// Keep this file self-contained: sandboxed preloads cannot require local modules.
// Main imports the same contract; renderer executes only the bridge installation.
const REQUEST_TOPICS = Object.freeze([
  "vault/sync",
  "vault/groupConflict",
  "vault/rotation",
  "vault/lostRecovery",
  "vault/backup",
  "vault/reencryption",
  "vault/bootstrap",
  "vault/windowMode",
  "vault/windowReady",
  "vault/outboxReviews",
  "vault/outboxDetail",
  "vault/resolveConflict",
  "vault/reconcileConflict",
  "vault/pairing", "vault/relay",
  "vault/registrationEndpoint", "vault/registerIdentity", "vault/activateEmpty",
  "vault/prepareIdentity", "vault/identityStatus", "vault/recoveryCode", "vault/recoveryCodePreview", "vault/copyRecoveryCode", "vault/exportRecovery", "vault/confirmRecovery",
  "vault/getStatus", "vault/create", "vault/unlock", "vault/verifyUser", "vault/skipLock", "vault/lock", "vault/revokeOtherSessions", "vault/deleteAccount",
  "system/subscribe",
  "system/terminate_signal",
  "system/relaunch",
  "system/openExternal",
  "settings/get",
  "settings/set",
  "patch-notes/state",
  "reminder/time-format",
  "patch-notes/seen",
  "system/toggle_maximize_window",
  "system/minimize_window",
  "system/close_window",
  "system/isMaximized",
  "system/modal",
  "system/modeless",
  "system/inner-modal",
  "system/close-inner-modal",
  "system/computer_idle_time",
  "system/setAsHomeWindow",
  "system/setAsLoginWindow",
  "system/stateListenReady",
  "auth/sendGoogleOauthResult",
  "auth/registerAuthInfoSync",
  "auth/deleteAuthInfo",
  "auth/loadAuthInfoSync",
  "auth/isDatabaseReady",
  "auth/signUpWithGoogleAuth",
  "auth/signUp",
  "auth/login",
  "socket/connect",
  "task/getAllTaskList",
  "task/getAllSubtaskList",
  "task/addTask",
  "task/deleteTask",
  "task/updateTaskOrder",
  "task/updateTaskTitle",
  "task/updateTaskDueDate",
  "task/updateTaskMemo",
  "task/updateTaskDone",
  "task/addTaskCategory",
  "task/deleteTaskCategory",
  "task/updateTaskRepeatPeriod",
  "task/updateTaskImportant",
  "task/updateTaskPeriod",
  "task/updateTaskAlert",
  "task/removeTaskPhoto",
  "task/duplicateTask",
  "task/restoreTask",
  "task/restoreSubtask",
  "task/undoRecurringCompletion",
  "task/createSubtask",
  "task/deleteSubtask",
  "task/updateSubtaskTitle",
  "task/updateSubtaskDueDate",
  "task/updateSubtaskDone",
  "task/updateSubtaskOrder",
  "category/getCategoryList",
  "category/createCategory",
  "category/deleteCategory",
  "category/deleteCategoryInUse",
  "category/deleteCategoryWithTasks",
  "category/updateCategoryTitle",
  "category/updateCategoryColor",
  "category/updateCategorySecret",
  "category/updateCategoryOrder",
  "device/setDeviceName",
  "tasks_categories/getTasksCategoriesList",
  "sync-v2/getStatus",
  "sync-v2/retry",
  // Task photos (#114): main's photoService ACTIONS.
  "photo/add", "photo/stage", "photo/attach", "photo/discard", "photo/remove", "photo/restore", "photo/purge", "photo/retry", "photo/states",
  "photo/image", "photo/download", "photo/gallery", "photo/usage", "photo/secretSession", "photo/sweep",
  "photo/settings", "photo/folder",
  // The quick add's AI mode (#114.5): main's aiService ACTIONS.
  "ai/settings", "ai/key", "ai/extract", "ai/cancel", "ai/transfer",
  // AI apps connected from outside (#117): main's agentService ACTIONS.
  "agent/state", "agent/verify", "agent/release", "agent/switch", "agent/connect", "agent/update", "agent/cut", "agent/activity",
  "agent/undo", "agent/clear",
  // The small window that asks for an AI app (#117.6): main's agentService ASK_ACTIONS.
  "agent/ask", "agent/ask-answer", "agent/ask-size",
  "release-alert/get",
  "release-alert/download",
  "release-alert/install",
  "release-alert/update",
  "release-alert/cancel",
  "update_check@continue"
]);
const EVENT_TOPICS = Object.freeze([
  "vault/status",
  "inner-modal",
  "close-inner-modal",
  "isMaximizable",
  "win_state_changed",
  "__window_param__",
  "auth/tokenUpdated",
  "auth/accountDeleted",
  "auth/googleOauthResult",
  "sync-v2/state",
  "sync-v2/status",
  "photo/state",
  "agent/state",
  "agent/changes",
  "agent/ask",
  "release-alert/available",
  "release-alert/open",
  "reminder/open",
  "release_download@initial",
  "release_download@state",
  "release_download@done",
  "release_download@skip",
  "release_install@state",
  "update_check@failed"
]);
const UPDATE_EVENTS = Object.freeze(EVENT_TOPICS.filter(topic =>
  topic.startsWith("release_download@") || topic === "release_install@state" ||
  topic === "update_check@failed"));
const canReceive = topic => REQUEST_TOPICS.includes(topic) || EVENT_TOPICS.includes(topic);

if (process.type === "renderer") {
  const { contextBridge, ipcRenderer } = require("electron");
  // No privileged API in subframes or in remotely opened OAuth windows.
  if (process.isMainFrame) {
    const requests = {};
    for (const topic of REQUEST_TOPICS) {
      requests[topic] = (...args) => ipcRenderer.send(topic, ...args);
    }
    contextBridge.exposeInMainWorld("thread", Object.freeze({
      isDevelopment: process.env.NODE_ENV !== "production",
      secureLogs: process.env.THREAD_SECURE_LOGS === "1",
      requests: Object.freeze(requests),
      listen(topic, callback) {
        if (!canReceive(topic) || typeof callback !== "function")
          throw new Error("IPC_CHANNEL_NOT_ALLOWED");
        // Never expose IpcRendererEvent.sender or other Electron objects.
        const handler = (_event, ...args) => callback(...args);
        ipcRenderer.on(topic, handler);
        return () => ipcRenderer.removeListener(topic, handler);
      },
    }));
  }
} else {
  module.exports = { REQUEST_TOPICS, EVENT_TOPICS, UPDATE_EVENTS, canReceive };
}

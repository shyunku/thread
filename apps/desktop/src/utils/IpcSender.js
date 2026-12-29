import * as uuid from "uuid";
import { colorize } from "./Common";

const bridge = window.thread;
const subscriptions = new Map();
// Preserve callback semantics without exposing Electron or unrestricted IPC.
const ipcRenderer = {
  send(topic, ...args) {
    if (!bridge || !Object.prototype.hasOwnProperty.call(bridge.requests, topic))
      throw new Error("IPC_CHANNEL_NOT_ALLOWED");
    bridge.requests[topic](...args);
  },
  on(topic, callback) {
    const stop = bridge.listen(topic, (...args) => callback(null, ...args));
    if (!subscriptions.has(topic)) subscriptions.set(topic, new Map());
    subscriptions.get(topic).set(callback, stop);
  },
  once(topic, callback) {
    const listener = (...args) => {
      ipcRenderer.removeListener(topic, listener);
      callback(...args);
    };
    ipcRenderer.on(topic, listener);
  },
  removeListener(topic, callback) {
    subscriptions.get(topic)?.get(callback)?.();
    subscriptions.get(topic)?.delete(callback);
  },
  removeAllListeners() {
    for (const listeners of subscriptions.values())
      for (const stop of listeners.values()) stop();
    subscriptions.clear();
  },
};

const subscribed = {
  "system/subscribe": {},
};

// Main resolves the actual window from event.sender, never a supplied ID.
const currentWebContents = { id: null };
const currentWindow = { id: null };

const topicHandlers = {};

const autoSubscribe = (topic) => {
  if (subscribed.hasOwnProperty(topic)) return;
  IpcSender.subscribe(topic);
  subscribed[topic] = true;
};

const sender = (topic, callback, ...arg) => {
  autoSubscribe(topic);
  const sendId = uuid.v4();
  if (topic !== "system/subscribe" && !topic.startsWith("vault/")) {
    console.debug(
      `IpcRenderer --> ${colorize.yellow(
        `[${sendId?.substring(0, 3) ?? "unknown"}]`
      )} ${colorize.magenta(topic)}`
    );
  }
  let listener = IpcSender.on(topic, (reqId, ...result) => {
    if (reqId !== sendId) return;
    IpcSender.off(topic, listener);
    return callback?.(...result);
  });
  return ipcRenderer.send(topic, sendId, ...arg);
};

const silentSender = (topic, param, ...arg) => {
  autoSubscribe(topic);
  return ipcRenderer.send(topic, param, ...arg);
};

const IpcSender = {
  vault: {
    windowMode:(mode,callback)=>sender("vault/windowMode",callback,mode),
    windowReady:(callback)=>sender("vault/windowReady",callback),
    rotation:(action,input,callback)=>sender("vault/rotation",callback,action,input),
    lostRecovery:(action,input,callback)=>sender("vault/lostRecovery",callback,action,input),
    backup:(action,input,callback)=>sender("vault/backup",callback,action,input),
    reencryption:(action,input,callback)=>sender("vault/reencryption",callback,action,input),
    bootstrap:(uid,callback)=>sender("vault/bootstrap",callback,uid),
    pairing:(action,input,callback)=>sender("vault/pairing",callback,action,input),
    relay:(action,input,callback)=>sender("vault/relay",callback,action,input),
    registrationEndpoint:callback=>sender("vault/registrationEndpoint",callback),
    registerIdentity:callback=>sender("vault/registerIdentity",callback),
    activateEmpty:callback=>sender("vault/activateEmpty",callback),
    prepareIdentity:callback=>sender("vault/prepareIdentity",callback),
    identityStatus:callback=>sender("vault/identityStatus",callback),
    recoveryCode:callback=>sender("vault/recoveryCode",callback),
    recoveryCodePreview:callback=>sender("vault/recoveryCodePreview",callback),
    copyRecoveryCode:callback=>sender("vault/copyRecoveryCode",callback),
    exportRecovery:callback=>sender("vault/exportRecovery",callback),
    confirmRecovery:(code,callback)=>sender("vault/confirmRecovery",callback,code),
    status:callback=>sender("vault/getStatus",callback),
    create:(password,callback)=>sender("vault/create",callback,password),
    unlock:(method,password,callback)=>sender("vault/unlock",callback,method,password),
    // The same unlock that also turns on the lock-screen skip at start (#111).
    unlockRemember:(method,password,callback)=>sender("vault/unlock",callback,method,password,true),
    // This account's skip at start: action "get" / "off" answer {skipLockOnStart}; "on"
    // confirms the user in main (input like verifyUser) and answers verifyUser's answer, with
    // skipLockOnStart:true once on.
    skipLock:(action,input,callback)=>sender("vault/skipLock",callback,action,input||{}),
    // Confirms the user the way the vault opens (secret categories). input: {} for the
    // vault's own method, or {method:"os"} / {method:"password",password}. The reply data
    // is {verified, method, code?, osAvailable?, passwordAvailable?}.
    verifyUser:(input,callback)=>sender("vault/verifyUser",callback,input||{}),
    // Calls back when this account's vault locks (screen lock, suspend, 잠그기), so
    // session-only unlocks can be dropped. Returns a function that stops listening.
    onLocked:(uid,callback)=>{
     const listener=IpcSender.onAll("vault/status",({data}={})=>{if(data?.phase==="LOCKED"&&(uid==null||data.uid===uid))callback(data);});
     return ()=>IpcSender.off("vault/status",listener);
    },
    lock:callback=>sender("vault/lock",callback),
    revokeOtherSessions:callback=>sender("vault/revokeOtherSessions",callback),
    // Deletes the account after confirming the user (input like verifyUser). The reply data is
    // {deleted:true} or {deleted:false,code,...} (see VaultWorkspaceService.deleteAccount).
    deleteAccount:(input,callback)=>sender("vault/deleteAccount",callback,input||{}),
  },
  releaseAlerts: {
    get: callback => sender("release-alert/get", callback),
    download: callback => sender("release-alert/download", callback),
    install: callback => sender("release-alert/install", callback),
    update: callback => sender("release-alert/update", callback),
    cancel: callback => sender("release-alert/cancel", callback),
  },
  appSettings: {
    get: (callback) => sender("settings/get", callback),
    set: (patch, callback) => sender("settings/set", callback, patch),
  },
  // Task photos (#114). Contract: .local/issues/270/photo-ipc.md. Every callback gets
  // {success, data}; a refusal's data is {code}. Images are prepared first with
  // utils/photoImage.preparePhoto (an image: {name, full, preview}); keys and blob ids never
  // reach the renderer.
  photo: {
    // Pasted images onto an existing task -> [state]
    add: (taskId, images, callback) => sender("photo/add", callback, taskId, images),
    // Quick add, before the task exists -> [state] (stageId = photoId). options.defer: AI mode
    // reads them and uploads only if they are attached.
    stage: (images, options, callback) => sender("photo/stage", callback, images, options || {}),
    // Staged photos onto a task made without them (task/addTask with photos [{stage}] does it too).
    attach: (taskId, stageIds, callback) => sender("photo/attach", callback, taskId, stageIds),
    discard: (stageIds, callback) => sender("photo/discard", callback, stageIds),
    // A photo off a task: cancels an upload, or takes a listed one off (task/removeTaskPhoto).
    // Kept by main for this run so restore can put it back.
    remove: (taskId, photoId, callback) => sender("photo/remove", callback, taskId, photoId),
    // The undo of remove: [{taskId, photoId}] back where they were -> {restored, failed}.
    restore: (items, callback) => sender("photo/restore", callback, items),
    // The undo of these removes is over: their blobs go from the server now (the ones no task
    // lists) -> {deleted, pending}.
    purge: (items, callback) => sender("photo/purge", callback, items),
    // Failed / over-quota / over-limit uploads again now (one photo, or all with null).
    retry: (photoId, callback) => sender("photo/retry", callback, photoId ?? null),
    // Upload states now (then follow onState).
    states: (callback) => sender("photo/states", callback),
    // {url (data:), variant, ...}; options.variant "preview" (default) | "full".
    image: (photoId, options, callback) => sender("photo/image", callback, photoId, options || {}),
    // Save dialog; options.variant "original" (default) | "preview" ("미리보기 내려받기").
    download: (photoId, options, callback) => sender("photo/download", callback, photoId, options || {}),
    gallery: (callback) => sender("photo/gallery", callback),
    usage: (callback) => sender("photo/usage", callback),
    // Tell main the secret categories were unlocked (right after vault.verifyUser) or locked.
    secretSession: (unlocked, callback) => sender("photo/secretSession", callback, unlocked === true),
    sweep: (callback) => sender("photo/sweep", callback),
    // {copy, folder, defaultFolder, customFolder, attachAi, copyError}; set takes {copy?, folder?, attachAi?}.
    settings: (callback) => sender("photo/settings", callback, "get"),
    setSettings: (patch, callback) => sender("photo/settings", callback, "set", patch),
    // "open" (Explorer) | "choose" (folder dialog, saves it).
    folder: (action, callback) => sender("photo/folder", callback, action),
    // Upload state events; returns a function that stops listening.
    onState: (callback) => {
      const listener = IpcSender.onAll("photo/state", ({ data } = {}) => data && callback(data));
      return () => IpcSender.off("photo/state", listener);
    },
  },
  // The quick add's AI mode (#114.5, main public/electron/ai/aiService.js). Every callback gets
  // {success, data}; a refusal's data is {code} (AI_*). The API keys never reach the renderer: the
  // settings view has per company {hasKey, hint, check}.
  ai: {
    // {provider, models, confirm, noticeSeen, attachPhotos, catalog, names, keys, locked}
    settings: (callback) => sender("ai/settings", callback, "get"),
    // patch: {provider?, models?: {<company>: name}, confirm?, noticeSeen?} -> the view.
    setSettings: (patch, callback) => sender("ai/settings", callback, "set", patch),
    // Keeps (key "" removes) a company's key, encrypted for this PC and account -> the view.
    setKey: (provider, key, callback) => sender("ai/key", callback, "set", { provider, key }),
    // A cheap call only a valid key answers; the view with keys[provider].check "ok" | "bad".
    checkKey: (provider, callback) => sender("ai/key", callback, "check", { provider }),
    // {text, stageIds} -> {tasks, provider, model}. requestId names it for cancel.
    extract: (input, requestId, callback) => sender("ai/extract", callback, input, requestId),
    cancel: (requestId, callback) => sender("ai/cancel", callback, requestId ?? null),
    // "create" -> {qr, expiresAt, provider, model}; "open" {qr} -> the view with imported {provider, model}.
    transfer: (action, input, callback) => sender("ai/transfer", callback, action, input || {}),
  },
  // AI apps outside Thread (#117.3, main public/electron/agent/agentService.js). Every callback gets
  // {success, data}; a refusal's data is {code} (AGENT_*, VAULT_*). Most requests answer the whole
  // view: {on, problem, locked, visible, server, helper, home, connections}.
  agent: {
    state: (callback) => sender("agent/state", callback),
    // The user check for {purpose, connection?}: input as vault.verifyUser with the purpose. The
    // reply data is {verified: true, ticket, newId?} or verifyUser's refusal.
    verify: (input, callback) => sender("agent/verify", callback, input || {}),
    // The dialog the ticket was for closed.
    release: (ticket, callback) => sender("agent/release", callback, ticket),
    // {on, ticket?}: turning on needs the ticket.
    toggle: (input, callback) => sender("agent/switch", callback, input),
    // {ticket, app, read, write, delete}: makes the connection of the ticket's newId, or changes it
    // while no AI app has connected with it.
    connect: (input, callback) => sender("agent/connect", callback, input),
    // {id, patch: {name} | {read, write, delete} | {grants} | {ask}, ticket?}
    update: (input, callback) => sender("agent/update", callback, input),
    cut: (id, callback) => sender("agent/cut", callback, id),
    // {ids?, limit?} -> {items, more, undoable}, newest first; undoable: how many of all changes can
    // still be undone, not with ids. Main leaves out the names of secret tasks while the secret
    // categories are locked.
    activity: (input, callback) => sender("agent/activity", callback, input || {}),
    // {ids, reveal?} -> {changes, skipped}; the code CHANGE_REVEALS comes with {count}.
    undo: (input, callback) => sender("agent/undo", callback, input),
    clear: (callback) => sender("agent/clear", callback),
    // Of the window that asks for an AI app (AskWindow.js), answered to nobody else: the question on
    // the screen or null, {id, answer, password?, categories?} -> what agentAsk.js answer() says, and
    // how high the page is.
    ask: (callback) => sender("agent/ask", callback),
    answerAsk: (input, callback) => sender("agent/ask-answer", callback, input),
    askSize: (height, callback) => sender("agent/ask-size", callback, height),
    // Events; each returns a function that stops listening. onState also hears the answers of
    // state(), a refusal among them, so only a view gets through.
    onState: (callback) => {
      const listener = IpcSender.onAll("agent/state", ({ success, data } = {}) => success && data && callback(data));
      return () => IpcSender.off("agent/state", listener);
    },
    // {added: [change id], updated: [change id]}
    onChanges: (callback) => {
      const listener = IpcSender.onAll("agent/changes", ({ success, data } = {}) => success && data && callback(data));
      return () => IpcSender.off("agent/changes", listener);
    },
    // The question changed: ask again. Main sends no question with it.
    onAsk: (callback) => {
      const listener = IpcSender.onAll("agent/ask", ({ success, data } = {}) => success && data?.changed && callback());
      return () => IpcSender.off("agent/ask", listener);
    },
  },
  // Due reminders (#91): main writes the notification text in the user's clock format.
  reminders: {
    setTimeFormat: (value) => sender("reminder/time-format", () => {}, value),
  },
  patchNotes: {
    state: (callback) => sender("patch-notes/state", callback),
    seen: (callback) => sender("patch-notes/seen", callback),
  },
  openExternal: (target, callback) => sender("system/openExternal", callback, target),
  syncV2: {
    getStatus: (callback) => sender("sync-v2/getStatus", callback),
    retry: (callback) => sender("sync-v2/retry", callback),
  },
  silentSender,
  system: {
    terminateSignal: () => {
      sender("system/terminate_signal", null, currentWindow.id);
    },
    relaunch: () => {
      sender("system/relaunch", null);
    },
    // Maximizes, or puts back a maximized window (#113: main goes by the real state). The reply
    // data is whether it is maximized now.
    toggleMaximizeWindow: (callback) => {
      sender("system/toggle_maximize_window", callback, currentWindow.id);
    },
    minimizeWindow: () => {
      sender("system/minimize_window", null, currentWindow.id);
    },
    closeWindow: () => {
      sender("system/close_window", null, currentWindow.id);
    },
    isMaximized: (callback) => {
      sender("system/isMaximized", callback, currentWindow.id);
    },
    modal: (url, windowProperty = {}, parameter) => {
      sender(
        "system/modal",
        null,
        currentWindow.id,
        url,
        windowProperty,
        parameter
      );
    },
    modeless: (url, windowProperty = {}, parameter) => {
      sender(
        "system/modeless",
        null,
        currentWindow.id,
        url,
        windowProperty,
        parameter
      );
    },
    innerModal: (route, data) => {
      sender("system/inner-modal", null, route, data);
    },
    inputPromptModal: (title, placeholder, data, callback) => {
      IpcSender.system.innerModal("system/input-prompt", {
        title,
        placeholder,
        data,
        callback,
      });
    },
    closeInnerModal: (route, data) => {
      sender("system/close-inner-modal", null, route, data);
    },
    getComputerIdleTime: () => {
      sender("system/computer_idle_time");
    },
  },
  req: {
    system: {
      setAsHomeWindow: (callback) => {
        sender("system/setAsHomeWindow", callback);
      },
      setAsLoginWindow: (callback) => {
        sender("system/setAsLoginWindow", callback);
      },
      stateListenReady: (ready, callback) => {
        sender("system/stateListenReady", callback, ready);
      },
    },
    auth: {
      sendGoogleOauthResult: (result, callback) => {
        sender("auth/sendGoogleOauthResult", callback, result);
      },
      registerAuthInfoSync: async (userId, accessToken, refreshToken) => {
        return new Promise((resolve, reject) => {
          sender(
            "auth/registerAuthInfoSync",
            ({ success, data }) => {
              if (success) resolve(data);
              else reject(data);
            },
            userId,
            accessToken,
            refreshToken
          );
        });
      },
      deleteAuthInfoSync: async (userId) => {
        return new Promise((resolve, reject) => {
          sender(
            "auth/deleteAuthInfo",
            ({ success, data }) => {
              console.log("came");
              if (success) resolve(data);
              else reject(data);
            },
            userId
          );
        });
      },
      loadAuthInfoSync: async (userId) => {
        return new Promise((resolve, reject) => {
          sender(
            "auth/loadAuthInfoSync",
            ({ success, data }) => {
              if (success) resolve(data);
              else reject(data);
            },
            userId
          );
        });
      },
      isDatabaseReady: (userId, callback) => {
        sender("auth/isDatabaseReady", callback, userId);
      },
      signUpWithGoogleAuth: (signupRequest, callback) => {
        sender("auth/signUpWithGoogleAuth", callback, signupRequest);
      },
      signUp: (signupRequest, callback) => {
        sender("auth/signUp", callback, signupRequest);
      },
      login: (loginRequest, callback) => {
        sender("auth/login", callback, loginRequest);
      },
    },
    socket: {
      tryConnect: (userId, accessToken, refreshToken, callback) => {
        sender("socket/connect", callback, userId, accessToken, refreshToken);
      },
    },
    task: {
      getTaskList: (callback) => {
        sender("task/getAllTaskList", callback);
      },
      getSubtaskList: (callback) => {
        sender("task/getAllSubtaskList", callback);
      },
      addTask: (task, callback) => {
        sender("task/addTask", callback, task);
      },
      deleteTask: (taskId, callback) => {
        sender("task/deleteTask", callback, taskId);
      },
      updateTaskOrder: (taskId, targetTaskId, afterTarget, callback) => {
        sender(
          "task/updateTaskOrder",
          callback,
          taskId,
          targetTaskId,
          afterTarget
        );
      },
      updateTaskTitle: (taskId, title, callback) => {
        sender("task/updateTaskTitle", callback, taskId, title);
      },
      updateTaskDueDate: (taskId, dueDate, callback) => {
        sender("task/updateTaskDueDate", callback, taskId, dueDate);
      },
      updateTaskMemo: (taskId, memo, callback) => {
        sender("task/updateTaskMemo", callback, taskId, memo);
      },
      updateTaskDone: (taskId, done, doneAt, callback) => {
        sender("task/updateTaskDone", callback, taskId, done, doneAt);
      },
      addTaskCategory: (taskId, categoryId, callback) => {
        sender("task/addTaskCategory", callback, taskId, categoryId);
      },
      deleteTaskCategory: (taskId, categoryId, callback) => {
        sender("task/deleteTaskCategory", callback, taskId, categoryId);
      },
      updateTaskRepeatPeriod: (taskId, repeatPeriod, callback) => {
        sender("task/updateTaskRepeatPeriod", callback, taskId, repeatPeriod);
      },
      updateTaskImportant: (taskId, important, callback) => {
        sender("task/updateTaskImportant", callback, taskId, important);
      },
      // Periods (#109): the due (end) and the start in one change. due and start are ms (or Date); start
      // 0 (or equal to the due) means no period; a due of 0 clears both. A start after the due
      // is refused (INVALID_PERIOD).
      updateTaskPeriod: (taskId, due, start, callback) => {
        sender("task/updateTaskPeriod", callback, taskId, { due: Number(due) || 0, start: Number(start) || 0 });
      },
      // A task's own alert for one side: side "start" | "end", value "on" | "off" | null
      // (null follows the settings again).
      updateTaskAlert: (taskId, side, value, callback) => {
        sender("task/updateTaskAlert", callback, taskId, side, value ?? null);
      },
      // Photos (#114): takes a listed photo off the task (photo.remove below also cancels one
      // still uploading). Adding goes through the photo requests (main encrypts and uploads first).
      removeTaskPhoto: (taskId, photoId, callback) => {
        sender("task/removeTaskPhoto", callback, taskId, photoId);
      },
      // New not-done copy with title, memo, due, repeat, importance, categories and
      // subtasks, queued as one change. newTaskId is optional.
      duplicateTask: (taskId, newTaskId, callback) => {
        sender(
          "task/duplicateTask",
          callback,
          taskId,
          newTaskId ? { tid: newTaskId } : undefined
        );
      },
      // The undo notice (#107), each queued as one change: a deleted task back from its
      // snapshot (new ids; tid is the new task's id), a deleted subtask back next to its old
      // neighbour ({ prevId, nextId }), and a recurring completion taken back (E2EE only;
      // dueDate is the due it had before the completion).
      restoreTask: (snapshot, callback) => {
        sender("task/restoreTask", callback, snapshot);
      },
      restoreSubtask: (taskId, subtask, near, callback) => {
        sender("task/restoreSubtask", callback, taskId, subtask, near);
      },
      undoRecurringCompletion: (taskId, dueDate, callback) => {
        sender("task/undoRecurringCompletion", callback, taskId, { due_date: dueDate });
      },
      createSubtask: (subtask, taskId, callback) => {
        sender("task/createSubtask", callback, subtask, taskId);
      },
      deleteSubtask: (taskId, subtaskId, callback) => {
        sender("task/deleteSubtask", callback, taskId, subtaskId);
      },
      updateSubtaskTitle: (taskId, subtaskId, title, callback) => {
        sender("task/updateSubtaskTitle", callback, taskId, subtaskId, title);
      },
      updateSubtaskDueDate: (taskId, subtaskId, dueDate, callback) => {
        sender(
          "task/updateSubtaskDueDate",
          callback,
          taskId,
          subtaskId,
          dueDate
        );
      },
      updateSubtaskDone: (taskId, subtaskId, done, doneAt, callback) => {
        sender(
          "task/updateSubtaskDone",
          callback,
          taskId,
          subtaskId,
          done,
          doneAt
        );
      },
      // Moves the subtask next to anchorId among the task's subtasks (after it when
      // afterAnchor, else before). E2EE only, like the category order (#106).
      updateSubtaskOrder: (taskId, subtaskId, anchorId, afterAnchor, callback) => {
        sender(
          "task/updateSubtaskOrder",
          callback,
          taskId,
          subtaskId,
          anchorId,
          afterAnchor
        );
      },
    },
    category: {
      getCategoryList: (callback) => {
        sender("category/getCategoryList", callback);
      },
      createCategory: (category, callback) => {
        sender("category/createCategory", callback, category);
      },
      deleteCategory: (categoryId, callback) => {
        sender("category/deleteCategory", callback, categoryId);
      },
      // Takes the category off all its tasks, then deletes it (tasks stay).
      deleteCategoryInUse: (categoryId, callback) => {
        sender("category/deleteCategoryInUse", callback, categoryId);
      },
      // Deletes every task that has the category (with their subtasks), then the
      // category, in one change set.
      deleteCategoryWithTasks: (categoryId, callback) => {
        sender("category/deleteCategoryWithTasks", callback, categoryId);
      },
      // Moves the category next to anchorId (after it when afterAnchor, else before).
      // E2EE only; see utils/categoryOrder.js for the order and the anchor helper.
      updateCategoryOrder: (categoryId, anchorId, afterAnchor, callback) => {
        sender(
          "category/updateCategoryOrder",
          callback,
          categoryId,
          anchorId,
          afterAnchor
        );
      },
      updateCategoryTitle: (categoryId, title, callback) => {
        sender("category/updateCategoryTitle", callback, categoryId, title);
      },
      updateCategoryColor: (categoryId, color, callback) => {
        sender("category/updateCategoryColor", callback, categoryId, color);
      },
      // Makes the category secret (true) or normal (false), on every device.
      updateCategorySecret: (categoryId, secret, callback) => {
        sender("category/updateCategorySecret", callback, categoryId, secret);
      },
    },
    tasks_categories: {
      getTasksCategoriesList: (callback) => {
        sender("tasks_categories/getTasksCategoriesList", callback);
      },
    },
    // Device names (#77), E2EE only. Main refuses it while name writing is off.
    device: {
      setDeviceName: (deviceId, name, callback) => {
        sender("device/setDeviceName", callback, deviceId, name);
      },
    },
  },
  test: {
    signal: (param) => {
      sender("test_signal", null, param);
    },
  },
  subscribe: (topics) => {
    ipcRenderer.send("system/subscribe", null, currentWebContents.id, topics);
  },
  // unsubscribe: (topics) => {
  //   sender("system/unsubscribe", null, currentWebContents.id, topics);
  // },
  off: (topic, callback) => {
    if (topicHandlers[topic]) {
      topicHandlers[topic] = topicHandlers[topic].filter((handler) => handler !== callback);
    }
    return ipcRenderer.removeListener(topic, callback);
  },
  offAll: (topic) => {
    let handlers = topicHandlers[topic] ?? [];
    handlers.forEach((handler) => {
      ipcRenderer.removeListener(topic, handler);
    });
  },
  removeAllListeners: () => {
    console.warn(
      `Do not use removeAllListeners() as possible. It interferes with the internal logic.`
    );
    ipcRenderer.removeAllListeners();
  },
  sendCallback: (topic, data) => {
    sender("__callback__", null, topic, data);
  },
  // listen only for designated request ID (request ID unknown)
  on: (topic, callback) => {
    autoSubscribe(topic);
    const originalCallback = callback;
    const newCallback = (e, reqId, ...data) => {
      if (reqId == null) return;
      console.debug(
        `IpcRenderer <-- ${colorize.cyan(
          `[${reqId?.substr(0, 3) ?? "unknown"}]`
        )} ${colorize.magenta(topic)}`
      );
      originalCallback(reqId, ...data);
    };
    ipcRenderer.on(topic, newCallback);
    return newCallback;
  },
  // listen for all request ID
  onAll: (topic, callback) => {
    autoSubscribe(topic);
    const newCallback = (e, reqId, ...data) => {
      // v2 mutations publish one durable view event, not legacy per-action
      // transitions. Request-scoped callbacks still receive their ACK.
      if (data[0]?.data?.syncV2Ack) return;
      console.debug(
        `IpcRenderer <-- ${colorize.yellow(`[ALL]`)} ${colorize.magenta(
          topic
        )}`
      );
      return callback(...data);
    };

    if (topicHandlers[topic] == null) topicHandlers[topic] = [];
    topicHandlers[topic].push(newCallback);
    ipcRenderer.on(topic, newCallback);
    return newCallback;
  },
  once: (topic, callback) => {
    const originalCallback = callback.bind({});
    callback = (e, data) => {
      originalCallback(data);
    };
    ipcRenderer.once(topic, callback);
  },
  onFromPrevPage: (callback) => {
    IpcSender.on("__window_param__", callback);
  },
  emit: (...arg) => {
    sender(...arg);
  },
};

export default IpcSender;

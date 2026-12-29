import "./utils/secureLogs";
import React from "react";
import ReactDOM from "react-dom/client";
import { configureStore } from "@reduxjs/toolkit";
import persistStore from "redux-persist/es/persistStore";
import { Provider } from "react-redux";
import { PersistGate } from "redux-persist/integration/react";
import MainRouter from "routers/MainRouter";
import AxiosMiddleware from "middlewares/axios.middleware";
import rootReducer from "store/rootReducer";
import reportWebVitals from "./reportWebVitals";

// Import styles
import "styles/reset.scss";
import "styles/fonts.scss";
import "styles/index.scss";
import Toast from "molecules/Toast";
import Prompt from "molecules/Prompt";
import Loading from "molecules/Loading";
import ModalRouter from "./routers/ModalRouter";
import { isDevMode } from "./utils/Common";
import "styles/surfaces.scss";
import ReleaseAlert from "./components/ReleaseAlert";
import PatchNotes from "./components/PatchNotes";
import SettingsModal from "./modals/Settings.modal";
import AskWindow from "./components/agent/AskWindow";

if (isDevMode()) {
  window.document.title = "Thread (Dev)";
}

const store = configureStore({
  reducer: rootReducer,
  middleware: (defaultMiddleware) =>
    defaultMiddleware({ serializableCheck: false }),
});

const settingsPreview = process.env.NODE_ENV === "development" &&
  window.location.hash.startsWith("#/__settings-preview");
const previewParams = new URLSearchParams(window.location.hash.split("?")[1] || "");
const previewTab = previewParams.get("tab");
const previewPanel = previewParams.get("panel");
if (settingsPreview) {
  // Dev-only synthetic IPC; this branch is removed from production builds.
  require("./preview/settingsPreviewIpc").installSettingsPreviewIpc(
    require("./utils/IpcSender").default, { recovery: previewParams.get("recovery") || "confirmed", latency: Number(previewParams.get("latency")) || 250,
      deviceNames: previewParams.get("names") === "on" });
}
// Dev-only main window with synthetic tasks, used for website screenshots.
const appPreview = process.env.NODE_ENV === "development" &&
  window.location.hash.startsWith("#/__app-preview");
if (appPreview) {
  require("./preview/appPreview").installAppPreviewIpc(require("./utils/IpcSender").default, previewParams);
  store.dispatch(require("./store/accountSlice").setAccount({ uid: "preview", username: "Thread", offlineMode: false }));
}
// Dev previews take display prefs from the URL, e.g. dueFormat=auto&timeFormat=24&showRemain=false.
if (settingsPreview || appPreview) {
  const { prefsFromParams, setPrefs } = require("./store/prefsSlice");
  store.dispatch(setPrefs(prefsFromParams(previewParams)));
}
// The small window that asks for an AI app (#117.6) has a page of its own, without the store.
const askPreview = process.env.NODE_ENV === "development" &&
  window.location.hash.startsWith("#/__ask-preview");
if (askPreview) require("./preview/askPreview").installAskPreviewIpc(require("./utils/IpcSender").default, previewParams);
const askWindow = askPreview || window.location.hash.startsWith("#/agent-ask");
if (askWindow) document.documentElement.classList.add("ask-window");
const persistor = settingsPreview || appPreview || askWindow ? null : persistStore(store);
const root = ReactDOM.createRoot(document.getElementById("root"));
const AppPreview = appPreview ? require("./preview/appPreview").default : null;
root.render(askWindow ? <AskWindow /> : appPreview ? (
  <Provider store={store}>
    <AppPreview />
    {previewParams.get("patchNotes") && <PatchNotes preview={require("./preview/patchNotesPreview").patchNotesPreview(previewParams)} />}
    {previewParams.get("update") && <ReleaseAlert />}
  </Provider>
) : settingsPreview ? (
  <Provider store={store}>
    <SettingsModal id="SETTINGS_PREVIEW" preview previewTab={previewTab} previewPanel={previewPanel} />
  </Provider>
) : (
  <Provider store={store}>
    <PersistGate loading={null} persistor={persistor}>
      <ModalRouter />
      <Prompt.Prompt />
      <Toast.Toaster />
      <Loading.Loading />
      <MainRouter />
      <ReleaseAlert />
      <AxiosMiddleware />
    </PersistGate>
  </Provider>
));

// If you want to start measuring performance in your app, pass a function
// to log results (for example: reportWebVitals(console.log))
// or send to an analytics endpoint. Learn more: https://bit.ly/CRA-vitals
reportWebVitals();

import { useEffect, useRef, useState } from "react";
import {
  VscChromeClose,
  VscChromeMaximize,
  VscChromeMinimize,
  VscChromeRestore,
  VscSearch,
} from "react-icons/vsc";
import IpcSender from "utils/IpcSender";
import PackageJson from "../../package.json";
import { TOP_BAR_SLOT_ID } from "./SecretLock";
import UpdateButton, { useReleaseAlert } from "./UpdateButton";
import "./TopBar.scss";

const TopBar = ({ searchQuery = "", setSearchQuery }) => {
  const [maximized, setMaximized] = useState(false);
  const update = useReleaseAlert();
  const searchRef = useRef(null);
  useEffect(() => {
    // Listening first, then asking: a change after the answer still comes (#113).
    const listener = IpcSender.onAll(
      "win_state_changed",
      ({ success, data }) => {
        if (success && (data === "maximize" || data === "unmaximize"))
          setMaximized(data === "maximize");
      }
    );
    IpcSender.system.isMaximized(({ success, data }) => {
      if (success) setMaximized(data === true);
    });
    const onKeyDown = (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        // A window that keeps the search out (the AI confirm window) stays where it is.
        if (document.querySelector("[data-blocks-search]")) return;
        searchRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      IpcSender.off("win_state_changed", listener);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  return (
    <header className="component top-bar">
      <div className="brand">
        <img src={process.env.PUBLIC_URL + "/logo192.png"} alt="Thread" />
        <span className="build-label">
          {process.env.NODE_ENV === "development" ? "DEV" : `Thread ${PackageJson.version}`}
        </span>
      </div>
      <div className="drag-section" />
      <div className="workspace-search">
        <VscSearch aria-hidden="true" />
        <input
          ref={searchRef}
          aria-label="현재 카테고리에서 할 일 검색"
          placeholder="할 일, 메모, 카테고리 검색…"
          value={searchQuery}
          onChange={(e) => setSearchQuery?.(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              setSearchQuery?.("");
              e.currentTarget.blur();
            }
          }}
        />
        {searchQuery ? (
          <button
            className="clear-search"
            aria-label="검색 지우기"
            onClick={() => setSearchQuery?.("")}
          >
            <VscChromeClose />
          </button>
        ) : (
          <kbd>Ctrl K</kbd>
        )}
      </div>
      {/* The main screen puts its secret lock here (SecretLock). */}
      <div id={TOP_BAR_SLOT_ID} className="top-bar-slot" />
      <UpdateButton update={update} />
      <div className="menu-section">
        <button
          className="menu-item"
          aria-label="최소화"
          data-tip="최소화"
          onClick={() => IpcSender.system.minimizeWindow()}
        >
          <VscChromeMinimize />
        </button>
        <button
          className="menu-item"
          aria-label={maximized ? "이전 크기로" : "최대화"}
          data-tip={maximized ? "이전 크기로" : "최대화"}
          onClick={() =>
            IpcSender.system.toggleMaximizeWindow(({ success, data } = {}) => {
              if (success) setMaximized(data === true);
            })
          }
        >
          {maximized ? <VscChromeRestore /> : <VscChromeMaximize />}
        </button>
        <button
          className="menu-item close"
          aria-label="창 닫기"
          data-tip="닫기"
          onClick={() => IpcSender.system.closeWindow()}
        >
          <VscChromeClose />
        </button>
      </div>
    </header>
  );
};
export default TopBar;

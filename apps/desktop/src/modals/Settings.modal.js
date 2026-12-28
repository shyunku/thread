import Modal from "../molecules/Modal";
import "./Settings.modal.scss";
import {
  IoDesktopOutline,
  IoImageOutline,
  IoInformationCircleOutline,
  IoPersonOutline,
  IoSettingsOutline,
  IoShieldOutline,
} from "react-icons/io5";
import { useEffect, useRef, useState } from "react";
import { SETTINGS_PAGE_EVENT } from "../components/photo/photoStore";
import { PlugIcon, SparkIcon } from "../molecules/pickers/icons";
import SettingAgent from "./settings/Agent.settings";
import SettingAi from "./settings/Ai.settings";
import SettingInfo from "./settings/Info.settings";
import SettingCommon from "./settings/Common.settings";
import SettingData from "./settings/Data.settings";
import SettingAccount from "./settings/Account.settings";
import SettingPhoto from "./settings/Photo.settings";
import SettingSystem from "./settings/System.settings";

// Each page renders its own heading (SettingsPage) so it can add page actions. AI (#114.5), 앱 연결
// (#117) and 사진 (#114) come after 일반.
const SETTING_MENU = {
  GENERAL: { label: "일반", icon: <IoSettingsOutline />, page: (props) => <SettingCommon {...props} /> },
  AI: { label: "AI", icon: <SparkIcon size={16} />, page: (props) => <SettingAi {...props} /> },
  AGENT: { label: "앱 연결", icon: <PlugIcon size={16} />, page: (props) => <SettingAgent {...props} /> },
  PHOTO: { label: "사진", icon: <IoImageOutline />, page: (props) => <SettingPhoto {...props} /> },
  DATA: { label: "데이터 및 보안", icon: <IoShieldOutline />, page: (props) => <SettingData {...props} /> },
  SYSTEM: { label: "시스템", icon: <IoDesktopOutline />, page: (props) => <SettingSystem {...props} /> },
  ACCOUNT: { label: "계정", icon: <IoPersonOutline />, page: (props) => <SettingAccount {...props} /> },
  ABOUT: { label: "정보", icon: <IoInformationCircleOutline />, page: (props) => <SettingInfo {...props} /> },
};
const PREVIEW_MENU = { general: "GENERAL", ai: "AI", agent: "AGENT", photo: "PHOTO", data: "DATA", account: "ACCOUNT", system: "SYSTEM", about: "ABOUT" };

const SettingsModal = ({ preview = false, previewTab, previewPanel, ...props }) => {
  const [activeMenu, setActiveMenu] = useState(preview ? PREVIEW_MENU[previewTab] || "GENERAL" : "GENERAL");
  // A page can open another page with a dialog on it (계정 삭제 -> 데이터 백업, #92).
  const [panel, setPanel] = useState(null);
  const openPage = (menuKey, nextPanel = null) => { setPanel(nextPanel); setActiveMenu(menuKey); };
  const modalRef = useRef(null);
  // A link elsewhere opens the settings on a page ("설정 > 사진", photoStore.openSettingsPage).
  useEffect(() => {
    const onPage = (event) => {
      const page = event?.detail?.page;
      if (SETTING_MENU[page]) openPage(page);
    };
    window.addEventListener(SETTINGS_PAGE_EVENT, onPage);
    return () => window.removeEventListener(SETTINGS_PAGE_EVENT, onPage);
  }, []);

  const onClose = () => {
    return 1234;
  };
  // Backdrop click and Escape close the settings, unless a step dialog is open on top.
  const onCancel = () => {
    if (document.getElementById(`modal-${props.id}`)?.querySelector(".step-dialog__scrim")) return false;
    return onClose();
  };

  return (
    <Modal {...props} active={preview || props.active} onClose={onClose} onCancel={preview ? undefined : onCancel} className={"settings"} ref={modalRef}>
      <div className={"content"}>
        <aside className="settings-sidebar">
          <div className="settings-sidebar__title">설정</div>
          <nav className={"menu"} aria-label="설정 메뉴">
            {Object.keys(SETTING_MENU).map((menuKey) => {
              const menu = SETTING_MENU[menuKey];
              return (
                <button
                  type="button"
                  key={menuKey}
                  className={"menu-item" + (activeMenu === menuKey ? " selected" : "")}
                  aria-current={activeMenu === menuKey ? "page" : undefined}
                  title={menu.label}
                  onClick={() => openPage(menuKey)}
                >
                  <span className={"icon"} aria-hidden="true">{menu.icon}</span>
                  <span className={"label"}>{menu.label}</span>
                </button>
              );
            })}
          </nav>
        </aside>
        <main className={"menu-content"}>
          {SETTING_MENU[activeMenu]?.page?.({ modalRef, preview, previewPanel, panel, openPage })}
        </main>
      </div>
    </Modal>
  );
};

export default SettingsModal;

import "./Photo.settings.scss";
import { useEffect, useRef, useState } from "react";
import PhotoGallery from "../../components/photo/PhotoGallery";
import { photoCall, photoSize, requestOpenTask, usePhotoChangeVersion } from "../../components/photo/photoStore";
import { AlertIcon, FolderIcon, PhotoIcon, ShieldIcon } from "../../molecules/pickers/icons";
import Toast from "../../molecules/Toast";
import { SettingsButton, SettingsCard, SettingsPage, SettingsRow, SettingsSection, Skeleton, Toggle } from "./SettingsUI";

const GB = 1024 * 1024 * 1024;

// The usage card's numbers (#114 mock .usage): "16.1MB" of "1GB", "1.6%", or full ("1GB" / "다 썼어요",
// the bar red). used is null when the server could not be asked (offline).
export function usageView(usage) {
  const limit = Number.isSafeInteger(usage?.limit) && usage.limit > 0 ? usage.limit : GB;
  const used = Number.isSafeInteger(usage?.used) ? usage.used : null;
  const full = used !== null && used >= limit;
  const pct = used === null ? 0 : Math.min(100, (used / limit) * 100);
  return {
    full,
    used: full ? photoSize(limit) : used === null ? "—" : photoSize(used),
    limit: photoSize(limit),
    right: full ? "다 썼어요" : used === null ? "연결되면 보여요" : `${pct.toFixed(1)}%`,
    bar: full ? 100 : used === null ? 0 : Math.max(0.6, pct),
    pct,
  };
}

export function usageLine(usage) {
  const count = Number(usage?.count) || 0, expired = Number(usage?.expiredCount) || 0;
  return `사진 ${count}장${expired ? ` · 원본을 지우고 미리보기만 남은 사진 ${expired}장` : ""}`;
}

// Whether the settings window holding `ref` is open (it stays mounted while closed): the gallery
// closes with it, and the numbers load again when it opens (설정 > AI: its view loads again).
export function useModalOpen(ref) {
  const [open, setOpen] = useState(true);
  useEffect(() => {
    const modal = ref.current?.closest(".modal");
    if (!modal || typeof MutationObserver === "undefined") return undefined;
    const check = () => setOpen(modal.classList.contains("active") && !modal.classList.contains("closing"));
    check();
    const observer = new MutationObserver(check);
    observer.observe(modal, { attributes: true, attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, [ref]);
  return open;
}

// 설정 > 사진 (#114 mock photoPage): the space used on the server with 모든 사진 보기, this PC's copies
// of the photos (folder, open, change; never for a secret category's tasks), "AI가 읽은 사진도
// 붙이기" (kept for the AI mode, #114.5) and how photos are cleaned up.
const SettingPhoto = ({ modalRef }) => {
  const pageRef = useRef(null);
  const open = useModalOpen(pageRef);
  const [usage, setUsage] = useState(null); // null while loading, or { error }
  const [settings, setSettings] = useState(null);
  const [gallery, setGallery] = useState(false);
  const changed = usePhotoChangeVersion();

  useEffect(() => {
    if (!open) {
      setGallery(false);
      return undefined;
    }
    let live = true;
    photoCall("usage").then((data) => live && setUsage(data ?? {}), (error) => live && setUsage({ error: error?.message }));
    photoCall("settings").then((data) => live && setSettings(data ?? {}), () => live && setSettings((old) => old ?? { error: true }));
    return () => { live = false; };
  }, [open]);
  // Photos deleted (모든 사진) or put back: the numbers again.
  useEffect(() => {
    if (!changed) return undefined;
    let live = true;
    photoCall("usage").then((data) => live && setUsage(data ?? {}), () => {});
    return () => { live = false; };
  }, [changed]);

  const reload = () => photoCall("settings").then(setSettings).catch(() => {});
  const save = (patch) => {
    setSettings((old) => ({ ...old, ...patch }));
    photoCall("setSettings", patch).then((data) => data && setSettings(data), () => {
      Toast.error("설정을 저장하지 못했어요.");
      reload();
    });
  };
  const folder = (action) => photoCall("folder", action).then(
    (data) => { if (data && typeof data === "object" && "folder" in data) setSettings(data); },
    (error) => Toast.error(error?.message === "COPY_FOLDER_UNAVAILABLE"
      ? "이 폴더에는 사본을 둘 수 없어요. 이 PC의 다른 폴더를 골라 주세요."
      : action === "open" ? "폴더를 열지 못했어요." : "폴더를 바꾸지 못했어요."),
  );

  const view = usage && !usage.error ? usageView(usage) : null;
  const ready = settings && !settings.error;
  const copy = ready && settings.copy === true;

  return (
    <SettingsPage title="사진" description="할 일에 붙인 사진은 이 기기에서 암호화해서 올려요.">
      <div className="photo-settings" ref={pageRef}>
        <SettingsCard className={"photo-usage" + (view?.full ? " full" : "")}>
          <div className="usage-h">
            {view ? <b>{view.used}</b> : usage?.error ? <b>—</b> : <Skeleton width={64} height={18} />}
            <span>/ {view?.limit ?? "1GB"}</span>
            {view && <span className="r">{view.right}</span>}
          </div>
          <div className="usage-bar" role="progressbar" aria-label="사진 공간" aria-valuenow={Math.round(view?.pct ?? 0)} aria-valuemin={0} aria-valuemax={100}>
            {view && view.bar > 0 && <i style={{ width: `${view.bar}%` }} />}
          </div>
          <div className="usage-sub">
            <span>{usage?.error ? "사용량을 불러오지 못했어요." : usage ? usageLine(usage) : ""}</span>
            <SettingsButton onClick={() => setGallery(true)}>
              <PhotoIcon size={14} />모든 사진 보기
            </SettingsButton>
          </div>
        </SettingsCard>

        <SettingsSection>
          <SettingsCard>
            <div className={"settings-row row-top" + (ready && !copy ? " off" : "")}>
              <div className="settings-row__text">
                <div className="settings-row__label">이 PC에 사본 저장</div>
                <div className="settings-row__desc">사진을 이 PC에 보통 이미지 파일로도 둬요. 백업에는 이 PC에 있는 사진이 들어가요.</div>
                <div className="set-path">
                  <FolderIcon />
                  <span title={settings?.folder ?? ""}>{ready ? settings.folder : ""}</span>
                  <SettingsButton disabled={!ready} onClick={() => folder("open")}>폴더 열기</SettingsButton>
                  <SettingsButton disabled={!ready} onClick={() => folder("choose")}>바꾸기</SettingsButton>
                </div>
                {ready && settings.copyError && (
                  <div className="set-warn" role="alert">
                    <AlertIcon size={13} /><span>이 폴더에 사본을 쓰지 못했어요. 다른 폴더로 바꿔 주세요.</span>
                  </div>
                )}
                <div className="set-secret">
                  <ShieldIcon size={13} /><span>비밀 카테고리 할 일의 사진은 파일로 두지 않고 앱 안에 암호화해서만 둬요.</span>
                </div>
              </div>
              <div className="settings-row__control">
                {ready ? <Toggle label="이 PC에 사본 저장" checked={copy} onChange={(value) => save({ copy: value })} /> : <Skeleton width={38} height={22} />}
              </div>
            </div>
            <SettingsRow label="AI가 읽은 사진도 붙이기" description="할 일 추가 칸의 AI 모드에서 할 일을 찾는 데 쓴 사진을 그 할 일에 붙여요. 메모에 붙여 넣은 사진은 늘 붙어요.">
              {ready ? <Toggle label="AI가 읽은 사진도 붙이기" checked={settings.attachAi === true} onChange={(value) => save({ attachAi: value })} />
                : <Skeleton width={38} height={22} />}
            </SettingsRow>
          </SettingsCard>
        </SettingsSection>
        <p className="settings-note">삭제한 사진은 바로 지우고, 어떤 할 일에도 쓰이지 않게 된 사진은 이 앱이 확인한 날부터 30일 뒤 지워요. 완료한 지 1년이 지난 할 일의 사진은 서버에서 원본을 지우고 저화질 미리보기만 남겨요.</p>
      </div>
      {gallery && (
        <PhotoGallery
          onClose={() => setGallery(false)}
          onGoTask={(taskId) => {
            setGallery(false);
            modalRef?.current?.close();
            requestOpenTask(taskId);
          }}
        />
      )}
    </SettingsPage>
  );
};

export default SettingPhoto;

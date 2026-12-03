import "./Ai.settings.scss";
import { useEffect, useRef, useState } from "react";
import { Popover } from "../../molecules/pickers";
import { AlertIcon, ChevIcon, LockIcon, QrIcon, TickIcon } from "../../molecules/pickers/icons";
import Toast from "../../molecules/Toast";
import {
  aiCall, aiSettingsError, loadAiSettings, PROVIDER_NAMES, PROVIDERS, providerOf, saveAiSettings, setAiView, useAiSettings,
} from "../../components/ai/aiStore";
import AiQrDialog from "./AiQrDialog";
import { useModalOpen } from "./Photo.settings";
import { Badge, Segmented, SettingsButton, SettingsCard, SettingsPage, SettingsRow, SettingsSection, Skeleton, Toggle } from "./SettingsUI";

const KEY_PLACEHOLDER = { openai: "sk-…", anthropic: "sk-ant-…", google: "AIza…" };
const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,99}$/;

// The model of a company: a dropdown of the usual ones (the first is the fast, cheap one) with
// 직접 입력… at the end (#114.5 mock modelMenu).
function ModelMenu({ list, value, onPick, onCustom }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  return (
    <div className="set-dd">
      <button type="button" ref={ref} className={"set-select" + (open ? " open" : "")} aria-haspopup="menu" aria-expanded={open} aria-label={`모델 ${value}`}
        onClick={() => setOpen((v) => !v)}>
        <span>{value}</span><ChevIcon />
      </button>
      {open && (
        <Popover anchor={ref} placement="bottom-end" gap={4} role="menu" label="모델" className="tp-menu ai-model-menu" onClose={() => setOpen(false)}>
          {list.map((model, i) => (
            <button key={model} type="button" role="menuitemradio" aria-checked={model === value} className={"tp-mi" + (model === value ? " on" : "")}
              onClick={() => { setOpen(false); onPick(model); }}>
              <span className={"tp-ok" + (model === value ? "" : " ph")}>{model === value && <TickIcon size={14} />}</span>
              <span className="tp-lb">{model}</span>
              {i === 0 && <small>빠르고 싸요</small>}
            </button>
          ))}
          <div className="tp-sp" />
          <button type="button" role="menuitem" className="tp-mi txt" onClick={() => { setOpen(false); onCustom(); }}>
            <span className="tp-ok ph" /><span className="tp-lb">직접 입력…</span>
          </button>
        </Popover>
      )}
    </div>
  );
}

// 설정 > AI (#114.5 mock aiPage): the company, its model, its API key (kept encrypted for this PC
// and this account; the page never sees it, only a masked hint and the check), moving them to
// another device by QR, and 추가 전에 확인. The view loads again each time the page or the settings
// window opens (another account, a change made on the quick add).
const SettingAi = () => {
  const view = useAiSettings();
  const pageRef = useRef(null);
  const open = useModalOpen(pageRef);
  useEffect(() => {
    if (open) void loadAiSettings();
  }, [open]);
  const provider = providerOf(view);
  const names = PROVIDER_NAMES[provider];
  const list = view.catalog?.[provider] ?? [];
  const model = view.models?.[provider] ?? "";
  const key = view.keys?.[provider] ?? { hasKey: false, hint: "", check: null };
  const [custom, setCustom] = useState({}); // company → typing a model name by hand
  const [typed, setTyped] = useState(null); // the model name being typed
  const [draftKey, setDraftKey] = useState(null); // a new key being typed (null: show the hint)
  const [dialog, setDialog] = useState(null); // "show" | "load"
  const modelRef = useRef(null);
  const isCustom = custom[provider] ?? (!!model && list.length > 0 && !list.includes(model));

  useEffect(() => { setDraftKey(null); setTyped(null); }, [provider]);
  useEffect(() => {
    if (custom[provider]) modelRef.current?.focus();
  }, [custom, provider]);

  const save = (patch) => saveAiSettings(patch).catch(() => Toast.error("설정을 저장하지 못했어요."));
  const saveModel = () => {
    const name = (typed ?? model).trim();
    setTyped(null);
    if (!name || name === model) return;
    if (!MODEL_NAME.test(name)) { Toast.error("모델 이름에는 영문, 숫자와 . _ - : / @만 쓸 수 있어요."); return; }
    save({ models: { [provider]: name } });
  };
  // One check at a time (Enter while 확인하는 중 does nothing).
  const checking = useRef(false);
  const check = async () => {
    const value = (draftKey ?? "").trim();
    if (checking.current || key.check === "checking" || view.locked || (!value && !key.hasKey)) return;
    checking.current = true;
    try {
      let next = view;
      if (value) {
        next = await aiCall("setKey", provider, value);
        setDraftKey(null);
      }
      // 확인하는 중 while the company answers.
      setAiView({ ...next, keys: { ...next.keys, [provider]: { ...next.keys?.[provider], check: "checking" } } });
      setAiView(await aiCall("checkKey", provider));
    } catch (error) {
      Toast.error(aiSettingsError(error?.message, "키를 확인하지 못했어요. 다시 해 주세요."));
      aiCall("settings").then(setAiView, () => {});
    } finally {
      checking.current = false;
    }
  };

  const badge = key.check === "ok" ? <Badge tone="success"><TickIcon size={12} />확인됨</Badge>
    : key.check === "bad" ? <Badge tone="warning"><AlertIcon size={12} />올바르지 않아요</Badge>
    : key.check === "checking" ? <Badge tone="neutral"><i className="ai-spin" aria-hidden="true" />확인하는 중</Badge> : null;
  const showingHint = draftKey === null && key.hasKey;

  return (
    <SettingsPage title="AI" description="할 일 추가 칸의 AI 모드가 쓸 회사와 키를 정해요.">
      <div className="ai-settings" ref={pageRef}>
        <SettingsCard>
          <SettingsRow label="회사">
            {view.loaded
              ? <Segmented label="회사" value={provider} onChange={(value) => save({ provider: value })} options={PROVIDERS.map((p) => ({ value: p, label: PROVIDER_NAMES[p].name }))} />
              : <Skeleton width={180} height={28} />}
          </SettingsRow>
          <SettingsRow
            label="모델"
            description={isCustom ? (
              <>{names.corp}의 모델 이름을 그대로 적어요 · <button type="button" className="settings-button settings-button--link" onClick={() => { setCustom((c) => ({ ...c, [provider]: false })); setTyped(null); }}>목록에서 고르기</button></>
            ) : "자주 쓰는 모델에서 고르거나 이름을 직접 적어요"}
          >
            {!view.loaded ? <Skeleton width={240} height={32} /> : isCustom ? (
              <input
                ref={modelRef}
                className="set-in"
                value={typed ?? model}
                placeholder="모델 이름"
                aria-label="모델 이름"
                spellCheck={false}
                autoComplete="off"
                maxLength={100}
                onChange={(e) => setTyped(e.target.value)}
                onBlur={saveModel}
                onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); saveModel(); } }}
              />
            ) : (
              <ModelMenu list={list} value={model} onPick={(name) => save({ models: { [provider]: name } })} onCustom={() => setCustom((c) => ({ ...c, [provider]: true }))} />
            )}
          </SettingsRow>
          <SettingsRow label="API 키" description={`${names.corp}에서 받은 키 · 이 PC의 이 계정에만 암호화해서 둬요`}>
            {badge}
            <input
              className="set-in key"
              type={draftKey ? "password" : "text"}
              value={showingHint ? key.hint : draftKey ?? ""}
              placeholder={KEY_PLACEHOLDER[provider]}
              aria-label={`${names.corp} API 키`}
              spellCheck={false}
              autoComplete="off"
              maxLength={512}
              disabled={view.locked}
              onFocus={() => { if (draftKey === null) setDraftKey(""); }}
              onBlur={() => { if (draftKey === "") setDraftKey(null); }}
              onChange={(e) => setDraftKey(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void check(); } }}
            />
            <SettingsButton disabled={view.locked || key.check === "checking" || (!draftKey?.trim() && !key.hasKey)} onClick={() => void check()}>확인</SettingsButton>
          </SettingsRow>
        </SettingsCard>

        <SettingsSection title="다른 기기로 옮기기">
          <SettingsCard>
            <SettingsRow icon={<QrIcon size={16} />} label="QR로 다른 기기에 옮기기" description="회사 · 모델 · 키를 옮겨요. 같은 계정으로 로그인한 기기만 풀 수 있어요.">
              <SettingsButton disabled={!key.hasKey || view.locked} onClick={() => setDialog("show")}>QR 보여 주기</SettingsButton>
              <SettingsButton disabled={view.locked} onClick={() => setDialog("load")}>QR 불러오기</SettingsButton>
            </SettingsRow>
          </SettingsCard>
        </SettingsSection>

        <SettingsSection title="추가하기 전">
          <SettingsCard>
            <SettingsRow label="추가 전에 확인" description={view.confirm ? "AI가 정리한 할 일을 추가하기 전에 한 번 보여 줘요" : "꺼져 있어요 · 바로 추가하고 되돌리기 알림을 띄워요"}>
              {view.loaded ? <Toggle label="추가 전에 확인" checked={view.confirm} onChange={(value) => save({ confirm: value })} /> : <Skeleton width={38} height={22} />}
            </SettingsRow>
          </SettingsCard>
        </SettingsSection>

        <div className="ai-privacy">
          <LockIcon size={14} />
          <span>적은 글과 붙인 사진은 이 PC에서 바로 <b>{names.corp}</b>로 보내요. Thread 서버를 거치지 않고, 보낸 내용은 기록에 남기지 않아요. 비밀 카테고리의 이름은 보내지 않아요.</span>
        </div>
      </div>
      {dialog && <AiQrDialog mode={dialog} onClose={() => setDialog(null)} />}
    </SettingsPage>
  );
};

export default SettingAi;

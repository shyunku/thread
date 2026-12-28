import { createElement, useCallback, useEffect, useRef, useState } from "react";
import ConfirmDialog from "molecules/pickers/ConfirmDialog";
import Toast from "molecules/Toast";
import { agentError, undoChanges, useAgentView } from "./agentStore";

// 되돌리기 for the changes of AI apps (#117.3). Returns [undo, element, busy]: undo(ids) resolves to
// { changes, skipped }, or null when nothing was done (said in a toast). An undo that would show a
// secret task as a normal one asks first.
export default function useAgentUndo() {
  const [question, setQuestion] = useState(null); // { count, answer }
  const [busy, setBusy] = useState(null); // the ids being undone
  const running = useRef(false);
  const asking = useRef(null);
  const { locked } = useAgentView();

  const undo = useCallback(async (ids) => {
    if (running.current || !ids.length) return null;
    running.current = true;
    setBusy(ids);
    try {
      let result;
      try {
        result = await undoChanges(ids);
      } catch (error) {
        if (error?.message !== "CHANGE_REVEALS") throw error;
        const yes = await new Promise((resolve) => {
          asking.current = resolve;
          setQuestion({ count: error.count ?? 1 });
        });
        asking.current = null;
        setQuestion(null);
        if (!yes) return null;
        result = await undoChanges(ids, true);
      }
      if (!result?.changes?.length) {
        const codes = (result?.skipped ?? []).map((item) => item.code);
        // Taken back a moment before, here or by the AI app: the list on its way says so.
        if (codes.length && codes.every((code) => code === "CHANGE_UNDONE")) return null;
        Toast.warn(codes.includes("CHANGE_LOCKED")
          ? "이 뒤에 같은 할 일을 또 바꿨어요. 그것부터 되돌려 주세요."
          : "그 뒤에 내용이 바뀌어서 되돌리지 못했어요.");
        return null;
      }
      return result;
    } catch (error) {
      if (error?.message !== "VAULT_LOCKED") Toast.error(agentError(error?.message, "되돌리지 못했어요. 다시 해 주세요."));
      return null;
    } finally {
      running.current = false;
      setBusy(null);
    }
  }, []);

  useEffect(() => { if (locked) asking.current?.(false); }, [locked]);
  useEffect(() => () => asking.current?.(false), []);

  const element = question && createElement(ConfirmDialog, {
    icon: "shield",
    iconColor: "#c9b0f7",
    title: "비밀 할 일이 보통 할 일이 돼요",
    body: `되돌리면 비밀 할 일 ${question.count}개가 비밀 카테고리에서 빠져서 비밀 잠금 없이도 보이는 목록에 나와요.`,
    choices: [{ id: "undo", label: "되돌리기" }],
    onChoose: () => asking.current?.(true),
    onCancel: () => asking.current?.(false),
  });
  return [undo, element, busy];
}

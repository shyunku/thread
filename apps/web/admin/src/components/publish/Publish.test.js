import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import PublishFlow from "static/js/tuf/flow";
import { ApiError } from "static/js/tuf/api";
import { NOW, entry, fakeClient, installerPath, lost, published, release, repository, verified } from "static/js/tuf/testFixtures";
import Publish from "./Publish";
import { ConfirmDialog } from "./Result";

const button = (name) => screen.getByRole("button", { name });

async function open(answers) {
  const client = fakeClient(answers);
  const flow = new PublishFlow({ client, now: () => NOW, wait: async () => {} });
  const onSignIn = jest.fn();
  render(<div className="content"><Publish flow={flow} onSignIn={onSignIn} /></div>);
  await screen.findByText("v31", { selector: ".version" });
  return { client, flow, onSignIn };
}
const choose = ({ files, name }) => {
  const list = files.map(({ path, file }) => Object.defineProperty(new File([file], file.name), "webkitRelativePath", { value: `${name}/${path}` }));
  fireEvent.change(screen.getByLabelText("repo-N 폴더"), { target: { files: list } });
};

describe("the confirm window", () => {
  const open = (result) => {
    const onConfirm = jest.fn();
    const onClose = jest.fn();
    render(<ConfirmDialog result={result} onConfirm={onConfirm} onClose={onClose} />);
    return { onConfirm, onClose };
  };

  test("an ordinary release needs one click", () => {
    const { onConfirm } = open(verified());
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(button("v32 게시")).toHaveClass("primary");
    userEvent.click(button("v32 게시"));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  test.each([
    ["a new root", { rootRotation: { from: 1, to: 2, changedKeys: ["root"] }, next: { root: 2, targets: 32, snapshot: 32, timestamp: 32 } }],
    ["a mandatory release", { releases: [release("2.8.0", { status: "new", mandatory: true })] }],
  ])("%s needs the metadata version typed", (name, change) => {
    const { onConfirm } = open(verified(change));
    const input = screen.getByRole("textbox");
    expect(input).toHaveFocus();
    expect(button("v32 게시")).toHaveClass("danger");
    for (const wrong of ["", "3", "31", "v32", "322"]) {
      fireEvent.change(input, { target: { value: wrong } });
      expect(button("v32 게시")).toBeDisabled();
      fireEvent.keyDown(input, { key: "Enter" });
    }
    expect(onConfirm).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: " 32 " } });
    userEvent.click(button("v32 게시"));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  test("Escape and 취소 close it without publishing", () => {
    const { onConfirm, onClose } = open(verified());
    fireEvent.keyDown(document, { key: "Escape" });
    userEvent.click(button("취소"));
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(onConfirm).not.toHaveBeenCalled();
  });
});

test("from the folder to a finished publish", async () => {
  const { client } = await open();
  choose(repository());
  expect(await screen.findByText("올리고 검증하기")).toBeInTheDocument();
  expect(screen.getByText(/2\.7\.1 ~ 2\.7\.2\/installer\.exe \(2개\)/)).toBeInTheDocument();
  expect(client.calls).not.toContain("createSession");
  userEvent.click(button("올리고 검증하기"));
  expect(await screen.findByText("검증 통과 · 게시할 수 있습니다")).toBeInTheDocument();
  expect(client.calls).not.toContain("publish");
  userEvent.click(button("v32 게시하기"));
  userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "v32 게시" }));
  expect(await screen.findByText("게시 완료 · 메타데이터 v32")).toBeInTheDocument();
  await waitFor(() => expect(client.sessions.size).toBe(0));
});

test("a key in the folder stops with its name and only offers another folder", async () => {
  const { client } = await open();
  choose(repository({ extra: [entry("metadata/root.pem", "synthetic")] }));
  expect(await screen.findByText("올리기 전에 멈췄습니다")).toBeInTheDocument();
  expect(screen.getByText("폴더 안에 개인키 파일이 있습니다")).toBeInTheDocument();
  expect(screen.queryByText("올리고 검증하기")).toBeNull();
  expect(client.calls).not.toContain("createSession");
});

test("a refusal shows the first failing check and the server's code", async () => {
  await open({ check: () => ({ ok: false, failure: { code: "VERSION_ROLLBACK", reason: "timestamp published 31, staged 30" } }) });
  choose(repository());
  userEvent.click(await screen.findByText("올리고 검증하기"));
  expect(await screen.findByText("메타데이터 버전이 게시본보다 크지 않습니다")).toBeInTheDocument();
  expect(screen.getByText("검증 실패 · 게시하지 않았습니다")).toBeInTheDocument();
  expect(screen.getByText("VERSION_ROLLBACK", { selector: ".code" })).toBeInTheDocument();
  expect(document.querySelectorAll(".check.bad")).toHaveLength(1);
  expect(await screen.findByText(/작은 파일 6개는 지웠고 설치 파일은 올리지 않았습니다/)).toBeInTheDocument();
});

test("an installer that was under way is not called \"not sent\"", async () => {
  const { flow } = await open();
  choose(repository());
  await screen.findByText("올리고 검증하기");
  const path = "targets/win/x64/2.8.0/installer.exe";
  const failure = { code: "NETWORK_ERROR", reason: "", path, stage: "upload", metadataChecked: true, uploaded: 6, partial: true, at: NOW };
  act(() => flow.set({ screen: "failed", failure: { ...failure, cleaned: null } }));
  expect(screen.getByText(/올린 파일을 지우고 있습니다/)).toBeInTheDocument();
  act(() => flow.set({ failure: { ...failure, cleaned: true } }));
  expect(screen.getByText(/올리던 파일은 모두 지웠습니다/)).toBeInTheDocument();
  act(() => flow.set({ failure: { ...failure, cleaned: false } }));
  expect(screen.getByText(/올린 파일은 24시간 뒤 서버가 지웁니다/)).toBeInTheDocument();
  expect(button("다시 올리기")).toBeInTheDocument();
});

test("a dropped file that is no folder is explained; nothing leaves the page", async () => {
  await open();
  const drop = new Event("drop", { bubbles: true, cancelable: true });
  drop.dataTransfer = { types: ["Files"], items: [{ kind: "file", webkitGetAsEntry: () => ({ isDirectory: false }) }] };
  act(() => { window.dispatchEvent(drop); });
  expect(drop.defaultPrevented).toBe(true);
  expect(await screen.findByRole("alert")).toHaveTextContent("폴더 하나를 끌어 놓으세요");
});

// The published state is loaded again after every failure and whenever the screen opens. The screens of a running
// upload name its version, so losing it must not take the page away.
describe("without an answer about the published state", () => {
  const never = () => new Promise(() => {});
  const offline = { published: lost, history: lost, publicTimestamp: lost };
  const picked = async (answers) => {
    const opened = await open(answers);
    choose(repository());
    await screen.findByText("올리고 검증하기");
    return opened;
  };

  test("다시 올리기 after a lost connection", async () => {
    const { client } = await picked({ putChunk: lost });
    Object.assign(client.answers, offline);
    userEvent.click(button("올리고 검증하기"));
    expect(await screen.findByText(/올리기를 멈췄습니다/)).toBeInTheDocument();
    client.answers.putChunk = never;
    userEvent.click(await screen.findByRole("button", { name: "다시 올리기" }));
    expect(await screen.findByRole("progressbar")).toBeInTheDocument();
    expect(screen.getByText(/게시본\(v31\)은 바뀌지 않습니다/)).toBeInTheDocument();
    expect(screen.getByText(/다시 불러오지 못함/)).toBeInTheDocument();
  });

  test("another menu and back during the upload and the verification", async () => {
    const { client, flow } = await picked({ putChunk: (id, { path }) => (path.includes("installer") ? never() : {}) });
    userEvent.click(button("올리고 검증하기"));
    await screen.findByText(/서명 · 버전 · 만료 · 목록 이상 없음/);
    cleanup();
    Object.assign(client.answers, offline);
    const again = () => render(<div className="content"><Publish flow={flow} onSignIn={() => {}} /></div>);
    again();
    expect(await screen.findByRole("progressbar")).toBeInTheDocument();
    act(() => flow.set({ screen: "verifying" }));
    expect(screen.getByText(/게시본\(v31\)은 그대로입니다/)).toBeInTheDocument();
  });

  test("다시 검증하기 after a publish that broke", async () => {
    const { client } = await picked({ publish: () => { throw new ApiError("PUBLISH_FAILED", "ENOSPC"); } });
    userEvent.click(button("올리고 검증하기"));
    userEvent.click(await screen.findByRole("button", { name: "v32 게시하기" }));
    Object.assign(client.answers, offline, { verify: never });
    userEvent.click(button("v32 게시"));
    userEvent.click(await screen.findByRole("button", { name: "다시 검증하기" }));
    expect(await screen.findByText("서버에서 검증하는 중")).toBeInTheDocument();
  });

  test("a published repository that went away leaves both screens without a version", async () => {
    const { client, flow } = await picked({ putChunk: never });
    client.answers.published = () => { throw new ApiError("PUBLISHED_REPOSITORY_MISSING"); };
    userEvent.click(button("올리고 검증하기"));
    await act(() => flow.load());
    expect(screen.getByText(/게시본은 바뀌지 않습니다/)).toBeInTheDocument();
    act(() => flow.set({ screen: "verifying" }));
    expect(screen.getByText(/게시본은 그대로입니다/)).toBeInTheDocument();
  });
});

test("files that cannot be published are marked before the upload", async () => {
  await open();
  choose(repository({ extra: [entry("metadata/targets.pem.bak"), entry(installerPath("9.9.9")), entry("metadata/2.root.json", "")] }));
  await screen.findByText("올리고 검증하기");
  const row = (name) => screen.getByText(name, { selector: "td" }).closest("tr");
  expect(row("metadata/targets.pem.bak")).toHaveTextContent("게시할 수 없는 파일: 보내지 않음");
  expect(row(installerPath("9.9.9"))).toHaveTextContent("서명 목록에 없음: 보내지 않음");
  expect(row("metadata/2.root.json")).toHaveTextContent("빈 파일: 보내지 않음");
  expect(screen.getByText(/올릴 파일/).closest(".count")).toHaveTextContent("7개");
});

test("several kinds of forbidden files share one label and the key is the reason", async () => {
  await open();
  choose(repository({ extra: [entry(".env"), entry("plan-32.json"), entry("a.pem")] }));
  expect(await screen.findByText(/보내면 안 되는 파일 · 아무것도 보내지 않음/)).toBeInTheDocument();
  expect(screen.getByText("폴더 안에 개인키 파일이 있습니다")).toBeInTheDocument();
});

describe("after the publish", () => {
  const publish = async (answers) => {
    const opened = await open(answers);
    choose(repository());
    userEvent.click(await screen.findByText("올리고 검증하기"));
    userEvent.click(await screen.findByRole("button", { name: "v32 게시하기" }));
    const typed = screen.queryByRole("textbox");
    if (typed) userEvent.type(typed, "32");
    userEvent.click(button("v32 게시"));
    return opened;
  };
  const row = (name) => screen.getByText(name, { selector: ".name" }).closest(".check");
  const card = (label) => screen.getByText(label, { selector: ".stat .label" }).closest(".stat");

  test("the sentence about the apps fits with and without a new release", async () => {
    await publish();
    await screen.findByText("게시 완료 · 메타데이터 v32");
    expect(row("앱에서")).toHaveTextContent("한 대에서 2.8.0 알림 · 다운로드 · 재시작을 확인하세요.");
    cleanup();
    await publish({ publish: () => ({ ...verified({ releases: [release("2.7.2")] }), servedMatches: true }) });
    await screen.findByText("게시 완료 · 메타데이터 v32");
    expect(row("앱에서")).toHaveTextContent("한 대에서 업데이트 확인 오류가 없는지 확인하세요.");
  });

  test("published first from another window: tells what the repository changed, not who published it", async () => {
    const rootRotation = { from: 1, to: 2, changedKeys: ["targets"] };
    const next = { root: 2, targets: 32, snapshot: 32, timestamp: 32 };
    await publish({
      verify: () => verified({ next, rootRotation }),
      publish: () => ({ ...verified({ next }), alreadyPublished: true, current: next, releases: published().releases, plan: [], servedMatches: true }),
    });
    expect(await screen.findByText("이미 게시되어 있습니다 · 메타데이터 v32")).toBeInTheDocument();
    expect(card("게시된 버전")).toHaveTextContent("이전 v31");
    expect(card("새 릴리스")).toHaveTextContent("2.8.0");
    expect(row("로컬")).toHaveTextContent("root.json을 v2로 바꿔 커밋하세요");
    expect(document.querySelector(".banner")).not.toHaveTextContent("관리자 웹");
    expect(document.querySelector(".banner")).toHaveTextContent("게시 기록에서 확인하세요");
    expect(document.querySelector(".publish")).not.toHaveTextContent("방금 게시");
  });

  test("a login that ended before the result was known can be renewed from there", async () => {
    const { onSignIn } = await publish({ publish: lost, getSession: () => { throw new ApiError("SIGNED_OUT"); } });
    userEvent.click(await screen.findByRole("button", { name: "다시 로그인" }));
    expect(onSignIn).toHaveBeenCalledTimes(1);
    expect(button("결과 다시 확인")).toBeInTheDocument();
  });

  test("the current version is not called just published when it could not be read", async () => {
    const { client } = await open();
    client.answers.publish = () => {
      client.answers.published = lost;
      return { ...verified(), servedMatches: true };
    };
    choose(repository());
    userEvent.click(await screen.findByText("올리고 검증하기"));
    userEvent.click(await screen.findByRole("button", { name: "v32 게시하기" }));
    userEvent.click(button("v32 게시"));
    await screen.findByText("게시 완료 · 메타데이터 v32");
    await waitFor(() => expect(document.querySelector(".current-box")).toHaveTextContent("다시 불러오지 못함"));
    expect(document.querySelector(".current-box")).not.toHaveTextContent("방금 게시");
  });
});

test("the root warning and the confirm window name the changed keys", async () => {
  const next = { root: 2, targets: 32, snapshot: 32, timestamp: 32 };
  await open({ verify: () => verified({ next, rootRotation: { from: 1, to: 2, changedKeys: [] } }) });
  choose(repository());
  userEvent.click(await screen.findByText("올리고 검증하기"));
  userEvent.click(await screen.findByRole("button", { name: "v32 게시하기" }));
  expect(document.querySelector(".warnbox")).toHaveTextContent("키는 그대로, 만료일만 바뀜");
  expect(screen.getByRole("dialog")).toHaveTextContent("v1 → v2 (키는 그대로, 만료일만 바뀜)");
});

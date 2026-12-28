import { formatDateTime } from "static/js/format";
import { historyRows } from "static/js/tuf/view";
import { Button } from "./parts";

const RESULTS = {
  published: <span className="tag ok">게시</span>,
  failed: <span className="tag bad">실패</span>,
  base: <span className="tag">기준</span>,
};

export default function History({ flow, state: { history, published } }) {
  const none = published.status === "none";
  const rows = none ? [] : historyRows(history.entries, published.data, published.at);
  return (
    <div className="card history">
      <div className="card-title">
        게시 기록 <span className="muted">최근 20건 · 실패한 시도 포함 · 관리자 웹과 SSH 모두</span>
      </div>
      <table className="tbl">
        <thead>
          <tr>
            <th style={{ width: 150 }}>시각</th>
            <th style={{ width: 230 }}>결과</th>
            <th>메타데이터</th>
            <th>새 릴리스</th>
            <th>root</th>
            <th>누가</th>
            <th>경로</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id} className={row.result === "failed" ? "dim" : undefined}>
              <td className="first">{formatDateTime(row.at)}</td>
              <td>
                {RESULTS[row.result]}
                {row.code && <> <span className="code bad">{row.code}</span></>}
              </td>
              <td className={row.result === "failed" ? undefined : "strong"}>
                {row.result === "failed" ? `(${row.version})` : row.version}
              </td>
              <td className="wrap">{row.release}</td>
              <td>{row.root}</td>
              <td>{row.who}</td>
              <td className="wrap">{row.via}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {none && <div className="empty">게시본이 없어 기록도 없습니다.</div>}
      {history.status === "error" && (
        <div className="empty">
          게시 기록을 불러오지 못했습니다. <Button kind="ghost" onClick={() => flow.loadHistory()}>다시 불러오기</Button>
        </div>
      )}
      {!none && history.status === "ready" && published.status === "ready" && !history.entries.length && (
        <div className="empty">
          이 화면이나 SSH 게시 도구로 게시한 기록은 아직 없습니다. 첫 줄은 지금 게시본을 파일 시각으로 보여 줍니다.
        </div>
      )}
    </div>
  );
}

// Small pieces shared by the Publish screens.
import { CheckIcon, CrossIcon, DashIcon, WarnIcon } from "components/fragments/Icons";

export const Spinner = ({ big }) => <span className={"spin" + (big ? " big" : "")} />;

const DOTS = { ok: <CheckIcon />, bad: <CrossIcon />, skip: <DashIcon />, wait: <DashIcon /> };

// state: ok, bad, skip (not checked), wait (left to a person), run (in work).
export const CheckRow = ({ state, name, children }) => (
  <div className={`check ${state}`}>
    {state === "run" ? <Spinner /> : <span className={`dot ${state}`}>{DOTS[state]}</span>}
    <span className="name">{name}</span>
    <span className="desc">{children}</span>
  </div>
);

export const Banner = ({ kind, title, sub, children }) => (
  <div className={`banner ${kind}`} role="status">
    <span className="icon">{kind === "ok" ? <CheckIcon size={16} /> : <CrossIcon size={16} />}</span>
    <span className="text">
      <b>{title}</b>
      <span>{sub}</span>
    </span>
    <span className="actions">{children}</span>
  </div>
);

export const WarnBox = ({ title, children, action }) => (
  <div className={`warnbox ${action ? "with-action" : ""}`}>
    <WarnIcon />
    <span>
      <b>{title}</b> {children}
    </span>
    {action}
  </div>
);

export const KeyValue = ({ name, children }) => (
  <div className="kv">
    <span className="key">{name}</span>
    <span className="value">{children}</span>
  </div>
);

export const Stat = ({ label, value, meta }) => (
  <div className="stat">
    <span className="label">{label}</span>
    {value}
    <span className="meta">{meta}</span>
  </div>
);

export const Button = ({ kind = "", ...props }) => <button type="button" className={`sbtn ${kind}`.trim()} {...props} />;

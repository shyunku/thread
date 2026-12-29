import { headline } from "./activityText";

// The words of a change, a read or an allowed category (activityText.headline). A name is cut with …
// where there is no room; the tooltip has all of it, or `tip`.
export default function Headline({ entry, line = headline(entry), tip }) {
  if (!line.name) return <>{line.text}</>;
  return <span className="ag-one">{line.lead}“<span className="ag-nm" data-tip={tip ?? line.name}>{line.name}</span>”{line.text}</span>;
}

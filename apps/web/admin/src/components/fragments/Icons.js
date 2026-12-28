// Inline icons of the admin web, drawn like the desktop app's line icons.
const line = (size, width, children) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={width}
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {children}
  </svg>
);

export const CheckIcon = ({ size = 11 }) => line(size, 3.4, <path d="M5 12.5l4.5 4.5L19 7.5" />);
export const CrossIcon = ({ size = 11 }) => line(size, 3.4, <path d="M6 6l12 12M18 6L6 18" />);
export const DashIcon = ({ size = 11 }) => line(size, 3, <path d="M7 12h10" />);
export const WarnIcon = ({ size = 16 }) =>
  line(size, 2, <><path d="M12 3.5l9.5 16.5h-19z" /><path d="M12 10v4.5M12 17.3v.2" /></>);
export const UploadIcon = ({ size = 44 }) =>
  line(size, 1.6, <><path d="M12 15V4M7.5 8.5L12 4l4.5 4.5" /><path d="M4 14v4.5A1.5 1.5 0 0 0 5.5 20h13a1.5 1.5 0 0 0 1.5-1.5V14" /></>);
export const ExternalIcon = ({ size = 12 }) =>
  line(size, 2, <path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />);
export const DashboardIcon = ({ size = 16 }) =>
  line(size, 1.8, <>
    <rect x="3.5" y="3.5" width="7" height="7" rx="1.5" />
    <rect x="13.5" y="3.5" width="7" height="7" rx="1.5" />
    <rect x="3.5" y="13.5" width="7" height="7" rx="1.5" />
    <rect x="13.5" y="13.5" width="7" height="7" rx="1.5" />
  </>);
export const PublishIcon = ({ size = 16 }) =>
  line(size, 1.8, <><path d="M12 3l7 3v5.5c0 4.3-3 8-7 9.5-4-1.5-7-5.2-7-9.5V6z" /><path d="M12 15.5V9M9.3 11.5L12 8.8l2.7 2.7" /></>);
export const LogoutIcon = ({ size = 14 }) =>
  line(size, 1.8, <><path d="M9 4H5.5A1.5 1.5 0 0 0 4 5.5v13A1.5 1.5 0 0 0 5.5 20H9" /><path d="M15 16l4-4-4-4M19 12H9" /></>);
export const FolderIcon = ({ size = 24 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4.6l2 2.2h8.4A1.5 1.5 0 0 1 21 8.7v9.8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5z" />
  </svg>
);
// The bundled fonts have no small triangles, so the fold arrow is drawn.
export const FoldIcon = ({ open }) => (
  <svg viewBox="0 0 8 8" fill="currentColor" aria-hidden="true">
    <path d={open ? "M4 2l3 4.5H1z" : "M4 6L1 1.5h6z"} />
  </svg>
);

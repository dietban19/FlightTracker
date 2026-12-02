// Inline SVG icons. Stroke icons take their colour from the .icon class.

export const PLANE_PATH =
    "M32 3c-1.8 0-2.8 2-2.8 5v15L4 37v4.5l25.2-7 .4 14.5-7.6 5.5V58l10-2.5L42 58v-3.5L34.4 49l.4-14.5 25.2 7V37L34.8 23V8c0-3-1-5-2.8-5z";

const Icon = ({ small, className = "", children }) => (
    <svg className={`icon${small ? " icon--sm" : ""} ${className}`.trim()} viewBox="0 0 24 24" aria-hidden="true">
        {children}
    </svg>
);

export const PlaneMark = () => (
    <svg viewBox="0 0 64 64" aria-hidden="true"><path d={PLANE_PATH} /></svg>
);
export const ChevronLeft = () => <Icon><path d="M15 6l-6 6 6 6" /></Icon>;
export const ChevronDown = () => <Icon small className="chevron"><path d="m6 9 6 6 6-6" /></Icon>;
export const Crosshair = () => <Icon small><circle cx="12" cy="12" r="3" /><path d="M12 2v3M12 19v3M2 12h3M19 12h3" /></Icon>;
export const Search = () => <Icon small><circle cx="11" cy="11" r="6.5" /><path d="m20 20-4-4" /></Icon>;
export const Menu = () => <Icon><path d="M4 6h16M4 12h16M4 18h16" /></Icon>;
export const Fit = () => <Icon><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" /></Icon>;
export const Close = () => <Icon><path d="M6 6l12 12M18 6 6 18" /></Icon>;
export const External = () => <Icon small><path d="M7 17 17 7M9 7h8v8" /></Icon>;

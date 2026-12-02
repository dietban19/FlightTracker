import "./globals.css";

const ICON =
    "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Cpath fill='%23e2b34a' d='M32 3c-1.8 0-2.8 2-2.8 5v15L4 37v4.5l25.2-7 .4 14.5-7.6 5.5V58l10-2.5L42 58v-3.5L34.4 49l.4-14.5 25.2 7V37L34.8 23V8c0-3-1-5-2.8-5z'/%3E%3C/svg%3E";

export const metadata = {
    title: "Flight Radar",
    description: "Live aircraft tracking in 2D and 3D.",
    icons: { icon: ICON }
};

export const viewport = {
    width: "device-width",
    initialScale: 1,
    viewportFit: "cover",
    colorScheme: "dark"
};

export default function RootLayout({ children }) {
    return (
        <html lang="en">
            <head>
                {/* Loaded by name (not next/font) because deck.gl's TextLayer draws labels with "IBM Plex Mono". */}
                <link rel="preconnect" href="https://fonts.googleapis.com" />
                <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="" />
                {/* eslint-disable-next-line @next/next/no-page-custom-font */}
                <link
                    rel="stylesheet"
                    href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500&family=IBM+Plex+Sans:wght@400;500;600&display=swap"
                />
            </head>
            <body>{children}</body>
        </html>
    );
}

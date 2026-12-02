"use client";

import { fmt, nf } from "@/lib/radar/format";
import { useEngine, useRadar, useNow } from "./RadarContext";

export default function StatusBar() {
    const engine = useEngine();
    const status = useRadar((s) => s.status);
    const now = useNow(1000); // keeps "updated Xs ago" fresh

    let text = status.message;
    if (status.state === "live") {
        const age = Math.max(0, (now - status.lastSuccess) / 1000);
        text = `${nf.format(status.count)} aircraft · updated ${fmt.ago(age)}`;
    }

    return (
        <div className={`status is-${status.state}`} role="status" aria-live="polite">
            <span className="status__dot" aria-hidden="true" />
            <span>{text}</span>
            <button className="link-btn" type="button" hidden={status.state !== "error"} onClick={engine.retry}>
                Retry
            </button>
        </div>
    );
}

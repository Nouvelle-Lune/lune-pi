import type { LuneActivityStatus } from "@lune_99/pi-lune-extensions-core/theme";

import type { ReportStatus, SettledState } from "../run/types.ts";

/**
 * The run state in the theme's vocabulary. A stopped turn was stopped on request, which the theme
 * calls cancelled rather than failed. A run that waits for the user is the theme's waiting state;
 * the report status otherwise stays separate, in the entry's detail.
 */
export function activityStatus(
    state: SettledState | "running",
    reportStatus?: ReportStatus,
): LuneActivityStatus {
    if (state === "idle" && reportStatus === "needs_input") {
        return "waiting";
    }

    switch (state) {
        case "running":
            return "running";
        case "idle":
            return "done";
        case "failed":
            return "failed";
        case "interrupted":
            return "cancelled";
    }
}

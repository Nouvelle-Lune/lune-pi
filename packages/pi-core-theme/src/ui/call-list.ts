import type { Theme } from "@earendil-works/pi-coding-agent";
import type { TuiMouseEvent } from "@earendil-works/pi-tui";
import { config } from "../config/config.ts";
import { callCounts } from "../renderer/tool/presentation.ts";
import { overallStatus, type CallStatus } from "../renderer/tool/activity.ts";
import { Disclosure, openHint, type DisclosureAlign } from "./disclosure.ts";
import { stageText, statusMark, toolStage, type Stage } from "./style.ts";

const PREVIEW_LIMIT = 5;

// Grouped tools and codemode share two opening targets; the expanded panel owns closing clicks.
export class CallList {
    private readonly header = new Disclosure();
    private readonly overflow = new Disclosure();

    reset() {
        this.header.reset();
        this.overflow.reset();
    }
    previewCount(total: number, expanded: boolean): number {
        return expanded ? total : Math.min(total, PREVIEW_LIMIT, config.previewLines);
    }
    /**
     * A running list follows its current call and a settled list keeps its newest calls, so the
     * last call settling does not swap every visible row back to the first calls.
     */
    previewStart(total: number, expanded: boolean, running: boolean, current = total - 1): number {
        if (expanded) return 0;
        const count = this.previewCount(total, expanded);
        const focus = running ? current : total - 1;
        return Math.max(0, Math.min(total - count, focus - count + 1));
    }
    /**
     * `indent` is part of the returned row so hint hit-testing matches what is painted.
     * A null stage suppresses the stage implied by the label.
     */
    renderHeader(
        theme: Theme,
        width: number,
        label: string,
        statuses: readonly CallStatus[],
        expanded: boolean,
        hovered: boolean,
        indent = "",
        parentStatus?: CallStatus,
        align: DisclosureAlign = "inline",
        stage?: Stage | null,
    ): string {
        const status = overallStatus(parentStatus ? [...statuses, parentStatus] : statuses);
        const resolved = stage === undefined ? toolStage(label) : (stage ?? undefined);
        const heading = resolved
            ? theme.bold(stageText(theme, resolved, label))
            : theme.bold(theme.fg("toolTitle", label));
        const title = `${indent}${statusMark(status, theme)} ${heading}  ${callCounts(theme, statuses)}`;
        if (expanded) return openHint(theme, width, title, undefined, align);
        return this.header.render(theme, width, 0, hovered, title, undefined, align);
    }
    renderOverflow(
        theme: Theme,
        width: number,
        row: number,
        total: number,
        expanded: boolean,
        hovered: boolean,
        indent = "",
    ): string[] {
        const hidden = total - this.previewCount(total, expanded);
        if (expanded || hidden <= 0) return [];
        const text = `[+] ${hidden} more ${hidden === 1 ? "call" : "calls"}`;
        return [this.overflow.render(theme, width, row, hovered, indent, text)];
    }
    contains(event: TuiMouseEvent): boolean {
        return this.header.contains(event) || this.overflow.contains(event);
    }
}

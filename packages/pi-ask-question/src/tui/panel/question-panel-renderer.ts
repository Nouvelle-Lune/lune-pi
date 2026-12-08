/**
 * Terminal renderer of the question panel: frame, header/footer hints, the focused question,
 * its option rows, the submit summary and the option preview pane.
 *
 * It reads the questions and the draft through the controller's read-only view and never
 * changes them; the panel owns the interaction, the draft and the editor, and hands the renderer
 * the transient state it cannot read from the view (`inputMode`, the editor component and the
 * body budget).
 *
 * The renderer's own caches are render state, not session state: one `displayText` parser and
 * one preview renderer per question, both dropped by `invalidate()` when the theme changes.
 */
import { getMarkdownTheme, type Theme } from "@earendil-works/pi-coding-agent";
import {
    CURSOR_MARKER,
    Markdown,
    truncateToWidth,
    visibleWidth,
    wrapTextWithAnsi,
} from "@earendil-works/pi-tui";

import {
    formatAnswer,
    optionLabel,
    questionHeaderPrefix,
    questionTabLabel,
    summarizeText,
} from "../../core/question-format.ts";
import type { AskQuestion, AskQuestionAnswer } from "../../core/question-types.ts";
import { luneThemeTokens, type LuneThemeTokens } from "../lune-theme.ts";
import {
    MIN_BLOCK_ROWS,
    STACKED_GAP_ROWS,
    decidePreviewLayout,
    leftColumnWidth,
    previewBlockRowBudget,
    previewColumnWidths,
} from "../preview/preview-layout.ts";
import { QuestionPreviewRenderer } from "../preview/preview-renderer.ts";
import {
    focusedRowIndex,
    questionRows,
    type QuestionPanelView,
    type QuestionRow,
} from "./question-panel-controller.ts";

/** Minimum inner width so the frame math never produces negative repeat counts. */
const PANEL_MIN_INNER_WIDTH = 20;
/** Top border, header and the separator above the body. */
const BODY_TOP = 3;
/** Left border plus the cell's leading space. */
const CONTENT_LEFT = 2;
/** The editor is drawn one column in from the content edge. */
const EDITOR_INSET = 1;

/** The editor while it owns the keys: only its rendered lines are needed here. */
export interface QuestionPanelEditor {
    render(width: number): string[];
}

export interface QuestionPanelRenderState {
    /** True while the editor owns the keys; the footer and the preview column read it. */
    inputMode: boolean;
    /** Body row budget the overlay grants this render. */
    maxBodyHeight: number;
    /** Editor to draw below the options; absent unless `inputMode` is set. */
    editor?: QuestionPanelEditor;
    /** First body row to show; `undefined` keeps the focused row centered. */
    bodyScroll?: number;
    /** First preview content row to show. */
    previewScroll?: number;
}

/** Panel-local column span `[start, end)` on one row. */
export interface PanelSpan {
    y: number;
    start: number;
    end: number;
}

/** Panel-local rectangle; `x`/`y` is the top-left cell. */
export interface PanelRect {
    x: number;
    y: number;
    width: number;
    height: number;
}

export type TabTarget = { kind: "tab"; index: number } | { kind: "step"; step: number };

/**
 * Where the last frame put each interactive element. Mouse events arrive in overlay-local
 * cells, so hit-testing has to use the geometry the user actually sees.
 */
export interface QuestionPanelLayout {
    tabs: Array<PanelSpan & { target: TabTarget }>;
    body: PanelRect & { offset: number; maxOffset: number };
    preview?: PanelRect & { offset: number; maxOffset: number };
    /** The editor's full extent, `y` possibly outside the body window when it is scrolled. */
    editor?: PanelRect;
}

export interface QuestionPanelFrame {
    lines: string[];
    layout: QuestionPanelLayout;
}

/** Body-relative positions collected while the body is built. */
interface BodyMarks {
    preview?: {
        line: number;
        height: number;
        start: number;
        width: number;
        offset: number;
        maxOffset: number;
    };
    editor?: { line: number; height: number; width: number };
}

interface RenderedBody {
    lines: string[];
    focusLine: number;
    marks: BodyMarks;
    /**
     * Body rows the window has to hold while the editor owns the keys. Content above scrolls
     * away instead of the input box being clipped at the panel's bottom edge.
     */
    keep?: { top: number; bottom: number; cursor: number };
}

export interface QuestionPanelRendererOptions {
    view: QuestionPanelView;
    theme: Theme;
}

export class QuestionPanelRenderer {
    private readonly view: QuestionPanelView;
    private readonly theme: Theme;

    /** One `displayText` parser per question, so switching tabs does not parse it again. */
    private readonly displayMarkdown = new Map<number, Markdown>();
    /**
     * One preview renderer per question: an option index only identifies an option inside its
     * own question, so a renderer must not be shared across tabs.
     */
    private readonly previewRenderers = new Map<number, QuestionPreviewRenderer>();

    constructor(options: QuestionPanelRendererOptions) {
        this.view = options.view;
        this.theme = options.theme;
    }

    render(width: number, state: QuestionPanelRenderState): QuestionPanelFrame {
        const innerWidth = Math.max(PANEL_MIN_INNER_WIDTH, width - 2);
        const contentWidth = innerWidth - 2;
        // The tab strip stays put while the body scrolls. It is the only way to see which
        // questions exist and to reach the others, so it must not scroll out of view.
        const tabs = this.view.isMultiQuestion
            ? this.renderTabsBlock(contentWidth)
            : { lines: [], spans: [] };
        const bodyRoom = Math.max(1, state.maxBodyHeight - tabs.lines.length);
        const body = this.renderBody(contentWidth, bodyRoom, state);
        const bodyHeight = Math.min(body.lines.length, bodyRoom);
        const window = bodyWindow(
            body.lines.length,
            body.focusLine,
            bodyHeight,
            state.bodyScroll,
            body.keep,
        );
        const visible = [
            ...tabs.lines,
            ...body.lines.slice(window.offset, window.offset + bodyHeight),
        ];

        while (visible.length < tabs.lines.length + bodyHeight) {
            visible.push("");
        }

        const layout = this.layoutFor(tabs.spans, body.marks, {
            x: CONTENT_LEFT,
            y: BODY_TOP + tabs.lines.length,
            width: contentWidth,
            height: bodyHeight,
            ...window,
        });

        const lines = [
            this.frame(`╭${"─".repeat(innerWidth)}╮`),
            this.frame("│") + this.renderHeader(innerWidth) + this.frame("│"),
            this.separator(innerWidth),
            ...visible.map(
                (line) => this.frame("│") + this.cell(line, innerWidth) + this.frame("│"),
            ),
            this.separator(innerWidth),
            this.frame("│") + this.renderFooter(innerWidth, state.inputMode) + this.frame("│"),
            this.frame(`╰${"─".repeat(innerWidth)}╯`),
        ];

        return { lines, layout };
    }

    /** Moves the body-relative marks into panel coordinates, keeping only what is on screen. */
    private layoutFor(
        tabs: QuestionPanelLayout["tabs"],
        marks: BodyMarks,
        body: QuestionPanelLayout["body"],
    ): QuestionPanelLayout {
        const toPanel = (line: number) => body.y + line - body.offset;

        const layout: QuestionPanelLayout = { tabs, body };

        if (marks.preview) {
            const top = Math.max(marks.preview.line, body.offset);
            const bottom = Math.min(
                marks.preview.line + marks.preview.height,
                body.offset + body.height,
            );

            if (bottom > top) {
                layout.preview = {
                    x: body.x + marks.preview.start,
                    y: toPanel(top),
                    width: marks.preview.width,
                    height: bottom - top,
                    offset: marks.preview.offset,
                    maxOffset: marks.preview.maxOffset,
                };
            }
        }

        if (marks.editor) {
            layout.editor = {
                x: body.x + EDITOR_INSET,
                y: toPanel(marks.editor.line),
                width: marks.editor.width,
                height: marks.editor.height,
            };
        }

        return layout;
    }

    invalidate(): void {
        this.displayMarkdown.clear();
        // The renderers hold the markdown theme they were built with, so a theme change has
        // to rebuild them.
        this.previewRenderers.clear();
    }

    private renderHeader(width: number): string {
        const contentWidth = width - 2;
        const tokens = this.luneTokens();
        const title = this.theme.bold(
            tokens ? tokens.stageText("agent", "Questions") : this.theme.fg("text", "Questions"),
        );
        const answered = this.view.draft.answers.filter((answer) => answer !== undefined).length;
        const status = `${answered}/${this.view.questions.length} answered`;
        const gap = Math.max(1, contentWidth - visibleWidth(title) - visibleWidth(status));

        return this.cell(`${title}${" ".repeat(gap)}${this.theme.fg("muted", status)}`, width);
    }

    /** Core Theme's tokens while the theme draws the panel; absent keeps the standalone colours. */
    private luneTokens(): LuneThemeTokens | undefined {
        return luneThemeTokens(this.theme);
    }

    /** The hints of the current mode, in reading order; a narrow footer gives up the lowest rank. */
    private footerHints(inputMode: boolean): FooterHint[] {
        const question = this.view.currentQuestion();
        const multi = this.view.isMultiQuestion;

        if (inputMode) {
            // Shift+S belongs to the editor while it owns the keys, so the footer must not
            // advertise skip here; Esc leaves the editor and skips from the options.
            return [
                { key: "Enter", action: "submit", rank: 3 },
                ...(multi ? [{ key: "Tab", action: "switch", rank: 1 }] : []),
                { key: "Esc", action: "back to options", rank: 2 },
            ];
        }

        if (this.view.isSubmitTab) {
            return [
                ...(multi ? [{ key: "Tab/←→", action: "switch", rank: 1 }] : []),
                { key: "Enter", action: "submit", rank: 3 },
                { key: "⇧S", action: "skip", rank: 2 },
                { key: "Esc", action: "close", rank: 3 },
            ];
        }

        if (question?.multiSelect === true) {
            return [
                { key: "↑↓", action: "move", rank: 2 },
                { key: "Space/Enter", action: "toggle", rank: 4 },
                { key: "Tab", action: "next", rank: 1 },
                { key: "⇧S", action: "skip", rank: 1 },
                { key: "Esc", action: "close", rank: 3 },
            ];
        }

        return [
            { key: "↑↓", action: "select", rank: 2 },
            { key: "Enter", action: "confirm", rank: 3 },
            ...(multi ? [{ key: "Tab/←→", action: "switch", rank: 1 }] : []),
            { key: "⇧S", action: "skip", rank: 1 },
            { key: "Esc", action: "close", rank: 3 },
        ];
    }

    private renderFooter(width: number, inputMode: boolean): string {
        return this.cell(this.fitHints(this.footerHints(inputMode), Math.max(0, width - 2)), width);
    }

    /** The richest hints that fit: the lowest rank, the last among equals, goes first. */
    private fitHints(hints: readonly FooterHint[], budget: number): string {
        const kept = [...hints];

        for (;;) {
            const line = kept.map((hint) => this.hintText(hint)).join("  ");

            if (kept.length <= 1 || visibleWidth(line) <= budget) {
                return line;
            }

            let lowest = 0;

            for (let index = 1; index < kept.length; index++) {
                if (kept[index]!.rank <= kept[lowest]!.rank) {
                    lowest = index;
                }
            }

            kept.splice(lowest, 1);
        }
    }

    /** A key in body text with its muted action beside it, as in the Core Theme header. */
    private hintText(hint: FooterHint): string {
        return this.theme.fg("text", hint.key) + " " + this.theme.fg("muted", hint.action);
    }

    private renderBody(
        contentWidth: number,
        maxBodyHeight: number,
        state: QuestionPanelRenderState,
    ): RenderedBody {
        const lines: string[] = [];
        const marks: BodyMarks = {};
        let keep: RenderedBody["keep"];

        if (this.view.isSubmitTab) {
            lines.push(...this.renderSubmit(contentWidth));

            return { lines, focusLine: 0, marks };
        }

        const question = this.view.currentQuestion();

        if (!question) {
            return { lines, focusLine: 0, marks };
        }

        // One question needs no label at all: the tab strip is what names the questions, and
        // the question text already says what is being asked.
        const tokens = this.luneTokens();
        const prompt = tokens
            ? this.theme.bold(tokens.inkText(question.question))
            : this.theme.fg("text", this.theme.bold(question.question));

        pushWrapped(lines, contentWidth, "", prompt);

        if (question.displayText) {
            lines.push("");

            for (const line of this.displayMarkdownFor(
                this.view.draft.currentIndex,
                question.displayText,
            ).render(contentWidth)) {
                lines.push(line);
            }
        }

        lines.push("");

        const region = this.renderQuestionRegion(
            question,
            contentWidth,
            lines.length,
            maxBodyHeight,
            state.inputMode,
            state.previewScroll ?? 0,
        );
        const regionTop = lines.length;
        const focusLine = regionTop + region.focusLine;
        lines.push(...region.lines);

        if (region.preview) {
            marks.preview = { ...region.preview, line: regionTop + region.preview.line };
        }

        if (state.inputMode && state.editor) {
            lines.push("");
            pushWrapped(lines, contentWidth, " ", this.theme.fg("muted", "Your answer:"));

            // The editor draws its own frame; one column keeps it inside the panel border.
            const editorWidth = Math.max(1, contentWidth - 2);
            const editorLines = state.editor.render(editorWidth);
            const cursor = editorLines.findIndex((line) => line.includes(CURSOR_MARKER));

            marks.editor = { line: lines.length, height: editorLines.length, width: editorWidth };

            for (const line of editorLines) {
                lines.push(
                    truncateToWidth(`${" ".repeat(EDITOR_INSET)}${line}`, contentWidth, "…", true),
                );
            }

            lines.push("");
            pushWrapped(
                lines,
                contentWidth,
                " ",
                this.theme.fg("dim", "Enter to submit · Esc to go back"),
            );

            // The editor owns the keys, so the window follows it instead of the focused option
            // row: the frame and the submit hint stay whole, and only the rows above scroll.
            keep = {
                top: marks.editor.line,
                bottom: lines.length - 1,
                cursor: marks.editor.line + (cursor >= 0 ? cursor : editorLines.length - 1),
            };
        }

        return { lines, focusLine, marks, keep };
    }

    /**
     * The option rows, plus the preview pane when the question has one and the width allows it.
     *
     * `rowsAboveRegion` counts the full-width body rows already rendered above; the preview
     * block is capped to what the window has left, because a block that overflows it would be
     * clipped at the bottom and lose its border.
     *
     * The returned `focusLine` and marks are relative to the returned lines, so the caller can
     * offset them against the full-width body above.
     */
    private renderQuestionRegion(
        question: AskQuestion,
        contentWidth: number,
        rowsAboveRegion: number,
        maxBodyHeight: number,
        inputMode: boolean,
        previewScroll: number,
    ): OptionRegion {
        const renderer = this.previewRendererFor(this.view.draft.currentIndex, question);

        // While the editor is open the focused row is the custom row, which has no preview of
        // its own, and the editor below needs the full width more than a preview does.
        if (inputMode || !renderer.hasAnyPreview()) {
            return this.renderOptionRows(question, contentWidth);
        }

        const leftWidth = leftColumnWidth(this.view.questions, contentWidth);
        const mode = decidePreviewLayout(contentWidth, leftWidth);
        const columns = previewColumnWidths(contentWidth, leftWidth, mode);
        const rows = this.renderOptionRows(question, columns.leftWidth);
        const stackedGap = mode === "stacked" ? STACKED_GAP_ROWS : 0;
        const rowsAboveBlock =
            rowsAboveRegion + (mode === "stacked" ? rows.lines.length + stackedGap : 0);
        const available = maxBodyHeight - rowsAboveBlock;

        // Too little room left for even a bordered placeholder: the option list keeps the full
        // width instead of showing a clipped box.
        if (available < MIN_BLOCK_ROWS) {
            return this.renderOptionRows(question, contentWidth);
        }

        const block = renderer.render(
            this.view.draft.optionIndex,
            columns.rightWidth,
            previewBlockRowBudget(mode, available),
            previewScroll,
        );
        const scroll = { offset: block.offset, maxOffset: block.maxOffset };

        if (mode === "stacked") {
            return {
                lines: [...rows.lines, ...Array<string>(stackedGap).fill(""), ...block.lines],
                focusLine: rows.focusLine,
                preview: {
                    line: rows.lines.length + stackedGap,
                    height: block.lines.length,
                    start: 0,
                    width: contentWidth,
                    ...scroll,
                },
            };
        }

        const previewStart = columns.leftWidth + columns.gap;

        return {
            ...composeColumns(rows, block.lines, columns, contentWidth),
            preview: {
                line: 0,
                height: block.lines.length,
                start: previewStart,
                width: contentWidth - previewStart,
                ...scroll,
            },
        };
    }

    /** One option row block, wrapped to `contentWidth`. */
    private renderOptionRows(question: AskQuestion, contentWidth: number): OptionRegion {
        const lines: string[] = [];
        const rows = questionRows(question);
        const focusedIndex = focusedRowIndex(rows, this.view.draft.optionIndex);
        const answer = this.view.draft.answers[this.view.draft.currentIndex];
        let focusLine = 0;

        for (const [rowIndex, row] of rows.entries()) {
            const focused = rowIndex === focusedIndex;

            if (focused) {
                focusLine = lines.length;
            }

            for (const line of this.renderRow(question, row, focused, answer, contentWidth)) {
                lines.push(line);
            }
        }

        return { lines, focusLine };
    }

    private previewRendererFor(
        questionIndex: number,
        question: AskQuestion,
    ): QuestionPreviewRenderer {
        const cached = this.previewRenderers.get(questionIndex);

        if (cached) {
            return cached;
        }

        const renderer = new QuestionPreviewRenderer({
            question,
            theme: this.theme,
            markdownTheme: getMarkdownTheme(),
        });

        this.previewRenderers.set(questionIndex, renderer);

        return renderer;
    }

    /**
     * Tab strip plus the blank row that separates it from the body below.
     *
     * The strip wraps between tabs, never inside one, so every tab stays one clickable span.
     */
    private renderTabsBlock(contentWidth: number): {
        lines: string[];
        spans: QuestionPanelLayout["tabs"];
    } {
        const lines: string[] = [];
        const spans: QuestionPanelLayout["tabs"] = [];
        let line = "";
        let column = 0;

        for (const segment of this.tabSegments()) {
            const text = truncateToWidth(segment.text, contentWidth, "…");
            const width = visibleWidth(text);

            if (column > 0 && column + width > contentWidth) {
                if (segment.target === undefined) {
                    // A separator space must not start the next line.
                    continue;
                }

                lines.push(line);
                line = "";
                column = 0;
            }

            if (segment.target) {
                spans.push({
                    y: BODY_TOP + lines.length,
                    start: CONTENT_LEFT + column,
                    end: CONTENT_LEFT + column + width,
                    target: segment.target,
                });
            }

            line += segment.style(text);
            column += width;
        }

        lines.push(line, "");

        return { lines, spans };
    }

    private tabSegments(): Array<{
        text: string;
        style: (text: string) => string;
        target?: TabTarget;
    }> {
        const plain = (text: string) => text;
        const tokens = this.luneTokens();
        // The focused tab sits on the theme's active surface; without tokens it keeps pi's own.
        const activeTab = (text: string) =>
            tokens
                ? tokens.paintRow(this.theme.bold(tokens.inkText(text)), "surfaceActive")
                : this.theme.bg("userMessageBg", this.theme.bold(this.theme.fg("text", text)));
        const segments: ReturnType<QuestionPanelRenderer["tabSegments"]> = [
            { text: "←", style: plain, target: { kind: "step", step: -1 } },
            { text: " ", style: plain },
        ];

        for (const [index, question] of this.view.questions.entries()) {
            const answered = this.view.draft.answers[index] !== undefined;
            const active = !this.view.isSubmitTab && index === this.view.draft.currentIndex;

            segments.push({
                text: ` ${answered ? "■" : "□"} ${questionTabLabel(question)} `,
                style: (text) =>
                    active ? activeTab(text) : this.theme.fg(answered ? "success" : "muted", text),
                target: { kind: "tab", index },
            });
            segments.push({ text: " ", style: plain });
        }

        segments.push(
            {
                text: " ✓ Submit ",
                style: (text) =>
                    this.view.isSubmitTab
                        ? activeTab(text)
                        : this.theme.fg(this.view.allAnswered() ? "success" : "dim", text),
                target: { kind: "tab", index: this.view.questions.length },
            },
            { text: "→", style: plain, target: { kind: "step", step: 1 } },
        );

        return segments;
    }

    private renderRow(
        question: AskQuestion,
        row: QuestionRow,
        focused: boolean,
        answer: AskQuestionAnswer | undefined,
        contentWidth: number,
    ): string[] {
        const cursor = focused ? this.theme.fg("accent", "›") : " ";

        if (row.kind === "option") {
            const lines: string[] = [];
            const option = question.options?.[row.index];

            if (!option) {
                return lines;
            }

            const chosen = answer?.selectedIndexes.includes(row.index) ?? false;
            const marker =
                question.multiSelect === true
                    ? this.theme.fg(chosen ? "success" : "dim", chosen ? "[x]" : "[ ]")
                    : this.theme.fg(chosen ? "success" : "dim", chosen ? "●" : "○");
            const label = optionLabel(question, row.index);

            pushWrapped(
                lines,
                contentWidth,
                `${cursor} ${marker} `,
                this.theme.fg("text", focused ? this.theme.bold(label) : label),
            );

            if (option.description) {
                pushWrapped(
                    lines,
                    contentWidth,
                    "      ",
                    this.theme.fg("muted", option.description),
                );
            }

            return lines;
        }

        if (row.kind === "custom") {
            // Only a committed answer is shown here. Mirroring the draft would make the row
            // rewrite itself on every keystroke while the editor below shows the same text,
            // and it would follow edits to an answer that was already written.
            const written = this.view.draft.answers[this.view.draft.currentIndex]?.customText;

            if (written !== undefined && written.length > 0) {
                const lines: string[] = [];
                const text = summarizeText(written, Math.max(4, contentWidth - 8));

                pushWrapped(
                    lines,
                    contentWidth,
                    `${cursor} ${this.theme.fg("dim", "✎")} `,
                    this.theme.fg("text", focused ? this.theme.bold(text) : text),
                );

                return lines;
            }

            return this.renderActionRow(
                cursor,
                "✎",
                "Type something",
                "write your own answer",
                focused,
                contentWidth,
            );
        }

        return this.renderActionRow(
            cursor,
            "→",
            "Next",
            "confirm the selection",
            focused,
            contentWidth,
        );
    }

    /** A fixed row: glyph and title, with a muted hint under them. */
    private renderActionRow(
        cursor: string,
        glyph: string,
        title: string,
        hint: string,
        focused: boolean,
        contentWidth: number,
    ): string[] {
        const lines: string[] = [];

        pushWrapped(
            lines,
            contentWidth,
            `${cursor} ${this.theme.fg("dim", glyph)} `,
            this.theme.fg("text", focused ? this.theme.bold(title) : title),
        );
        pushWrapped(lines, contentWidth, "      ", this.theme.fg("muted", hint));

        return lines;
    }

    private renderSubmit(contentWidth: number): string[] {
        const lines: string[] = [];

        pushWrapped(
            lines,
            contentWidth,
            "",
            this.theme.bold(this.theme.fg("text", "Ready to submit")),
        );
        lines.push("");

        for (const [index, question] of this.view.questions.entries()) {
            const answer = this.view.draft.answers[index];

            pushWrapped(
                lines,
                contentWidth,
                "",
                `${this.theme.fg("muted", questionHeaderPrefix(question))}${this.theme.fg("text", summarizeText(question.question, 48))}`,
            );

            const summary = formatAnswer(question, answer);

            pushWrapped(
                lines,
                contentWidth,
                "    ",
                summary === undefined
                    ? this.theme.fg("warning", "unanswered")
                    : this.theme.fg("text", summary),
            );
        }

        lines.push("");

        if (this.view.allAnswered()) {
            pushWrapped(lines, contentWidth, "", this.theme.fg("success", "Press Enter to submit"));
        } else {
            const missing = this.view.questions
                .filter((_, index) => this.view.draft.answers[index] === undefined)
                .map((question) => questionTabLabel(question))
                .join(", ");

            pushWrapped(
                lines,
                contentWidth,
                "",
                this.theme.fg("warning", `Unanswered: ${missing}`),
            );
        }

        return lines;
    }

    private displayMarkdownFor(questionIndex: number, text: string): Markdown {
        const cached = this.displayMarkdown.get(questionIndex);

        if (cached) {
            return cached;
        }

        const markdown = new Markdown(text, 0, 0, getMarkdownTheme());
        this.displayMarkdown.set(questionIndex, markdown);

        return markdown;
    }

    private frame(text: string): string {
        return this.theme.fg("border", text);
    }

    /** A separator under the frame: its joints stay in the frame colour, the rule steps back. */
    private separator(innerWidth: number): string {
        return (
            this.frame("├") + this.theme.fg("borderMuted", "─".repeat(innerWidth)) + this.frame("┤")
        );
    }

    private cell(text: string, width: number): string {
        return ` ${truncateToWidth(text, Math.max(0, width - 2), "…", true)} `;
    }
}

/** A footer hint: the key, the action it performs, and when a narrow footer gives it up. */
interface FooterHint {
    key: string;
    action: string;
    rank: number;
}

/** Option rows, optionally with the preview block, and where each part landed. */
interface OptionRegion {
    lines: string[];
    focusLine: number;
    preview?: NonNullable<BodyMarks["preview"]>;
}

/**
 * Window over the body. Without an explicit scroll it keeps the focused row visible without
 * following the tail; a wheel scroll pins it wherever the user left it.
 *
 * `keep` is the answer editor while it owns the keys: the window is nudged the least it can to
 * hold that block, and when even the block does not fit, to hold its cursor line. A wheel
 * scroll is the reader's own position, so it is never pulled back to the editor.
 */
function bodyWindow(
    length: number,
    focusLine: number,
    height: number,
    scroll: number | undefined,
    keep: RenderedBody["keep"],
): { offset: number; maxOffset: number } {
    const maxOffset = Math.max(0, length - height);
    const wanted = scroll ?? focusLine - Math.floor(height / 2);
    let offset = Math.min(maxOffset, Math.max(0, wanted));

    if (keep && scroll === undefined) {
        if (keep.bottom - keep.top + 1 <= height) {
            if (keep.top < offset) {
                offset = keep.top;
            } else if (keep.bottom >= offset + height) {
                offset = keep.bottom - height + 1;
            }
        } else if (keep.cursor < offset || keep.cursor >= offset + height) {
            offset = keep.cursor - height + 1;
        }

        offset = Math.min(maxOffset, Math.max(0, offset));
    }

    return { offset, maxOffset };
}

/**
 * Join the option column and the preview box row by row.
 *
 * The box is right-aligned inside its column so its border lines up with the panel border
 * instead of leaving an invisible tail of blank columns.
 */
function composeColumns(
    left: { lines: readonly string[]; focusLine: number },
    right: readonly string[],
    columns: { leftWidth: number; rightWidth: number; gap: number },
    contentWidth: number,
): { lines: string[]; focusLine: number } {
    const gap = " ".repeat(columns.gap);
    const height = Math.max(left.lines.length, right.length);
    const lines: string[] = [];

    for (let index = 0; index < height; index++) {
        const leftCell = padEndCell(left.lines[index] ?? "", columns.leftWidth);
        const rightCell = padStartCell(right[index] ?? "", columns.rightWidth);

        lines.push(truncateToWidth(`${leftCell}${gap}${rightCell}`, contentWidth, "…", true));
    }

    return { lines, focusLine: left.focusLine };
}

function padEndCell(text: string, width: number): string {
    const clipped = truncateToWidth(text, width, "…");

    return clipped + " ".repeat(Math.max(0, width - visibleWidth(clipped)));
}

function padStartCell(text: string, width: number): string {
    const clipped = truncateToWidth(text, width, "…");

    return " ".repeat(Math.max(0, width - visibleWidth(clipped))) + clipped;
}

function pushWrapped(lines: string[], contentWidth: number, prefix: string, text: string): void {
    const prefixWidth = visibleWidth(prefix);
    const available = Math.max(1, contentWidth - prefixWidth);
    const wrapped = wrapTextWithAnsi(text, available);
    const continuation = " ".repeat(prefixWidth);

    for (const [index, line] of wrapped.entries()) {
        lines.push(
            truncateToWidth(
                `${index === 0 ? prefix : continuation}${line}`,
                contentWidth,
                "…",
                true,
            ),
        );
    }
}

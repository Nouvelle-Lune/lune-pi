import {
    createEditToolDefinition,
    createReadToolDefinition,
    createWriteToolDefinition,
    isEditToolResult,
    isToolCallEventType,
    type ExtensionAPI,
    type ToolCallEvent,
} from "@earendil-works/pi-coding-agent";
import { editSummary, writeReceipt } from "./receipts.ts";

const native = {
    read: createReadToolDefinition("."),
    write: createWriteToolDefinition("."),
    edit: createEditToolDefinition("."),
};
const guidance = {
    read: "Use path, offset (first line, 1-based) and limit (line count).",
    write: "Use path and content. write replaces the whole file; read before preserving existing content or use edit.",
    edit: "Use path and edits: [{oldText, newText}]. Each replacement must match once. Use read to preview without editing.",
};

type FileTool = keyof typeof guidance;

function handles(pi: ExtensionAPI, name: string): name is FileTool {
    if (!Object.hasOwn(guidance, name)) return false;
    const tool = pi.getAllTools().find((entry) => entry.name === name);
    // Core Theme instruments write but retains Pi's original schema. A matching name
    // alone does not give us a contract with a third-party tool.
    return (
        tool?.sourceInfo.source === "builtin" ||
        (name === "write" &&
            tool?.parameters === native.write.parameters &&
            tool.description === native.write.description)
    );
}

function unknownFields(event: ToolCallEvent, name: FileTool): string[] {
    const { properties } = native[name].parameters;
    const extra = Object.keys(event.input).filter((key) => !Object.hasOwn(properties, key));
    if (isToolCallEventType("edit", event)) {
        const allowed = native.edit.parameters.properties.edits.items.properties;
        for (const [index, item] of event.input.edits.entries()) {
            for (const key of Object.keys(item)) {
                if (!Object.hasOwn(allowed, key)) extra.push(`edits[${index}].${key}`);
            }
        }
    }
    return extra;
}

export default function fileTools(pi: ExtensionAPI): void {
    pi.on("tool_call", (event) => {
        const name = event.toolName;
        if (!handles(pi, name)) return;
        const extra = unknownFields(event, name);
        if (!extra.length) return;
        return {
            block: true,
            reason: `Unknown ${name} field(s): ${extra.join(", ")}. ${guidance[name]} No file operation was performed.`,
        };
    });

    pi.on("tool_result", (event) => {
        // Nested callers consume Pi's return value programmatically, not as a receipt.
        if (event.isError || event.parentToolCallId || event.structuredContent !== undefined)
            return;
        const block = event.content[0];
        if (event.content.length !== 1 || block?.type !== "text") return;
        if (event.toolName !== "write" && event.toolName !== "edit") return;
        if (!handles(pi, event.toolName)) return;
        if (isEditToolResult(event)) {
            const patch = event.details?.patch;
            if (typeof patch !== "string") return;
            const summary = editSummary(patch);
            if (summary) return { content: [{ ...block, text: `${block.text} ${summary}` }] };
        } else {
            const { path, content } = event.input;
            if (typeof path !== "string" || typeof content !== "string") return;
            // Never restore a path that an earlier result handler redacted.
            if (block.text !== `Successfully wrote to ${path}`) return;
            return { content: [{ ...block, text: writeReceipt(path, content) }] };
        }
    });
}

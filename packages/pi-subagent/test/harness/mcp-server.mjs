// A minimal stdio MCP server with one tool, `hello`, for tests of runs that use MCP tools.
import { createInterface } from "node:readline";

const send = (message) =>
    process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);

createInterface({ input: process.stdin }).on("line", (line) => {
    const { id, method, params } = JSON.parse(line);

    if (method === "initialize") {
        send({
            id,
            result: {
                protocolVersion: params.protocolVersion,
                capabilities: { tools: {} },
                serverInfo: { name: "demo", version: "1" },
            },
        });
    } else if (method === "tools/list") {
        const inputSchema = { type: "object", properties: {} };

        send({ id, result: { tools: [{ name: "hello", description: "Hello.", inputSchema }] } });
    } else if (id !== undefined) {
        send({ id, result: { content: [{ type: "text", text: "hi" }] } });
    }
});

/** Only the part of Pi that `/delivery` uses, for tests that control time themselves. */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

export function createFakePi() {
    const listeners = new Map<string, Set<(event: unknown) => unknown>>();
    const sent: { content: unknown; triggerTurn: boolean | undefined }[] = [];
    let idle = true;
    const pi = {
        on(name: string, handler: (event: unknown) => unknown) {
            const group = listeners.get(name) ?? new Set();
            group.add(handler);
            listeners.set(name, group);
            return () => void group.delete(handler);
        },
        sendMessage(message: { content: unknown }, options?: { triggerTurn?: boolean }) {
            sent.push({ content: message.content, triggerTurn: options?.triggerTurn });
        },
    };
    return {
        pi: pi as unknown as ExtensionAPI,
        ctx: { isIdle: () => idle } as unknown as ExtensionContext,
        sent,
        setIdle(value: boolean): void {
            idle = value;
        },
        emit(name: string, event: Record<string, unknown> = {}): void {
            for (const handler of listeners.get(name) ?? []) handler(event);
        },
        listenerCount: () => [...listeners.values()].reduce((sum, group) => sum + group.size, 0),
    };
}

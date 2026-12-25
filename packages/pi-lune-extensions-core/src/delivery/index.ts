/**
 * Messages from an extension to the agent, delivered so that an interruption cannot drop them.
 *
 * MessageDelivery decides when a message goes out; its owner keeps the messages, builds their text
 * and knows which branch they belong to. StartGate is the part of it that finds a moment to start a
 * run from an idle session, for extensions that start runs for other reasons.
 */
export { MessageDelivery } from "./message-delivery.ts";
export type { DeliveredMessage, MessageDeliveryOptions } from "./message-delivery.ts";
export { StartGate } from "./start-gate.ts";
export type { StartGateOptions } from "./start-gate.ts";

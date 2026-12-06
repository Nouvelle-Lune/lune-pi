// Every frame re-renders the whole transcript, so long sessions pay this rate in CPU while thinking.
// The elapsed time shows tenths of a second, so a faster clock would paint frames nobody sees.
export const THINKING_FPS = 10;
export const THINKING_FRAME_MS = 1000 / THINKING_FPS;
export const thinkingFrame = () => Math.floor(Date.now() / THINKING_FRAME_MS);

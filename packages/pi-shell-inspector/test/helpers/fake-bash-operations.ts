import type { BashOperations } from "@earendil-works/pi-coding-agent";

type ExecOptions = Parameters<BashOperations["exec"]>[2];

/** One call the fake backend received. */
export interface FakeExec {
    readonly command: string;
    readonly cwd: string;
    readonly options: ExecOptions;
    /** The signal the backend was given, i.e. the one that stops the process. */
    readonly signal: AbortSignal | undefined;
    /** Print `text` the way the process would. */
    print(text: string): void;
    /** Print raw bytes, which may end in the middle of a character. */
    write(data: Buffer): void;
    /** End the process with `exitCode`. */
    exit(exitCode: number | null): void;
    /** End the process with an error. */
    fail(error: Error): void;
}

/**
 * A `BashOperations` whose processes end when the test says so, which keeps timing deterministic.
 * Every `exec` call is recorded in `execs`, in call order.
 */
export interface FakeBashOperations extends BashOperations {
    readonly execs: FakeExec[];
}

export function createFakeBashOperations(): FakeBashOperations {
    const execs: FakeExec[] = [];

    return {
        execs,
        exec(command, cwd, options) {
            let settle!: {
                resolve: (r: { exitCode: number | null }) => void;
                reject: (e: Error) => void;
            };
            const promise = new Promise<{ exitCode: number | null }>((resolve, reject) => {
                settle = { resolve, reject };
            });
            execs.push({
                command,
                cwd,
                options,
                signal: options.signal,
                print: (text) => options.onData(Buffer.from(text, "utf8")),
                write: (data) => options.onData(data),
                exit: (exitCode) => settle.resolve({ exitCode }),
                fail: (error) => settle.reject(error),
            });
            return promise;
        },
    };
}

/** Let promise continuations queued so far run. */
export function flushPromises(): Promise<void> {
    return new Promise((resolve) => setImmediate(resolve));
}

/**
 * The default for the message text kept searchable, in megabytes. Kept free of runtime imports,
 * because Core's settings declare it as their default and the settings screen loads them.
 */
export const INDEX_BUDGET_MB = 256;

/** Megabytes (MiB) to bytes. */
export function megabytes(size: number): number {
    return size * 1024 * 1024;
}

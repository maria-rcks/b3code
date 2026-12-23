/** Milliseconds on CLOCK_MONOTONIC, so stamps from different processes compare. */
export const now = (): number => Number(process.hrtime.bigint()) / 1e6;
export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

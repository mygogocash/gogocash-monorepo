import { randomUUID as nodeRandomUUID } from "node:crypto";

/** Vitest-only stand-in; physical builds resolve the declared Expo module. */
export const randomUUID = (): string => nodeRandomUUID();

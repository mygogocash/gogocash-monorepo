export {};

declare global {
  interface ModelContextTool {
    name: string;
    description: string;
    inputSchema: object;
    annotations?: {
      readOnlyHint?: boolean;
      untrustedContentHint?: boolean;
    };
    execute: (
      input: Record<string, unknown>,
      options?: { signal?: AbortSignal },
    ) => unknown;
  }

  interface ModelContext {
    registerTool(
      tool: ModelContextTool,
      options?: { signal?: AbortSignal },
    ): Promise<void>;
  }

  interface Document {
    modelContext?: ModelContext;
  }
}

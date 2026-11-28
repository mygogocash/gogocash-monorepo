export type AdminPointGrantIndexInfo = {
  name?: string;
  key?: Record<string, unknown>;
  unique?: boolean;
  partialFilterExpression?: Record<string, unknown>;
};

export type AdminPointGrantIndexCollection = {
  indexes(): Promise<AdminPointGrantIndexInfo[]>;
  createIndex(
    key: Record<string, 1 | -1>,
    options: {
      name: string;
      unique?: true;
      partialFilterExpression?: Record<string, unknown>;
    },
  ): Promise<unknown>;
};

export type AdminPointGrantIndexDatabase = {
  collection(name: string): AdminPointGrantIndexCollection;
};

export type AdminPointGrantIndexRow = {
  name: string;
  action: 'ready' | 'missing' | 'created' | 'conflict';
  ready: boolean;
};

export type AdminPointGrantIndexReport = {
  collection: string;
  indexes: AdminPointGrantIndexRow[];
  ready: boolean;
};

export async function migrateAdminPointGrantIndexes(
  database: AdminPointGrantIndexDatabase,
  options: { apply: boolean },
): Promise<AdminPointGrantIndexReport> {
  void database;
  void options;
  return { collection: '', indexes: [], ready: true };
}

export type AdminPointGrantIndexRun = {
  apply: boolean;
  expectedTarget: string;
};

export function resolveAdminPointGrantIndexRun(
  argv: readonly string[],
  uri: string | undefined,
): AdminPointGrantIndexRun {
  void argv;
  void uri;
  return { apply: false, expectedTarget: '' };
}

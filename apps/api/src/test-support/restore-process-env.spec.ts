import { restoreProcessEnv } from './restore-process-env';

describe('restoreProcessEnv', () => {
  it('restores keys on the same process.env object', () => {
    const identity = process.env;
    const nodeEnv = identity.NODE_ENV;
    const snapshot: NodeJS.ProcessEnv = { ...identity };
    identity.FIXROUND_6915_EXTRA = '1';
    identity.NODE_ENV = 'fixround-6915-changed';
    try {
      restoreProcessEnv(snapshot);
      expect(process.env).toBe(identity);
      expect(process.env.FIXROUND_6915_EXTRA).toBeUndefined();
      expect(process.env.NODE_ENV).toBe(nodeEnv);
    } finally {
      if (process.env !== identity) process.env = identity;
      for (const key of Object.keys(identity)) {
        if (!(key in snapshot)) delete identity[key];
      }
      for (const [key, value] of Object.entries(snapshot)) {
        if (value === undefined) delete identity[key];
        else identity[key] = value;
      }
    }
  });
});

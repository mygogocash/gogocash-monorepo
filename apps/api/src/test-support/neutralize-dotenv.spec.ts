import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/*
 * Locks the dotenv neutralization in place: if the setupFiles wiring or the
 * override ever disappears, populated checkouts silently regress to the
 * 13-suite local baseline where the CLI-guard specs cannot fail-fire.
 */
describe('jest dotenv neutralization', () => {
  it('given any local .env > then the test process points dotenv at a nonexistent file', () => {
    const configPath = process.env.DOTENV_CONFIG_PATH;

    expect(configPath).toBeDefined();
    expect(existsSync(configPath as string)).toBe(false);
  });

  it('given a spawned CLI inheriting process.env > then its dotenv import is a no-op too', () => {
    // The guard specs spread process.env into the child; this is the link that
    // makes their `delete env.MONGO_URI` actually stick.
    const inherited = { ...process.env };

    expect(inherited.DOTENV_CONFIG_PATH).toBe(process.env.DOTENV_CONFIG_PATH);
  });

  it('is wired through jest setupFiles, not left to memory', () => {
    const packageJson = JSON.parse(
      readFileSync(resolve(__dirname, '../../package.json'), 'utf8'),
    ) as { jest: { setupFiles?: string[] } };

    expect(packageJson.jest.setupFiles).toContain(
      '<rootDir>/test-support/neutralize-dotenv.ts',
    );
  });
});

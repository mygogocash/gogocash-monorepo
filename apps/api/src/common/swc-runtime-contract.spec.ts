import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

describe('API TypeScript runtime contract', () => {
  const apiRoot = path.resolve(__dirname, '../..');
  const packageJson = JSON.parse(
    fs.readFileSync(path.join(apiRoot, 'package.json'), 'utf8'),
  ) as { scripts: Record<string, string> };

  it('routes every package script away from the incompatible legacy hook', () => {
    const unsupported = Object.entries(packageJson.scripts)
      .filter(([, command]) => command.includes('@swc-node/register'))
      .map(([name]) => name);

    expect(unsupported).toEqual([]);
    for (const name of ['start', 'start:dev', 'seed:e2e']) {
      expect(packageJson.scripts[name]).toContain(
        '-r ./scripts/register-swc-runtime.cjs',
      );
    }
  });

  it('boots the E2E seed through the supported hook before env validation', () => {
    const env = { ...process.env };
    delete env.MONGO_URI;
    delete env.JWT_ADMIN_SECRET;
    const result = spawnSync(
      process.execPath,
      ['-r', './scripts/register-swc-runtime.cjs', 'scripts/seed-e2e.ts'],
      { cwd: apiRoot, env, encoding: 'utf8' },
    );

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('MONGO_URI is required');
    expect(result.stderr).not.toContain('ts.Extension');
  });

  it('maps runtime failures back to their original TypeScript location', () => {
    const result = spawnSync(
      process.execPath,
      [
        '-r',
        './scripts/register-swc-runtime.cjs',
        '-e',
        "require('./src/common/mongo-query.ts').requireObjectId('invalid')",
      ],
      { cwd: apiRoot, encoding: 'utf8' },
    );

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('src/common/mongo-query.ts:9');
  });

  it('given a package script run with --experimental-strip-types > then every relative import it reaches names an extension and exists on disk (#2885)', () => {
    const missing: string[] = [];
    for (const [name, command] of Object.entries(packageJson.scripts)) {
      if (!command.includes('--experimental-strip-types')) continue;
      const target = /scripts\/[\w./-]+\.ts/.exec(command)?.[0];
      if (!target) continue;
      // Follow each TypeScript module the script loads, so a broken import
      // below the script itself is caught too.
      const visited = new Set<string>();
      const pending = [path.join(apiRoot, target)];
      while (pending.length > 0) {
        const file = pending.pop() as string;
        if (visited.has(file)) continue;
        visited.add(file);
        const source = fs.readFileSync(file, 'utf8');
        for (const match of source.matchAll(
          /(?:from|import)\s+['"](\.{1,2}\/[^'"]+)['"]/g,
        )) {
          const specifier = match[1];
          const resolved = path.resolve(path.dirname(file), specifier);
          const onDisk =
            fs.existsSync(resolved) && fs.statSync(resolved).isFile();
          if (!/\.(?:ts|js|mjs|cjs|json)$/.test(specifier) || !onDisk) {
            missing.push(
              `${name}: ${path.relative(apiRoot, file)} -> ${specifier}`,
            );
          } else if (resolved.endsWith('.ts')) {
            pending.push(resolved);
          }
        }
      }
    }

    expect(missing).toEqual([]);
  });

  it('given the brand affiliate index migration under strip-types > then it loads and stops at the missing MONGO_URI (#2885)', () => {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      DOTENV_CONFIG_PATH: path.join(apiRoot, '.env.does-not-exist'),
    };
    delete env.MONGO_URI;
    const result = spawnSync(
      process.execPath,
      [
        '--disable-warning=MODULE_TYPELESS_PACKAGE_JSON',
        '--experimental-strip-types',
        'scripts/migrate-brand-affiliate-indexes.ts',
      ],
      { cwd: apiRoot, env, encoding: 'utf8' },
    );

    expect(result.stderr).not.toContain('ERR_MODULE_NOT_FOUND');
    expect(result.stderr).toContain('MONGO_URI is required.');
  });
});

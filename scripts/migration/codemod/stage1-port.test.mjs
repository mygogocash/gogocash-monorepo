/**
 * Tests for the stage-1 codemod (#6767, task 1). Every module here is a
 * synthetic fixture built at run time in a temporary folder that mirrors the
 * repository layout (`apps/api/src/<module>/`, `scripts/lint-model-injection.mjs`,
 * `docs/migration/stage-1-modules.rows.jsonl`). No fixture is a copy of a real
 * module, and nothing here reads a database.
 *
 * Run: node --test scripts/migration/codemod/stage1-port.test.mjs
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
  existsSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { buildReport, planModule } from './stage1-port.mjs';

const CLI = fileURLToPath(new URL('./stage1-port.mjs', import.meta.url));
const roots = [];
after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const SCHEMA = `import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';

export const WIDGET_KINDS = ['round', 'square'] as const;
export type WidgetKind = (typeof WIDGET_KINDS)[number];

@Schema({ collection: 'widgets', timestamps: true, versionKey: false })
export class Widget {
  @Prop({ type: String, required: true, maxlength: 40 })
  owner_id: string;

  @Prop({ type: String, required: true, enum: [...WIDGET_KINDS] })
  kind: WidgetKind;

  @Prop({ type: Date, required: true })
  made_at: Date;

  @Prop({ type: Number, required: false })
  size?: number;

  @Prop({ type: String, default: 'new' })
  state: string;
}

export const WidgetSchema = SchemaFactory.createForClass(Widget);
`;

const SERVICE = `import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { Widget } from './schemas/widget.schema';

/** Every read is bounded. */
const READ_MAX_TIME_MS = 2_000;

@Injectable()
export class WidgetsService {
  constructor(
    @InjectModel(Widget.name)
    private readonly widgetModel: Model<Widget>,
  ) {}

  async listForOwner(ownerId: string, limitRaw?: number): Promise<string[]> {
    const limit = typeof limitRaw === 'number' ? Math.min(limitRaw, 50) : 20;
    const rows = await this.widgetModel
      .find({ owner_id: ownerId, kind: 'round' })
      .sort({ made_at: -1, _id: -1 })
      .limit(limit)
      .maxTimeMS(READ_MAX_TIME_MS)
      .lean()
      .exec();
    return rows.map((row) => String(row._id));
  }

  async add(ownerId: string): Promise<Record<string, unknown>> {
    const doc: Record<string, unknown> = {
      owner_id: ownerId,
      kind: 'square',
      made_at: new Date(),
    };
    const created = await this.widgetModel.create(doc);
    return created.toObject() as unknown as Record<string, unknown>;
  }

  async rename(id: string, state: string): Promise<unknown> {
    const updated = await this.widgetModel
      .findOneAndUpdate(
        { _id: new Types.ObjectId(id) },
        { $set: { state } },
        { returnDocument: 'after' },
      )
      .lean()
      .exec();
    return updated;
  }
}
`;

const MODULE = `import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { Widget, WidgetSchema } from './schemas/widget.schema';
import { WidgetsController } from './widgets.controller';
import { WidgetsService } from './widgets.service';

@Module({
  imports: [
    MongooseModule.forFeature([{ name: Widget.name, schema: WidgetSchema }]),
  ],
  controllers: [WidgetsController],
  providers: [WidgetsService],
})
export class WidgetsModule {}
`;

const CONTROLLER = `import { Body, Controller, Get, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';

import { AuthAdminGuard } from '../admin/jwt-auth-admin.guard';
import { WidgetsService } from './widgets.service';

@Controller('admin/widgets')
@UseGuards(AuthAdminGuard)
export class WidgetsController {
  constructor(private readonly widgets: WidgetsService) {}

  @Get()
  list(@Query('owner') owner: string) {
    return this.widgets.listForOwner(owner);
  }

  @Post()
  add(@Body() body: { owner: string }) {
    return this.widgets.add(body.owner);
  }

  @Patch(':id/state')
  rename(@Param('id') id: string, @Body() body: { state: string }) {
    return this.widgets.rename(id, body.state);
  }
}
`;

const SERVICE_SPEC = `import { WidgetsService } from './widgets.service';

describe('WidgetsService', () => {
  it('builds', () => {
    const model = { find: jest.fn() };
    const service = new WidgetsService(model as never);
    expect(service).toBeDefined();
  });
});
`;

const LINT = `/** A synthetic copy of the lint list's shape. */
export const MODULES_BEHIND_THE_LAYER = Object.freeze([
  // #1 Part 1
  'countries',
]);

export const EXCEPTIONS = Object.freeze([
  {
    file: 'gadgets/gadgets.service.ts',
    call: '@InjectModel(Gadget.name)',
    ticket: '#2',
    why: 'Gadget belongs to another module.',
  },
]);
`;

/** A one-model service whose single call is the given method body. */
function oneCallService(className, model, body, extra = '') {
  return `import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import { ${model} } from './schemas/thing.schema';
${extra}
@Injectable()
export class ${className} {
  constructor(
    @InjectModel(${model}.name)
    private readonly thingModel: Model<${model}>,
  ) {}

  async run(input: string): Promise<unknown> {
${body}
  }
}
`;
}

const THING_SCHEMA = (name) => `import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';

@Schema({ collection: '${name.toLowerCase()}s' })
export class ${name} {
  @Prop({ type: String, required: true })
  label: string;
}

export const ${name}Schema = SchemaFactory.createForClass(${name});
`;

/** Modules that each break exactly one rule, with the reason the codemod gives. */
const REFUSED = {
  'sessions': {
    body: `    const session = await this.thingModel.db.startSession();
    return this.thingModel.updateOne({ label: input }, { $set: { label: 'x' } }, { session });`,
    reason: 'session',
  },
  'referral-bonus': {
    body: `    return this.thingModel.find({ label: input }).lean().exec();`,
    reason: 'locked',
  },
  'reports': {
    body: `    return this.thingModel.aggregate([{ $match: { label: input } }]);`,
    reason: 'aggregate',
  },
  'filters': {
    body: `    const filter: Record<string, unknown> = {};
    if (input) filter.label = input;
    return this.thingModel.find(filter).lean().exec();`,
    reason: 'dynamic-query',
  },
  'spreads': {
    body: `    return this.thingModel.find({ ...(input ? { label: input } : {}) }).lean().exec();`,
    reason: 'dynamic-query',
  },
  'handles': {
    body: `    return countWith(this.thingModel, input);`,
    extra: `
async function countWith(model: Model<Thing>, label: string): Promise<number> {
  return model.countDocuments({ label });
}
`,
    reason: 'model-escapes',
  },
  'owners': {
    body: `    return this.thingModel.find({ label: this.prefix + input }).lean().exec();`,
    reason: 'this-refs',
  },
  'docs': {
    body: `    const doc = await this.thingModel.findOne({ label: input });
    doc?.set('label', 'y');
    return doc;`,
    reason: 'hydrated-document',
  },
  'claims': {
    body: `    try {
      await this.thingModel.create({ label: input });
    } catch (error) {
      if ((error as { code?: number }).code === 11000) return 'duplicate';
      throw error;
    }
    return 'created';`,
    reason: 'duplicate-key',
  },
};

function writeTree(root, files) {
  for (const [file, text] of Object.entries(files)) {
    const full = path.join(root, file);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, text);
  }
}

function makeRepo() {
  const root = mkdtempSync(path.join(tmpdir(), 'stage1-codemod-'));
  roots.push(root);
  const files = {
    // The API's own Prettier settings, so the written files read as the repo's.
    'apps/api/.prettierrc': JSON.stringify({
      singleQuote: true,
      trailingComma: 'all',
    }),
    'apps/api/tsconfig.json': JSON.stringify({
      compilerOptions: {
        baseUrl: './',
        target: 'ES2022',
        module: 'commonjs',
        experimentalDecorators: true,
        emitDecoratorMetadata: true,
        strict: false,
      },
    }),
    'apps/api/src/widgets/schemas/widget.schema.ts': SCHEMA,
    'apps/api/src/widgets/widgets.service.ts': SERVICE,
    'apps/api/src/widgets/widgets.module.ts': MODULE,
    'apps/api/src/widgets/widgets.controller.ts': CONTROLLER,
    'apps/api/src/widgets/widgets.service.spec.ts': SERVICE_SPEC,
    'scripts/lint-model-injection.mjs': LINT,
  };
  for (const [module, spec] of Object.entries(REFUSED)) {
    files[`apps/api/src/${module}/schemas/thing.schema.ts`] = THING_SCHEMA('Thing');
    files[`apps/api/src/${module}/${module}.service.ts`] = oneCallService(
      'ThingService',
      'Thing',
      module === 'owners' ? spec.body : spec.body,
      module === 'owners' ? '' : (spec.extra ?? ''),
    ).replace(
      'private readonly thingModel: Model<Thing>,',
      module === 'owners'
        ? 'private readonly thingModel: Model<Thing>,\n    private readonly prefix: string,'
        : 'private readonly thingModel: Model<Thing>,',
    );
  }
  // A model the lint list names as an exception.
  files['apps/api/src/gadgets/schemas/gadget.schema.ts'] = THING_SCHEMA('Gadget');
  files['apps/api/src/gadgets/gadgets.service.ts'] = oneCallService(
    'GadgetsService',
    'Gadget',
    '    return this.thingModel.find({ label: input }).lean().exec();',
  ).replace("from './schemas/thing.schema'", "from './schemas/gadget.schema'");
  // A model reached through a parameter, not an injected member.
  files['apps/api/src/helpers/helpers.ts'] = `import type { Model } from 'mongoose';

export async function countLabels(things: Model<{ label: string }>, label: string): Promise<number> {
  return things.countDocuments({ label });
}
`;
  writeTree(root, files);
  const rows = [
    'widgets',
    ...Object.keys(REFUSED),
    'gadgets',
    'helpers',
  ].map((module) =>
    JSON.stringify({ module, calls: 0, movedCalls: 0 }),
  );
  writeTree(root, {
    'docs/migration/stage-1-modules.rows.jsonl': `${rows.join('\n\n')}\n`,
  });
  return root;
}

/** A hash of every file under root, to prove a run changed nothing. */
function treeHash(root) {
  const hash = createHash('sha256');
  const walk = (dir) => {
    for (const entry of readdirSync(dir).sort()) {
      const full = path.join(dir, entry);
      if (statSync(full).isDirectory()) walk(full);
      else hash.update(`${path.relative(root, full)}\0${readFileSync(full)}\0`);
    }
  };
  walk(root);
  return hash.digest('hex');
}

function runCli(root, args) {
  return spawnSync(process.execPath, [CLI, '--root', root, ...args], {
    encoding: 'utf8',
    timeout: 120_000,
  });
}

const read = (root, file) => readFileSync(path.join(root, file), 'utf8');

describe('the plan for a simple module', () => {
  test('finds each call the audit counts, and a dry run changes nothing', () => {
    const root = makeRepo();
    const before = treeHash(root);
    const result = runCli(root, ['--module', 'widgets']);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /3 calls? (on|in) widgets/);
    assert.match(result.stdout, /listForOwner/);
    assert.match(result.stdout, /dry run/i);
    assert.equal(treeHash(root), before, 'a dry run must not write');
  });

  test('turns the free variables of each call into method parameters', () => {
    const root = makeRepo();
    const plan = planModule({ root, module: 'widgets' });
    assert.deepEqual(plan.refusals, []);
    const byName = Object.fromEntries(plan.methods.map((m) => [m.name, m]));
    assert.deepEqual(
      byName.listForOwner.params.map((p) => p.name),
      ['ownerId', 'limit'],
    );
    assert.deepEqual(byName.add.params.map((p) => p.name), ['doc']);
    assert.deepEqual(
      byName.rename.params.map((p) => p.name),
      ['id', 'state'],
    );
  });
});

describe('--write on a simple module', () => {
  const root = makeRepo();
  const result = runCli(root, ['--module', 'widgets', '--write', '--ticket', '#9999']);
  const dir = 'apps/api/src/widgets';

  test('exits 0 and writes the port, the adapter and the three specs', () => {
    assert.equal(result.status, 0, result.stderr + result.stdout);
    for (const file of [
      'widgets.port.ts',
      'widgets.mongo.adapter.ts',
      'widgets.port.contract.ts',
      'widgets.port.contract.fake.spec.ts',
      'widgets.port.contract.mongo.spec.ts',
      'widgets.recorded.mongo.spec.ts',
    ]) {
      assert.ok(existsSync(path.join(root, dir, file)), `${file} is written`);
    }
  });

  test('moves each call into the adapter verbatim', () => {
    const adapter = read(root, `${dir}/widgets.mongo.adapter.ts`);
    const squash = (text) => text.replace(/\s+/g, '');
    assert.ok(
      squash(adapter).includes(
        squash(`this.widgetModel
      .find({ owner_id: ownerId, kind: 'round' })
      .sort({ made_at: -1, _id: -1 })
      .limit(limit)
      .maxTimeMS(READ_MAX_TIME_MS)
      .lean()
      .exec()`),
      ),
      'the find chain is unchanged',
    );
    assert.ok(
      squash(adapter).includes(
        squash(`.findOneAndUpdate(
        { _id: new Types.ObjectId(id) },
        { $set: { state } },
        { returnDocument: 'after' },
      )
      .lean()
      .exec()`),
      ),
      'the update chain is unchanged',
    );
    assert.match(adapter, /@InjectModel\(Widget\.name\)/);
    assert.match(adapter, /export class MongoWidgetsAdapter extends WidgetsPort/);
    assert.match(adapter, /export const WIDGETS_PORT_PROVIDER: Provider/);
    // The constant only the moved call read moves with it.
    assert.match(adapter, /const READ_MAX_TIME_MS = 2_000;/);
    // A hydrated create whose only use was toObject() answers the plain row.
    assert.match(adapter, /\.toObject\(\)/);
  });

  test('rewrites the service onto the port and leaves no model in it', () => {
    const service = read(root, `${dir}/widgets.service.ts`);
    assert.doesNotMatch(service, /InjectModel|Model</);
    assert.doesNotMatch(service, /READ_MAX_TIME_MS/);
    assert.match(service, /private readonly widgets: WidgetsPort/);
    assert.match(service, /this\.widgets\.listForOwner\(ownerId, limit\)/);
    assert.match(service, /this\.widgets\.add\(doc\)/);
    assert.match(service, /this\.widgets\.rename\(id, state\)/);
    assert.doesNotMatch(service, /toObject\(\)/);
    assert.match(service, /import \{ WidgetsPort \} from '\.\/widgets\.port';/);
  });

  test('wires the provider, wraps the specs and joins the lint list', () => {
    const module = read(root, `${dir}/widgets.module.ts`);
    assert.match(module, /providers: \[WidgetsService, WIDGETS_PORT_PROVIDER\]/);
    assert.match(module, /from '\.\/widgets\.mongo\.adapter'/);
    const spec = read(root, `${dir}/widgets.service.spec.ts`);
    assert.match(spec, /new WidgetsService\(new MongoWidgetsAdapter\(model as never\)\)/);
    const lint = read(root, 'scripts/lint-model-injection.mjs');
    assert.match(lint, /\/\/ #9999 \(stage-1 codemod\)\n  'widgets',\n\]\);/);
  });

  test('scaffolds the rule-7 rows it can write, and marks the rest', () => {
    const contract = read(root, `${dir}/widgets.port.contract.ts`);
    assert.match(contract, /excludes a row that differs only in owner_id/);
    assert.match(contract, /excludes a row that differs only in kind/);
    assert.match(contract, /answers at most 2 rows when 3 match/);
    assert.match(contract, /orders by made_at descending/);
    assert.match(contract, /then _id descending when made_at ties/);
    assert.match(contract, /excludes a row that differs only in _id/);
    assert.match(contract, /TODO\(codemod\)/);
    assert.match(contract, /a database failure/);
    const fake = read(root, `${dir}/widgets.port.contract.fake.spec.ts`);
    assert.match(fake, /new MongoWidgetsAdapter\(fakeModel\(rows\) as never\)/);
    assert.match(fake, /describeWidgetsPortContract\('fake store'/);
  });

  test('names the routes that reach the moved calls in the recorded scaffold', () => {
    const recorded = read(root, `${dir}/widgets.recorded.mongo.spec.ts`);
    assert.match(recorded, /method: 'GET', path: '\/admin\/widgets'/);
    assert.match(recorded, /method: 'POST',\s+path: '\/admin\/widgets'/);
    assert.match(
      recorded,
      /method: 'PATCH',\s+path: '\/admin\/widgets\/<id>\/state'/,
    );
    assert.match(recorded, /guards: \[AuthAdminGuard\]/);
    assert.match(recorded, /mongoCommandLog/);
  });

  test('a second run finds the module on the lint list and changes nothing', () => {
    const before = treeHash(root);
    const again = runCli(root, ['--module', 'widgets', '--write']);
    assert.notEqual(again.status, 0);
    assert.match(again.stdout + again.stderr, /already behind the layer/);
    assert.equal(treeHash(root), before);
  });
});

describe('refusals', () => {
  for (const [module, { reason }] of Object.entries(REFUSED)) {
    test(`${module}: refuses (${reason}) and changes nothing`, () => {
      const root = makeRepo();
      const before = treeHash(root);
      const result = runCli(root, ['--module', module, '--write']);
      assert.notEqual(result.status, 0, result.stdout);
      assert.match(result.stdout + result.stderr, /refus/i);
      const plan = planModule({ root, module });
      assert.ok(
        plan.refusals.some((r) => r.reason === reason),
        `${module} refuses with ${reason}: ${JSON.stringify(plan.refusals)}`,
      );
      assert.equal(treeHash(root), before, 'a refusal writes nothing');
    });
  }

  test('a model the lint list names as an exception is refused', () => {
    const root = makeRepo();
    const plan = planModule({ root, module: 'gadgets' });
    assert.ok(plan.refusals.some((r) => r.reason === 'named-exception'));
  });

  test('a model passed in as a parameter is counted and refused', () => {
    const root = makeRepo();
    const plan = planModule({ root, module: 'helpers' });
    assert.equal(plan.calls.length, 1);
    assert.ok(plan.refusals.some((r) => r.reason === 'receiver'));
  });
});

describe('--report', () => {
  test('classifies every listed module and changes nothing', () => {
    const root = makeRepo();
    const before = treeHash(root);
    const report = buildReport({ root });
    const widgets = report.modules.find((m) => m.module === 'widgets');
    assert.deepEqual(
      { calls: widgets.calls, movable: widgets.movable, refused: widgets.refused },
      { calls: 3, movable: 3, refused: 0 },
    );
    const reports = report.modules.find((m) => m.module === 'reports');
    assert.equal(reports.refused, 1);
    assert.deepEqual(Object.keys(reports.reasons), ['aggregate']);
    assert.equal(report.totals.calls, report.totals.movable + report.totals.refused);
    const cli = runCli(root, ['--report']);
    assert.equal(cli.status, 0, cli.stderr);
    assert.match(cli.stdout, /\| widgets \| 3 \| 3 \| 0 \|/);
    assert.match(cli.stdout, /Top refusal reasons/);
    assert.equal(treeHash(root), before);
  });
});

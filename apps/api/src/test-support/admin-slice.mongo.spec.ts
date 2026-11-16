import { Controller, Get, Module } from '@nestjs/common';

import { optionalLocalMongoUri } from 'src/test-support/local-mongo-uri';

import { useAdminSlice } from './admin-slice';

/**
 * #6402 Part 1. The slice boots this one module and the replay fails because
 * no recording has been made. AdminModule is not imported.
 */
const seen: string[] = [];

@Controller('admin/slice-probe')
class SliceProbeController {
  @Get()
  probe(): { ok: boolean } {
    seen.push('probe');
    return { ok: true };
  }
}

@Module({ controllers: [SliceProbeController] })
class SliceProbeModule {}

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'one admin slice boots and a missing recording fails (#6402)',
  () => {
    jest.setTimeout(120_000);
    const { replay } = useAdminSlice('admin-slice-probe', baseMongoUri!, {
      module: SliceProbeModule,
      guards: [],
    });

    it('fails on a missing recording after the slice answers', async () => {
      seen.length = 0;
      await expect(
        replay('probe', { method: 'GET', path: '/admin/slice-probe' }),
      ).rejects.toThrow(/No recording at .*\/admin-slice-probe\/probe\.json/);
      expect(seen).toEqual(['probe']);
    });
  },
);

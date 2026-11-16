import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { DISCOVER_SECTION_PORT_PROVIDER } from './discover-section.mongo.adapter';
import { DiscoverService } from './discover.service';
import { DiscoverSection } from './schemas/discover-section.schema';
import { AdminActivityService } from '../activity/admin-activity.service';

describe('DiscoverService', () => {
  let service: DiscoverService;
  let model: any;
  let adminActivity: { append: jest.Mock };

  beforeEach(async () => {
    adminActivity = { append: jest.fn().mockResolvedValue(undefined) };
    model = {
      find: jest.fn().mockReturnThis(),
      sort: jest.fn().mockReturnThis(),
      lean: jest
        .fn()
        .mockResolvedValue([{ type: 'trending', title: 'Trending' }]),
      findOne: jest.fn(),
      findOneAndUpdate: jest.fn(),
      updateOne: jest.fn().mockResolvedValue({ matchedCount: 1 }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        DiscoverService,
        DISCOVER_SECTION_PORT_PROVIDER,
        {
          provide: getModelToken(DiscoverSection.name),
          useValue: model,
        },
        { provide: AdminActivityService, useValue: adminActivity },
      ],
    }).compile();

    service = module.get<DiscoverService>(DiscoverService);
  });

  it('gets all discover sections sorted by sort_order', async () => {
    const sections = await service.getSections();
    expect(sections).toEqual([{ type: 'trending', title: 'Trending' }]);
    expect(model.find).toHaveBeenCalled();
  });

  it('adds an item to a section via findOneAndUpdate upsert', async () => {
    model.findOneAndUpdate.mockResolvedValue({
      type: 'trending_offer',
      items: [{ offer_id: '10' }],
    });
    const res = await service.addItem('trending_offer', {
      offer_id: '10',
      custom_title: 'Deal',
    });
    expect(res).toBeDefined();
    expect(model.findOneAndUpdate).toHaveBeenCalledWith(
      { type: 'trending_offer' },
      expect.objectContaining({
        $push: expect.any(Object),
      }),
      { upsert: true, returnDocument: 'after' },
    );
  });

  it('bumps __v on every add so a concurrent reorder save is refused (#5133 L1)', async () => {
    model.findOneAndUpdate.mockResolvedValue({
      type: 'trending_offer',
      items: [{ offer_id: '10' }],
    });
    await service.addItem('trending_offer', { offer_id: '10' });
    expect(model.findOneAndUpdate).toHaveBeenCalledWith(
      { type: 'trending_offer' },
      expect.objectContaining({ $inc: { __v: 1 } }),
      { upsert: true, returnDocument: 'after' },
    );
  });

  it('deletes an item from a section', async () => {
    model.findOneAndUpdate.mockResolvedValue({ type: 'trending', items: [] });
    await service.deleteItem('trending', 'item123');
    expect(model.findOneAndUpdate).toHaveBeenCalledWith(
      { type: 'trending' },
      { $pull: { items: { _id: 'item123' } } },
      { returnDocument: 'after' },
    );
  });

  it('blocks a country team from changing worldwide discover rails', async () => {
    model.findOneAndUpdate.mockClear();
    await expect(
      service.addItem(
        'trending_offer',
        { offer_id: '10' },
        {
          scope: { kind: 'country', countryCodes: ['TH'] },
          countrySet: ['TH'],
        },
      ),
    ).rejects.toMatchObject({
      message: 'Country teams cannot change worldwide brand settings.',
    });
    expect(model.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('addItem > with actor > appends discover_item.added', async () => {
    model.findOneAndUpdate.mockResolvedValue({
      type: 'trending_offer',
      items: [{ _id: 'abc', offer_id: '10', custom_title: 'Deal' }],
    });
    await service.addItem(
      'trending_offer',
      { offer_id: '10', custom_title: 'Deal' },
      undefined,
      { id: 'admin-1', label: 'Ops' },
    );
    expect(adminActivity.append).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'discover_item.added',
        entity_type: 'discover_item',
      }),
    );
  });

  describe('add guards (#5127)', () => {
    it.each([
      'hero_banner',
      'featured_merchant',
      'featured_category',
      'trending_offer',
    ])('still creates the %s section on its first add', async (type) => {
      model.findOneAndUpdate.mockResolvedValue({
        type,
        items: [{ offer_id: '10' }],
      });
      await service.addItem(type, { offer_id: '10' });
      expect(model.findOneAndUpdate).toHaveBeenCalledWith(
        { type },
        expect.any(Object),
        { upsert: true, returnDocument: 'after' },
      );
    });

    it('refuses an unknown section type with a 400 and creates nothing', async () => {
      model.findOneAndUpdate.mockClear();
      await expect(
        service.addItem('made_up', { offer_id: '10' }, undefined, {
          id: 'admin-1',
          label: 'Ops',
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(model.findOneAndUpdate).not.toHaveBeenCalled();
      expect(adminActivity.append).not.toHaveBeenCalled();
    });
  });

  describe('reorderItems guards (#5127)', () => {
    const actor = { id: 'admin-1', label: 'Ops' };
    const makeSection = () => {
      const section: any = {
        _id: 'sec-1',
        __v: 0,
        type: 'trending_offer',
        items: [
          { offer_id: 'a', sort_order: 0 },
          { offer_id: 'b', sort_order: 1 },
          { offer_id: 'c', sort_order: 2 },
        ],
      };
      model.findOne.mockResolvedValue(section);
      return section;
    };

    it('answers 404 for a missing section', async () => {
      model.findOne.mockResolvedValue(null);
      await expect(
        service.reorderItems('trending_offer', ['a'], undefined, actor),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(adminActivity.append).not.toHaveBeenCalled();
    });

    it.each([
      ['a list that leaves an item out', ['a', 'b']],
      ['a repeated id', ['a', 'a', 'b', 'c']],
      ['a repeated id that keeps the length', ['a', 'a', 'c']],
      ['an id that is not in the section', ['a', 'b', 'z']],
      ['an extra id', ['a', 'b', 'c', 'd']],
    ])('answers 400 for %s and saves nothing', async (_name, order) => {
      const section = makeSection();
      await expect(
        service.reorderItems('trending_offer', order, undefined, actor),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(model.updateOne).not.toHaveBeenCalled();
      expect(section.items).toHaveLength(3);
      expect(adminActivity.append).not.toHaveBeenCalled();
    });

    it('accepts the same offer_id twice when the section holds it twice (#5133 L4a)', async () => {
      const section: any = {
        _id: 'sec-1',
        __v: 0,
        type: 'trending_offer',
        items: [
          { offer_id: 'a', custom_title: 'first', sort_order: 0 },
          { offer_id: 'a', custom_title: 'second', sort_order: 1 },
          { offer_id: 'b', custom_title: 'only', sort_order: 2 },
        ],
      };
      model.findOne.mockResolvedValue(section);
      await expect(
        service.reorderItems(
          'trending_offer',
          ['b', 'a', 'a'],
          undefined,
          actor,
        ),
      ).resolves.toEqual({ success: true });
      expect(model.updateOne).toHaveBeenCalledWith(
        { _id: 'sec-1', __v: 0 },
        {
          $set: {
            items: [
              { offer_id: 'b', custom_title: 'only', sort_order: 0 },
              { offer_id: 'a', custom_title: 'first', sort_order: 1 },
              { offer_id: 'a', custom_title: 'second', sort_order: 2 },
            ],
          },
          $inc: { __v: 1 },
        },
        { runValidators: true },
      );
      await expect(
        service.reorderItems('trending_offer', ['b', 'a'], undefined, actor),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('answers 409 when the section changed between the read and the save (#5133 L1)', async () => {
      makeSection();
      model.updateOne.mockResolvedValue({ matchedCount: 0 });
      await expect(
        service.reorderItems(
          'trending_offer',
          ['c', 'a', 'b'],
          undefined,
          actor,
        ),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(adminActivity.append).not.toHaveBeenCalled();
    });

    it('lets any other save failure through unchanged', async () => {
      makeSection();
      model.updateOne.mockRejectedValue(new Error('boom'));
      await expect(
        service.reorderItems(
          'trending_offer',
          ['c', 'a', 'b'],
          undefined,
          actor,
        ),
      ).rejects.toThrow('boom');
    });

    it('saves a full permutation and logs exactly one event', async () => {
      makeSection();
      await expect(
        service.reorderItems(
          'trending_offer',
          ['c', 'a', 'b'],
          undefined,
          actor,
        ),
      ).resolves.toEqual({ success: true });
      expect(model.updateOne).toHaveBeenCalledTimes(1);
      expect(model.updateOne).toHaveBeenCalledWith(
        { _id: 'sec-1', __v: 0 },
        {
          $set: {
            items: [
              { offer_id: 'c', sort_order: 0 },
              { offer_id: 'a', sort_order: 1 },
              { offer_id: 'b', sort_order: 2 },
            ],
          },
          $inc: { __v: 1 },
        },
        { runValidators: true },
      );
      expect(adminActivity.append).toHaveBeenCalledTimes(1);
      expect(adminActivity.append).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'discover_item.reordered' }),
      );
    });
  });
});

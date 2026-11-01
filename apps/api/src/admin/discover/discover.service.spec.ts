import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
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
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        DiscoverService,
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
      type: 'trending',
      items: [{ offer_id: '10' }],
    });
    const res = await service.addItem('trending', {
      offer_id: '10',
      custom_title: 'Deal',
    });
    expect(res).toBeDefined();
    expect(model.findOneAndUpdate).toHaveBeenCalledWith(
      { type: 'trending' },
      expect.objectContaining({
        $push: expect.any(Object),
      }),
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
        'trending',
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
      type: 'trending',
      items: [{ _id: 'abc', offer_id: '10', custom_title: 'Deal' }],
    });
    await service.addItem(
      'trending',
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
});

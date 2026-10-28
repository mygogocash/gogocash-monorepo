import { ShopLinksMemberController } from './shop-links-member.controller';

describe('ShopLinksMemberController.list (#2835)', () => {
  it('passes source, offer_id and merchant_id to the service under their own names', async () => {
    const liveShopsFor = jest.fn().mockResolvedValue({ shops: [] });
    const controller = new ShopLinksMemberController({
      liveShopsFor,
    } as never);

    await controller.list('involve', 5031, 103877);

    expect(liveShopsFor).toHaveBeenCalledWith({
      source: 'involve',
      offer_id: 5031,
      merchant_id: 103877,
    });
  });
});

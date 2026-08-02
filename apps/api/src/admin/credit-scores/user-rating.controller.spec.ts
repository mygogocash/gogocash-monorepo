import { Test, TestingModule } from '@nestjs/testing';
import { UserRatingController } from './user-rating.controller';
import { CreditScoresService } from './credit-scores.service';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';

describe('UserRatingController', () => {
  let controller: UserRatingController;
  let creditScoresService: { getOrRefreshCustomerRating: jest.Mock };

  beforeEach(async () => {
    creditScoresService = {
      getOrRefreshCustomerRating: jest.fn().mockResolvedValue({
        score: 160,
        tier: 'Bronze',
        max_score: 1000,
      }),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [UserRatingController],
      providers: [
        { provide: CreditScoresService, useValue: creditScoresService },
      ],
    })
      .overrideGuard(FirebaseAuthGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(TermsAcceptanceGuard)
      .useValue({ canActivate: () => true })
      .compile();

    controller = module.get(UserRatingController);
  });

  it('GET rating > given authenticated user > delegates to getOrRefreshCustomerRating', async () => {
    const req = { user: { sub: '507f1f77bcf86cd799439011' } } as any;
    const result = await controller.getRating(req);
    expect(creditScoresService.getOrRefreshCustomerRating).toHaveBeenCalledWith(
      '507f1f77bcf86cd799439011',
    );
    expect(result).toEqual(
      expect.objectContaining({ score: 160, tier: 'Bronze' }),
    );
  });
});

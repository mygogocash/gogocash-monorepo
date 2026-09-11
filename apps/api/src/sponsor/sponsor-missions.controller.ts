import { Controller, Get } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';

import { SponsorService } from './sponsor.service';

/**
 * Public Quest-board SponsoredMission feed (#2465).
 *
 * Unguarded on purpose: the Quest board renders for guests, and the payload
 * is marketing creative + `/go/{code}` only — no destination_url, no PII.
 * Draft/paused/ended never appear. Shopper taps hop through CustomerSponsorGoScreen.
 * Partner SaaS ingest is SponsorPartnerEventsController (`POST /v1/partner/events`).
 */
@ApiTags('Sponsors (public)')
@Controller('sponsor/missions')
export class SponsorMissionsController {
  constructor(private readonly sponsors: SponsorService) {}

  @Get('live')
  @ApiOperation({
    summary:
      'Live Quest-board Sponsored missions with active /go codes (badge-gated).',
  })
  @ApiOkResponse({
    schema: {
      example: {
        missions: [
          {
            id: '66f0…',
            title_th: 'ช้อปแล้วได้แต้มคูณ',
            title_en: 'Shop for bonus points',
            cta_label_th: 'ไปช้อป',
            creative_url: 'https://cdn.example/creative.webp',
            multiplier: 2,
            link_code: 'abc123',
            placement: 'quest_board',
          },
        ],
      },
    },
  })
  async listLive() {
    const missions = await this.sponsors.listLiveBoardMissions();
    return { missions };
  }
}

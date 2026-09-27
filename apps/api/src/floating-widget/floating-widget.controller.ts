import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { FloatingWidgetResponse } from '@gogocash/contracts';

import { RateLimit } from 'src/auth/rate-limit.decorator';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';

import { FloatingWidgetQueryDto } from './dto/floating-widget.dto';
import { FloatingWidgetService } from './floating-widget.service';

/**
 * PUBLIC v2 Home floating widget read. Deliberately not auth-guarded: guests
 * see v2 Home too. Rate-limited per client, query allow-listed by the DTO, and
 * only a widget inside its window is returned, so a scheduled one is not
 * readable early. `FLOATING_WIDGET_ENABLED` off answers `{ widget: null }`.
 */
@ApiTags('Floating Widget')
@Controller('floating-widget')
export class FloatingWidgetController {
  constructor(private readonly service: FloatingWidgetService) {}

  @Get()
  @UseGuards(RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 60 })
  @ApiOperation({
    summary:
      'The single live floating widget for the market (highest priority), or null.',
  })
  @ApiOkResponse({
    schema: {
      example: {
        widget: {
          id: 'fw-songkran',
          label: 'Songkran quest',
          imageUrl: 'https://media.gogocash.co/floating-widget/bubble.webp',
          animatedImageUrl: null,
          motion: 'bob',
          link: { kind: 'app', destination: 'quest' },
          endsAt: '2026-10-07T17:00:00.000Z',
        },
      },
    },
  })
  getActive(
    @Query() query: FloatingWidgetQueryDto,
  ): Promise<FloatingWidgetResponse> {
    return this.service.getActive(query.country);
  }
}

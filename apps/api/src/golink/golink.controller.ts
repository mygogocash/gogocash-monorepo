import { Body, Controller, Post, UseGuards } from '@nestjs/common';
import {
  ApiBody,
  ApiProperty,
  ApiPropertyOptional,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { IsBoolean, IsOptional, IsUrl, Matches } from 'class-validator';
import { RateLimit } from 'src/auth/rate-limit.decorator';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import type { GoLinkOpenGraphPreview } from 'src/golink/golink-preview.util';
import { GolinkPreviewService } from './golink-preview.service';
import {
  GolinkResolveService,
  type GoLinkDecision,
} from './golink-resolve.service';

class GolinkPreviewDto {
  @ApiProperty({ example: 'https://s.shopee.co.th/1qaOl0dAf5' })
  @IsUrl({ require_protocol: true, protocols: ['http', 'https'] })
  url!: string;

  /**
   * #2587 slice 1 — opt in to the server's brand/offer decision. Omitted or
   * false keeps the original Open Graph-only response byte for byte.
   */
  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  resolve?: boolean;

  /** Catalog market (ISO-2) the decision is scoped to. Only read with `resolve`. */
  @ApiPropertyOptional({ example: 'TH' })
  @IsOptional()
  @Matches(/^[A-Za-z]{2}$/)
  country?: string;
}

export type GolinkPreviewResponse = GoLinkOpenGraphPreview & {
  /** Present only when `resolve: true`; null when the decision failed. */
  decision?: GoLinkDecision | null;
};

@ApiTags('golink')
@Controller('golink')
export class GolinkController {
  constructor(
    private readonly previewService: GolinkPreviewService,
    private readonly resolveService: GolinkResolveService,
  ) {}

  @Post('preview')
  @UseGuards(RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 30 })
  @ApiBody({ type: GolinkPreviewDto })
  @ApiResponse({
    status: 201,
    description:
      'Open Graph preview for a marketplace URL; with `resolve: true`, also the server brand/offer decision',
  })
  async preview(
    @Body() body: GolinkPreviewDto,
  ): Promise<GolinkPreviewResponse> {
    if (body.resolve !== true) {
      return this.previewService.preview(body.url);
    }
    // One walk serves both: the decision awaits it only for a short link.
    const previewPromise = this.previewService.preview(body.url);
    const decision = await this.resolveService.resolve(body.url, {
      country: body.country,
      preview: previewPromise,
    });
    return { ...(await previewPromise), decision };
  }
}

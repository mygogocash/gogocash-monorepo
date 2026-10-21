import { Body, Controller, Post, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiProperty,
  ApiPropertyOptional,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import {
  IsBoolean,
  IsOptional,
  IsUrl,
  Matches,
  MaxLength,
} from 'class-validator';
import { RateLimit } from 'src/auth/rate-limit.decorator';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import type { GoLinkOpenGraphPreview } from 'src/golink/golink-preview.util';
import { TermsAccess } from 'src/legal-documents/terms-access.decorator';
import { GoLinkPreviewSignInGuard } from './golink-preview-sign-in.guard';
import { GolinkPreviewService } from './golink-preview.service';
import {
  GolinkResolveService,
  type GoLinkDecision,
} from './golink-resolve.service';

/** Longest pasted link the route accepts. Real shop links are far shorter. */
export const GOLINK_PREVIEW_MAX_URL_LENGTH = 2048;

class GolinkPreviewDto {
  /**
   * The member's pasted link. #2587: bounded in length, and a link carrying
   * credentials (`user:pass@`) is refused outright. Neither the preview walk
   * nor the resolver would use one, and it has no business in a shop link.
   */
  @ApiProperty({
    example: 'https://s.shopee.co.th/1qaOl0dAf5',
    maxLength: GOLINK_PREVIEW_MAX_URL_LENGTH,
  })
  @MaxLength(GOLINK_PREVIEW_MAX_URL_LENGTH)
  @IsUrl({
    require_protocol: true,
    protocols: ['http', 'https'],
    disallow_auth: true,
  })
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

  /**
   * #2587 — founder decision 2026-10-03: paste-to-resolve requires sign-in.
   * Enforced only while GOLINK_PREVIEW_REQUIRE_SIGNIN is the literal `1`:
   * GoLinkPreviewSignInGuard then runs the house member guards in the house
   * order (FirebaseAuthGuard, then TermsAcceptanceGuard), before the rate
   * limit. Unset, the route stays public exactly as before, because installed
   * native builds send no token until the app update is adopted. The Terms
   * access is `essential` because resolving a paste writes nothing; the mint
   * it leads to stays `current_required` on InvolveController.
   */
  @Post('preview')
  @UseGuards(GoLinkPreviewSignInGuard, RateLimitGuard)
  @TermsAccess('essential')
  @RateLimit({ windowMs: 60_000, max: 30 })
  @ApiBearerAuth()
  @ApiBody({ type: GolinkPreviewDto })
  @ApiResponse({
    status: 201,
    description:
      'Open Graph preview for a marketplace URL; with `resolve: true`, also the server brand/offer decision',
  })
  @ApiResponse({
    status: 401,
    description:
      'Sign-in required (only while GOLINK_PREVIEW_REQUIRE_SIGNIN=1)',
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

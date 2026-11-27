import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Types } from 'mongoose';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { ALLOWED_POLICY_LOCALES } from './schemas/policy.schema';
import { PolicyContentDto, UpsertPolicyDto } from './dto/upsert-policy.dto';
import { PolicyPort, type PolicyWrite } from './policy.port';

/**
 * Per-locale text size cap. Mirrors the Admin's existing STORED_MAX_LENGTH
 * (50_000 chars per locale) so the database can never receive payloads
 * larger than the editor allows.
 */
const MAX_TRANSLATION_LENGTH = 50_000;

/**
 * Category policies (#6462 Part 11: the reads and writes go through
 * `PolicyPort`; the service holds no model). A category is active when its
 * `lifecycle_status` is `'active'` or absent (the port's filter).
 */
@Injectable()
export class PolicyService {
  private readonly allowedLocales = new Set<string>(ALLOWED_POLICY_LOCALES);

  constructor(private readonly port: PolicyPort) {}

  /** Public read — fetch a category's policy for customer-side rendering.
   *  Returns null when no policy has been authored yet (the customer-side
   *  reader treats null as "section hidden"). */
  async findByCategory(categoryId: string) {
    if (!Types.ObjectId.isValid(categoryId)) {
      throw new BadRequestException('Invalid category id');
    }
    const activeCategory = await this.port.activeCategoryExists(
      categoryId,
      null,
    );
    if (!activeCategory) return null;
    return this.port.categoryPolicy(categoryId);
  }

  /** Public read — list all policies. Used by the Admin index view to show
   *  which categories have policies authored. Plain documents only — no
   *  joins; the Admin already has Category metadata locally. */
  async list() {
    return this.port.activeCategoryPolicies();
  }

  /** Admin write — upsert (create-or-replace) the policy for a category.
   *
   *  Validation order (fail fast on cheapest checks):
   *  1. category_id refers to a real Category (404 if not)
   *  2. a first policy write includes terms; clear flags do not conflict
   *  3. banner.translations / terms.translations only use allow-listed locales
   *  4. each provided block has at least one non-empty translation
   *  5. each translation is within MAX_TRANSLATION_LENGTH
   *
   *  `tx` is the transaction of the category's revision fence
   *  (`withPolicyContentMutationWithTx`), or `null` before activation: every
   *  read and the write go through it. */
  async upsert(dto: UpsertPolicyDto, tx: TransactionToken | null) {
    const categoryId = dto.category_id;
    const categoryExists = await this.port.activeCategoryExists(categoryId, tx);
    if (!categoryExists) {
      throw new NotFoundException('Category not found');
    }

    if (dto.terms && dto.clear_terms) {
      throw new BadRequestException(
        'terms and clear_terms cannot be sent together',
      );
    }
    if (dto.banner && dto.clear_banner) {
      throw new BadRequestException(
        'banner and clear_banner cannot be sent together',
      );
    }

    const existingPolicy = await this.port.policyExists(categoryId, tx);
    if (!existingPolicy && (!dto.terms || dto.clear_terms)) {
      throw new BadRequestException(
        'Terms & conditions are required for a new policy.',
      );
    }

    if (dto.banner) this.validateContent(dto.banner, 'banner');
    if (dto.terms) this.validateContent(dto.terms, 'terms');

    const write: PolicyWrite = { insert: !existingPolicy };
    if (dto.banner) write.banner = this.normaliseContent(dto.banner);
    if (dto.terms) write.terms = this.normaliseContent(dto.terms);
    if (dto.clear_banner) write.clearBanner = true;
    if (dto.clear_terms) write.clearTerms = true;

    return this.port.writePolicy(categoryId, write, tx);
  }

  /** Admin write — delete a policy entirely. Idempotent. */
  async remove(categoryId: string) {
    if (!Types.ObjectId.isValid(categoryId)) {
      throw new BadRequestException('Invalid category id');
    }
    return { deleted: await this.port.deletePolicy(categoryId) };
  }

  private validateContent(content: PolicyContentDto, label: string) {
    // Locale allow-list (primary_locale is enforced via class-validator
    // already; translation keys are not).
    for (const locale of Object.keys(content.translations ?? {})) {
      if (!this.allowedLocales.has(locale)) {
        throw new BadRequestException(
          `${label}.translations contains unsupported locale "${locale}". Allowed: ${[...this.allowedLocales].join(', ')}`,
        );
      }
    }
    if (
      content.additional_terms &&
      Object.keys(content.additional_terms).some(
        (l) => !this.allowedLocales.has(l),
      )
    ) {
      throw new BadRequestException(
        `${label}.additional_terms contains an unsupported locale`,
      );
    }

    // D4: at least one non-empty translation.
    const hasAny = Object.values(content.translations ?? {}).some(
      (v) => typeof v === 'string' && v.trim().length > 0,
    );
    if (!hasAny) {
      throw new BadRequestException(
        `${label} requires at least one non-empty translation`,
      );
    }

    // Length cap.
    for (const [locale, text] of Object.entries(content.translations ?? {})) {
      if (typeof text === 'string' && text.length > MAX_TRANSLATION_LENGTH) {
        throw new BadRequestException(
          `${label}.translations.${locale} exceeds ${MAX_TRANSLATION_LENGTH} characters`,
        );
      }
    }

    // primary_locale should appear in translations OR be addable later.
    // Not strictly required (admin might add primary text in a follow-up
    // save), but warn-shape: silently allowed for now.
  }

  /** Drop empty-string translations so the document doesn't carry
   *  meaningless keys; these would otherwise complicate the customer-side
   *  fallback chain. */
  private normaliseContent(content: PolicyContentDto): PolicyContentDto {
    const cleaned: PolicyContentDto = {
      primary_locale: content.primary_locale,
      translations: {},
      content_source: content.content_source,
      template_id: content.template_id,
      additional_terms: content.additional_terms
        ? { ...content.additional_terms }
        : undefined,
    };
    for (const [k, v] of Object.entries(content.translations ?? {})) {
      if (typeof v === 'string' && v.trim().length > 0) {
        cleaned.translations[k] = v;
      }
    }
    return cleaned;
  }
}

import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  CreateLegalDocumentDto,
  CreateNextLegalDraftDto,
} from './legal-document.dto';

describe('legal document DTO bounds', () => {
  it('rejects oversized versions and navigation order', async () => {
    const dto = plainToInstance(CreateLegalDocumentDto, {
      slug: 'terms-of-service',
      type: 'terms_of_service',
      title: 'Terms / ข้อกำหนด',
      version: '1'.repeat(33),
      effectiveAt: '2026-08-02T00:00:00.000Z',
      markdown: '# Terms ข้อกำหนด',
      navigation: {
        profile: true,
        footer: true,
        labelEn: 'Terms',
        labelTh: 'ข้อกำหนด',
        order: 10001,
      },
    });
    const errors = await validate(dto);
    expect(errors.map((error) => error.property)).toEqual(
      expect.arrayContaining(['version', 'navigation']),
    );
  });

  it('rejects oversized next-version input', async () => {
    const dto = plainToInstance(CreateNextLegalDraftDto, {
      version: '1'.repeat(33),
      effectiveAt: '2026-08-02T00:00:00.000Z',
    });
    expect((await validate(dto)).map((error) => error.property)).toContain(
      'version',
    );
  });
});

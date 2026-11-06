import {
  ADMIN_V2_INBOX_NOTE_MAX_LENGTH,
  ADMIN_V2_INBOX_NOTE_MESSAGE,
  ADMIN_V2_INBOX_SAVED_REPLY_BODY_MAX_LENGTH,
  ADMIN_V2_INBOX_SAVED_REPLY_MESSAGE,
  ADMIN_V2_INBOX_SAVED_REPLY_TITLE_MAX_LENGTH,
  type AdminV2InboxNoteRequest,
  type AdminV2InboxSavedReplyRequest,
} from '@gogocash/contracts';
import { Transform } from 'class-transformer';
import { Length, ValidateIf } from 'class-validator';

/**
 * #4273 slice 2 (BE-08, page 12): the bodies of the notes and saved-reply
 * writes. Each text is trimmed first, then held to its limits by one rule
 * with the contract's words, so a missing, blank, non-text or over-long value
 * answers 400 with those words once. The route pipe refuses any other key.
 */

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

/** `POST /admin/customer-inbox/members/:userId/notes`. */
export class AddSupportMemberNoteDto implements AdminV2InboxNoteRequest {
  @Transform(trim)
  @Length(1, ADMIN_V2_INBOX_NOTE_MAX_LENGTH, {
    message: ADMIN_V2_INBOX_NOTE_MESSAGE,
  })
  text!: string;
}

function titleFits(title: unknown): boolean {
  return (
    typeof title === 'string' &&
    title.length >= 1 &&
    title.length <= ADMIN_V2_INBOX_SAVED_REPLY_TITLE_MAX_LENGTH
  );
}

/**
 * `POST /admin/customer-inbox/saved-replies` and `PUT .../saved-replies/:id`.
 * The title and the words share one message, so the words are checked only
 * once the title fits: a reply wrong in both answers that message once.
 */
export class SupportSavedReplyDto implements AdminV2InboxSavedReplyRequest {
  @Transform(trim)
  @Length(1, ADMIN_V2_INBOX_SAVED_REPLY_TITLE_MAX_LENGTH, {
    message: ADMIN_V2_INBOX_SAVED_REPLY_MESSAGE,
  })
  title!: string;

  @ValidateIf((dto: SupportSavedReplyDto) => titleFits(dto.title))
  @Transform(trim)
  @Length(1, ADMIN_V2_INBOX_SAVED_REPLY_BODY_MAX_LENGTH, {
    message: ADMIN_V2_INBOX_SAVED_REPLY_MESSAGE,
  })
  body!: string;
}

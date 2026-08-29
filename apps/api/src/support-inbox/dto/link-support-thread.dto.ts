import { IsMongoId } from 'class-validator';

export class LinkSupportThreadDto {
  @IsMongoId()
  userId: string;
}

import { ArrayNotEmpty, IsArray, IsString } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

/**
 * #4216 — `PUT /admin/category-order` body. Pipe words match the contract:
 * IsString(each) → ArrayNotEmpty → IsArray.
 */
export class SaveCategoryOrderDto {
  @ApiProperty({ type: [String] })
  @IsArray()
  @ArrayNotEmpty()
  @IsString({ each: true })
  order: string[];
}

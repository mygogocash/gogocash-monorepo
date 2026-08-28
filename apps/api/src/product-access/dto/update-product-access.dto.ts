import { IsIn, IsString } from 'class-validator';

import {
  PRODUCT_ACCESS_MODES,
  type ProductAccessMode,
} from '../can-use-product';

export class UpdateProductAccessModeDto {
  @IsString()
  @IsIn(PRODUCT_ACCESS_MODES)
  mode!: ProductAccessMode;
}

export class AddProductAccessGrantDto {
  @IsString()
  user_id!: string;
}

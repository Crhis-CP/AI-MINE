import { z } from "zod";
import { MINING_CATEGORY_KEYS } from "./mining-category-keys.ts";

export * from "./mining-category-keys.ts";

export const MiningCategoryKeySchema = z.enum(MINING_CATEGORY_KEYS);
export const MiningCategorySchema = MiningCategoryKeySchema.nullable();

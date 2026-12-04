import { UpdateStudioDto as UpdateStudioContract } from '@hlopushka/shared';

import { CreateStudioDto } from './create-studio.dto';

/** Тело переименования студии (data-model.md → `Studio.name`). */
export class UpdateStudioDto extends CreateStudioDto implements UpdateStudioContract {}

import { IsNotEmpty, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';

/** Query-параметры удаления всех вложений загруженной папки целиком. */
export class DeleteFolderAttachmentsQueryDto {
  @IsString()
  @IsNotEmpty({ message: 'Укажите название папки' })
  @MaxLength(255)
  public folderName!: string;

  @IsOptional()
  @IsUUID('4')
  public taskId?: string;

  @IsOptional()
  @IsUUID('4')
  public inboxItemId?: string;
}

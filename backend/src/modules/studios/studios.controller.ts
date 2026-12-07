import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Patch, Post } from '@nestjs/common';

import { ProjectAction, StudioDto, StudioMemberDto, StudioRole, StudioSummaryDto } from '@hlopushka/shared';

import { ErrorCodes } from '@/core/exceptions';

import { AuthenticatedUser, CurrentUser } from '@/common/decorators/current-user.decorator';
import { CurrentStudioMembership, StudioAccess } from '@/common/decorators/studio-access.decorator';
import { StudioMembership } from '@/common/guards/studio-access.interface';
import { UuidPipe } from '@/common/pipes/uuid.pipe';

import { AddStudioMemberDto } from './dto/add-studio-member.dto';
import { CreateStudioDto } from './dto/create-studio.dto';
import { UpdateStudioMemberRoleDto } from './dto/update-studio-member-role.dto';
import { UpdateStudioDto } from './dto/update-studio.dto';
import { StudioMemberDetails } from './studios.repository';
import { StudiosService } from './studios.service';

/** `:userId` в маршрутах сотрудников: не UUID — значит, такого сотрудника нет. */
const MEMBER_ID = new UuidPipe('Сотрудник не найден', ErrorCodes.MEMBER_NOT_FOUND);

const toMemberDto = ({ member, user }: StudioMemberDetails): StudioMemberDto => member.toDto(user);

/** HTTP-эндпоинты студий и их сотрудников (contracts/rest-api.md → Studios, Studio members). */
@Controller('studios')
export class StudiosController {
  constructor(private readonly studios: StudiosService) {}

  @Get()
  public async list(@CurrentUser() user: AuthenticatedUser): Promise<StudioSummaryDto[]> {
    const summaries = await this.studios.listForUser(user.id);
    return summaries.map((s) => ({ ...s.studio.toDto(s.myRole), membersCount: s.membersCount, projectsCount: s.projectsCount }));
  }

  @Post()
  public async create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateStudioDto): Promise<StudioDto> {
    return (await this.studios.create(user.id, dto.name)).toDto(StudioRole.HEAD);
  }

  @Get(':studioId')
  @StudioAccess(ProjectAction.VIEW)
  public async get(@Param('studioId') studioId: string, @CurrentStudioMembership() membership: StudioMembership): Promise<StudioDto> {
    return (await this.studios.getById(studioId)).toDto(membership.role);
  }

  @Patch(':studioId')
  @StudioAccess(ProjectAction.MANAGE)
  public async rename(
    @Param('studioId') studioId: string,
    @Body() dto: UpdateStudioDto,
    @CurrentStudioMembership() membership: StudioMembership,
  ): Promise<StudioDto> {
    return (await this.studios.rename(studioId, dto.name)).toDto(membership.role);
  }

  @Get(':studioId/members')
  @StudioAccess(ProjectAction.VIEW)
  public async listMembers(@Param('studioId') studioId: string): Promise<StudioMemberDto[]> {
    return (await this.studios.listMembers(studioId)).map(toMemberDto);
  }

  @Post(':studioId/members')
  @StudioAccess(ProjectAction.MANAGE)
  public async addMember(@Param('studioId') studioId: string, @Body() dto: AddStudioMemberDto): Promise<StudioMemberDto> {
    return toMemberDto(await this.studios.addMember(studioId, dto));
  }

  @Patch(':studioId/members/:userId')
  @StudioAccess(ProjectAction.MANAGE)
  public async changeMemberRole(
    @Param('studioId') studioId: string,
    @Param('userId', MEMBER_ID) userId: string,
    @Body() dto: UpdateStudioMemberRoleDto,
    @CurrentUser() actor: AuthenticatedUser,
  ): Promise<StudioMemberDto> {
    return toMemberDto(await this.studios.changeMemberRole(studioId, userId, dto.role, actor.id));
  }

  @Delete(':studioId/members/:userId')
  @StudioAccess(ProjectAction.MANAGE)
  @HttpCode(HttpStatus.NO_CONTENT)
  public async removeMember(
    @Param('studioId') studioId: string,
    @Param('userId', MEMBER_ID) userId: string,
    @CurrentUser() actor: AuthenticatedUser,
  ): Promise<void> {
    await this.studios.removeMember(studioId, userId, actor.id);
  }
}

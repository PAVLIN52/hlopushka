import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Patch, Post } from '@nestjs/common';

import { ProjectAction, ProjectDetailsDto, ProjectMemberDto, ProjectSummaryDto } from '@hlopushka/shared';

import { ErrorCodes } from '@/core/exceptions';

import { AuthenticatedUser, CurrentUser } from '@/common/decorators/current-user.decorator';
import { CurrentMembership, ProjectAccess } from '@/common/decorators/project-access.decorator';
import { CurrentStudioMembership, StudioAccess } from '@/common/decorators/studio-access.decorator';
import { ProjectMembership } from '@/common/guards/project-access.interface';
import { StudioMembership } from '@/common/guards/studio-access.interface';
import { UuidPipe } from '@/common/pipes/uuid.pipe';

import { AddProjectMemberDto } from './dto/add-project-member.dto';
import { CreateProjectDto } from './dto/create-project.dto';
import { UpdateProjectDto } from './dto/update-project.dto';
import { MemberDetails } from './projects.repository';
import { ProjectsService } from './projects.service';

/** `:userId` в маршрутах участников: не UUID — значит, такого участника нет. */
const MEMBER_ID = new UuidPipe('Участник не найден', ErrorCodes.MEMBER_NOT_FOUND);

const toMemberDto = ({ member, user }: MemberDetails): ProjectMemberDto => member.toDto(user);

/** Проекты внутри студии (contracts/rest-api.md → Projects). */
@Controller('studios/:studioId/projects')
export class StudioProjectsController {
  constructor(private readonly projects: ProjectsService) {}

  @Get()
  @StudioAccess(ProjectAction.VIEW)
  public async list(@CurrentStudioMembership() membership: StudioMembership): Promise<ProjectSummaryDto[]> {
    const summaries = await this.projects.listInStudio(membership);
    return summaries.map((s) => ({ ...s.project.toDetailsDto(membership.role), membersCount: s.membersCount }));
  }

  @Post()
  @StudioAccess(ProjectAction.MANAGE)
  public async create(
    @Param('studioId') studioId: string,
    @CurrentUser() user: AuthenticatedUser,
    @CurrentStudioMembership() membership: StudioMembership,
    @Body() dto: CreateProjectDto,
  ): Promise<ProjectDetailsDto> {
    return (await this.projects.create(studioId, user.id, dto)).toDetailsDto(membership.role);
  }
}

/** Проект и его участники (contracts/rest-api.md → Projects, Project members). */
@Controller('projects')
export class ProjectsController {
  constructor(private readonly projects: ProjectsService) {}

  @Get(':id')
  @ProjectAccess(ProjectAction.VIEW)
  public async get(@Param('id') id: string, @CurrentMembership() membership: ProjectMembership): Promise<ProjectDetailsDto> {
    return (await this.projects.getById(id)).toDetailsDto(membership.role);
  }

  @Patch(':id')
  @ProjectAccess(ProjectAction.MANAGE)
  public async update(
    @Param('id') id: string,
    @Body() dto: UpdateProjectDto,
    @CurrentMembership() membership: ProjectMembership,
  ): Promise<ProjectDetailsDto> {
    return (await this.projects.update(id, dto)).toDetailsDto(membership.role);
  }

  @Get(':id/members')
  @ProjectAccess(ProjectAction.VIEW)
  public async listMembers(@Param('id') id: string): Promise<ProjectMemberDto[]> {
    return (await this.projects.listMembers(id)).map(toMemberDto);
  }

  @Post(':id/members')
  @ProjectAccess(ProjectAction.MANAGE)
  public async addMember(
    @Param('id') id: string,
    @Body() dto: AddProjectMemberDto,
    @CurrentUser() actor: AuthenticatedUser,
  ): Promise<ProjectMemberDto> {
    return toMemberDto(await this.projects.addMember(id, dto.userId, actor.id));
  }

  @Delete(':id/members/:userId')
  @ProjectAccess(ProjectAction.MANAGE)
  @HttpCode(HttpStatus.NO_CONTENT)
  public async removeMember(
    @Param('id') id: string,
    @Param('userId', MEMBER_ID) userId: string,
    @CurrentUser() actor: AuthenticatedUser,
  ): Promise<void> {
    await this.projects.removeMember(id, userId, actor.id);
  }
}

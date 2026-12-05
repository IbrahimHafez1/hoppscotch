import { Team, TeamMember, TeamAccessRole } from './team.model';
import {
  Resolver,
  ResolveField,
  Args,
  Parent,
  Query,
  Mutation,
  Int,
  Subscription,
  ID,
  Context,
} from '@nestjs/graphql';
import { BatchLoader, getContextLoaders } from 'src/common/batch-loader';
import { TeamService } from './team.service';
import { GqlAuthGuard } from '../guards/gql-auth.guard';
import { GqlUser } from '../decorators/gql-user.decorator';
import { UseGuards } from '@nestjs/common';
import { RequiresTeamRole } from './decorators/requires-team-role.decorator';
import { GqlTeamMemberGuard } from './guards/gql-team-member.guard';
import { PubSubService } from '../pubsub/pubsub.service';
import * as E from 'fp-ts/Either';
import * as O from 'fp-ts/Option';
import { throwErr } from 'src/utils';
import { AuthUser } from 'src/types/AuthUser';
import { GqlThrottlerGuard } from 'src/guards/gql-throttler.guard';
import { SkipThrottle } from '@nestjs/throttler';
import { GqlAdminGuard } from 'src/admin/guards/gql-admin.guard';
import { UserService } from 'src/user/user.service';
import { USER_NOT_FOUND } from 'src/errors';

type TeamFieldLoaders = {
  membersFirstPage: BatchLoader<string, TeamMember[]>;
  teamMembers: BatchLoader<string, TeamMember[]>;
  myRole: BatchLoader<
    { teamID: string; userUid: string },
    TeamAccessRole | null,
    string
  >;
  roleCounts: BatchLoader<string, Record<TeamAccessRole, number>>;
};

@UseGuards(GqlThrottlerGuard)
@Resolver(() => Team)
export class TeamResolver {
  private readonly loadersByContext = new WeakMap<object, TeamFieldLoaders>();

  constructor(
    private readonly teamService: TeamService,
    private readonly pubsub: PubSubService,
    private readonly userService: UserService,
  ) {}

  private getLoaders(ctx?: unknown): TeamFieldLoaders {
    return getContextLoaders(this.loadersByContext, ctx, () => ({
      membersFirstPage: new BatchLoader(
        (teamIDs) => this.teamService.getTeamMembersBatch(teamIDs, 10),
        (teamID) => teamID,
        () => [],
      ),
      teamMembers: new BatchLoader(
        (teamIDs) => this.teamService.getTeamMembersBatch(teamIDs),
        (teamID) => teamID,
        () => [],
      ),
      myRole: new BatchLoader(
        (keys) => this.teamService.getRolesOfUserInTeams(keys),
        (key) => `${key.teamID}:${key.userUid}`,
        () => null,
      ),
      roleCounts: new BatchLoader(
        (teamIDs) => this.teamService.getRoleCountsForTeams(teamIDs),
        (teamID) => teamID,
        () => ({
          [TeamAccessRole.OWNER]: 0,
          [TeamAccessRole.EDITOR]: 0,
          [TeamAccessRole.VIEWER]: 0,
        }),
      ),
    }));
  }

  // Field Resolvers
  // TODO: Deprecate this
  @ResolveField(() => [TeamMember], {
    description: 'Returns the list of members of a team',
    complexity: 10,
  })
  members(
    @Parent() team: Team,
    @Args({
      name: 'cursor',
      type: () => ID,
      description:
        'The ID of the last returned team member entry (used for pagination)',
      nullable: true,
    })
    cursor?: string,
    @Context() ctx?: unknown,
  ): Promise<TeamMember[]> {
    if (cursor) {
      return this.teamService.getMembersOfTeam(team.id, cursor);
    }
    return this.getLoaders(ctx).membersFirstPage.load(team.id);
  }

  @ResolveField(() => [TeamMember], {
    description: 'Returns the list of members of a team',
    complexity: 10,
  })
  teamMembers(
    @Parent() team: Team,
    @Context() ctx?: unknown,
  ): Promise<TeamMember[]> {
    return this.getLoaders(ctx).teamMembers.load(team.id);
  }

  @ResolveField(() => TeamAccessRole, {
    description: 'The role of the current user in the team',
    nullable: true,
  })
  @UseGuards(GqlAuthGuard)
  myRole(
    @Parent() team: Team,
    @GqlUser() user: AuthUser,
    @Context() ctx?: unknown,
  ): Promise<TeamAccessRole | null> {
    return this.getLoaders(ctx).myRole.load({
      teamID: team.id,
      userUid: user.uid,
    });
  }

  @ResolveField(() => Int, {
    description: 'The number of users with the OWNER role in the team',
  })
  async ownersCount(
    @Parent() team: Team,
    @Context() ctx?: unknown,
  ): Promise<number> {
    const counts = await this.getLoaders(ctx).roleCounts.load(team.id);
    return counts[TeamAccessRole.OWNER];
  }

  @ResolveField(() => Int, {
    description: 'The number of users with the EDITOR role in the team',
  })
  async editorsCount(
    @Parent() team: Team,
    @Context() ctx?: unknown,
  ): Promise<number> {
    const counts = await this.getLoaders(ctx).roleCounts.load(team.id);
    return counts[TeamAccessRole.EDITOR];
  }

  @ResolveField(() => Int, {
    description: 'The number of users with the VIEWER role in the team',
  })
  async viewersCount(
    @Parent() team: Team,
    @Context() ctx?: unknown,
  ): Promise<number> {
    const counts = await this.getLoaders(ctx).roleCounts.load(team.id);
    return counts[TeamAccessRole.VIEWER];
  }

  // Query
  @Query(() => [Team], {
    description: 'List of teams that the executing user belongs to.',
  })
  @UseGuards(GqlAuthGuard)
  myTeams(
    @GqlUser() user: AuthUser,
    @Args({
      name: 'cursor',
      type: () => ID,
      description:
        'The ID of the last returned team entry (used for pagination)',
      nullable: true,
    })
    cursor?: string,
  ): Promise<Team[]> {
    return this.teamService.getTeamsOfUser(user.uid, cursor ?? null);
  }

  @Query(() => Team, {
    description: 'Returns the detail of the team with the given ID',
    nullable: true,
  })
  @UseGuards(GqlAuthGuard, GqlTeamMemberGuard)
  @RequiresTeamRole(
    TeamAccessRole.VIEWER,
    TeamAccessRole.EDITOR,
    TeamAccessRole.OWNER,
  )
  team(
    @Args({
      name: 'teamID',
      type: () => ID,
      description: 'ID of the team to check',
    })
    teamID: string,
  ): Promise<Team | null> {
    return this.teamService.getTeamWithID(teamID);
  }

  @Query(() => [Team], {
    description: 'Returns the list of teams a user is a member of (admin-only)',
  })
  @UseGuards(GqlAuthGuard, GqlAdminGuard)
  async teamsOfUserByAdmin(
    @Args({
      name: 'userUid',
      type: () => ID,
      description: 'UID of the user to fetch teams for',
    })
    userUid: string,
    @Args({
      name: 'cursor',
      type: () => ID,
      description:
        'The ID of the last returned team entry (used for pagination)',
      nullable: true,
    })
    cursor?: string,
    @Args({
      name: 'take',
      type: () => Int,
      description: 'Number of teams to return per page',
      nullable: true,
      defaultValue: 10,
    })
    take?: number,
  ): Promise<Team[]> {
    const user = await this.userService.findUserById(userUid);
    if (O.isNone(user)) throwErr(USER_NOT_FOUND);
    return this.teamService.getTeamsOfUser(userUid, cursor ?? null, take);
  }

  // Mutation
  @Mutation(() => Team, {
    description: 'Creates a team owned by the executing user',
  })
  @UseGuards(GqlAuthGuard)
  async createTeam(
    @GqlUser() user: AuthUser,
    @Args({ name: 'name', description: 'Displayed name of the team' })
    name: string,
  ): Promise<Team> {
    const team = await this.teamService.createTeam(name, user.uid);
    if (E.isLeft(team)) throwErr(team.left);
    return team.right;
  }

  @Mutation(() => Boolean, {
    description: 'Leaves a team the executing user is a part of',
  })
  @UseGuards(GqlAuthGuard)
  async leaveTeam(
    @GqlUser() user: AuthUser,
    @Args({
      name: 'teamID',
      description: 'ID of the Team to leave',
      type: () => ID,
    })
    teamID: string,
  ): Promise<boolean> {
    const isUserLeft = await this.teamService.leaveTeam(teamID, user.uid);
    if (E.isLeft(isUserLeft)) throwErr(isUserLeft.left);
    return isUserLeft.right;
  }

  @Mutation(() => Boolean, {
    description: 'Removes the team member from the team',
  })
  @UseGuards(GqlAuthGuard, GqlTeamMemberGuard)
  @RequiresTeamRole(TeamAccessRole.OWNER)
  async removeTeamMember(
    @GqlUser() _user: AuthUser,
    @Args({
      name: 'teamID',
      description: 'ID of the Team to remove user from',
      type: () => ID,
    })
    teamID: string,
    @Args({
      name: 'userUid',
      description: 'ID of the user to remove from the given team',
      type: () => ID,
    })
    userUid: string,
  ): Promise<boolean> {
    const isRemoved = await this.teamService.leaveTeam(teamID, userUid);
    if (E.isLeft(isRemoved)) throwErr(isRemoved.left);
    return isRemoved.right;
  }

  @Mutation(() => Team, {
    description: 'Renames a team',
  })
  @UseGuards(GqlAuthGuard, GqlTeamMemberGuard)
  @RequiresTeamRole(TeamAccessRole.OWNER)
  async renameTeam(
    @Args({ name: 'teamID', description: 'ID of the team', type: () => ID })
    teamID: string,
    @Args({ name: 'newName', description: 'The updated name of the team' })
    newName: string,
  ): Promise<Team> {
    const team = await this.teamService.renameTeam(teamID, newName);
    if (E.isLeft(team)) throwErr(team.left);
    return team.right;
  }

  @Mutation(() => Boolean, {
    description: 'Deletes the team',
  })
  @UseGuards(GqlAuthGuard, GqlTeamMemberGuard)
  @RequiresTeamRole(TeamAccessRole.OWNER)
  async deleteTeam(
    @Args({ name: 'teamID', description: 'ID of the team', type: () => ID })
    teamID: string,
  ): Promise<boolean> {
    const isDeleted = await this.teamService.deleteTeam(teamID);
    if (E.isLeft(isDeleted)) throwErr(isDeleted.left);
    return isDeleted.right;
  }

  @Mutation(() => TeamMember, {
    description: 'Update role of a team member the executing user owns',
  })
  @RequiresTeamRole(TeamAccessRole.OWNER)
  @UseGuards(GqlAuthGuard, GqlTeamMemberGuard)
  async updateTeamAccessRole(
    @Args({
      name: 'teamID',
      description: 'ID of the affected team',
      type: () => ID,
    })
    teamID: string,
    @Args({
      name: 'userUid',
      description: 'UID of the affected user',
      type: () => ID,
    })
    userUid: string,
    @Args({
      name: 'newRole',
      description: 'Updated role value',
      type: () => TeamAccessRole,
    })
    newRole: TeamAccessRole,
  ): Promise<TeamMember> {
    const teamMember = await this.teamService.updateTeamAccessRole(
      teamID,
      userUid,
      newRole,
    );
    if (E.isLeft(teamMember)) throwErr(teamMember.left);
    return teamMember.right;
  }

  // Subscriptions
  @Subscription(() => TeamMember, {
    description:
      'Listen to when a new team member being added to the team. The emitted value is the new team member added.',
    resolve: (value) => value,
  })
  @RequiresTeamRole(
    TeamAccessRole.OWNER,
    TeamAccessRole.EDITOR,
    TeamAccessRole.VIEWER,
  )
  @SkipThrottle()
  @UseGuards(GqlAuthGuard, GqlTeamMemberGuard)
  teamMemberAdded(
    @Args({
      name: 'teamID',
      description: 'ID of the team to listen to',
      type: () => ID,
    })
    teamID: string,
  ): AsyncIterator<TeamMember> {
    return this.pubsub.asyncIterator(`team/${teamID}/member_added`);
  }

  @Subscription(() => TeamMember, {
    description:
      'Listen to when a team member status has been updated. The emitted value is the new team member status',
    resolve: (value) => value,
  })
  @RequiresTeamRole(
    TeamAccessRole.OWNER,
    TeamAccessRole.EDITOR,
    TeamAccessRole.VIEWER,
  )
  @SkipThrottle()
  @UseGuards(GqlAuthGuard, GqlTeamMemberGuard)
  teamMemberUpdated(
    @Args({
      name: 'teamID',
      description: 'ID of the team to listen to',
      type: () => ID,
    })
    teamID: string,
  ): AsyncIterator<TeamMember> {
    return this.pubsub.asyncIterator(`team/${teamID}/member_updated`);
  }

  @Subscription(() => ID, {
    description:
      'Listen to when a team member has been removed. The emitted value is the uid of the user removed',
    resolve: (value) => value,
  })
  @RequiresTeamRole(
    TeamAccessRole.OWNER,
    TeamAccessRole.EDITOR,
    TeamAccessRole.VIEWER,
  )
  @SkipThrottle()
  @UseGuards(GqlAuthGuard, GqlTeamMemberGuard)
  teamMemberRemoved(
    @Args({
      name: 'teamID',
      description: 'ID of the team to listen to',
      type: () => ID,
    })
    teamID: string,
  ): AsyncIterator<string> {
    return this.pubsub.asyncIterator(`team/${teamID}/member_removed`);
  }
}

import { mockDeep, mockReset } from 'jest-mock-extended';
import { PrismaService } from 'src/prisma/prisma.service';
import { PubSubService } from 'src/pubsub/pubsub.service';
import { UserService } from 'src/user/user.service';
import { AuthUser } from 'src/types/AuthUser';
import { Team, TeamAccessRole } from './team.model';
import { TeamService } from './team.service';
import { TeamResolver } from './team.resolver';

const mockPrisma = mockDeep<PrismaService>();
const mockUserService = mockDeep<UserService>();
const mockPubSub = mockDeep<PubSubService>();

const teamService = new TeamService(
  mockPrisma as any,
  mockUserService as any,
  mockPubSub as any,
);
const teamResolver = new TeamResolver(
  teamService,
  mockPubSub as any,
  mockUserService as any,
);

beforeEach(() => {
  mockReset(mockPrisma);
  mockReset(mockUserService);
});

const team1: Team = { id: 'team-1', name: 'Team 1' };
const team2: Team = { id: 'team-2', name: 'Team 2' };

const currentTime = new Date();
const authUser: AuthUser = {
  uid: 'user-1',
  email: 'user1@example.com',
  displayName: 'User 1',
  photoURL: null,
  isAdmin: false,
  refreshToken: null,
  lastLoggedOn: currentTime,
  lastActiveOn: currentTime,
  createdOn: currentTime,
  currentGQLSession: {},
  currentRESTSession: {},
};

describe('TeamResolver field batching', () => {
  test('batches ownersCount, editorsCount, and viewersCount across teams into one groupBy query', async () => {
    (mockPrisma.teamMember.groupBy as jest.Mock).mockResolvedValue([
      { teamID: 'team-1', role: TeamAccessRole.OWNER, _count: { _all: 2 } },
      { teamID: 'team-1', role: TeamAccessRole.EDITOR, _count: { _all: 3 } },
      { teamID: 'team-2', role: TeamAccessRole.OWNER, _count: { _all: 1 } },
      { teamID: 'team-2', role: TeamAccessRole.VIEWER, _count: { _all: 4 } },
    ]);

    const ctx = {};
    const results = await Promise.all([
      teamResolver.ownersCount(team1, ctx),
      teamResolver.editorsCount(team1, ctx),
      teamResolver.viewersCount(team1, ctx),
      teamResolver.ownersCount(team2, ctx),
      teamResolver.editorsCount(team2, ctx),
      teamResolver.viewersCount(team2, ctx),
    ]);

    expect(results).toEqual([2, 3, 0, 1, 0, 4]);
    expect(mockPrisma.teamMember.groupBy).toHaveBeenCalledTimes(1);
    expect(mockPrisma.teamMember.count).not.toHaveBeenCalled();
  });

  test('batches myRole across teams in a single request context', async () => {
    mockPrisma.teamMember.findMany.mockResolvedValue([
      {
        id: 'm1',
        teamID: 'team-1',
        userUid: authUser.uid,
        role: TeamAccessRole.OWNER,
      },
    ]);

    const ctx = {};
    const [role1, role2] = await Promise.all([
      teamResolver.myRole(team1, authUser, ctx),
      teamResolver.myRole(team2, authUser, ctx),
    ]);

    expect(role1).toBe(TeamAccessRole.OWNER);
    expect(role2).toBeNull();
    expect(mockPrisma.teamMember.findMany).toHaveBeenCalledTimes(1);
    expect(mockPrisma.teamMember.findUnique).not.toHaveBeenCalled();
  });

  test('batches teamMembers and user lookups across teams', async () => {
    mockPrisma.teamMember.findMany.mockResolvedValue([
      {
        id: 'm1',
        teamID: 'team-1',
        userUid: 'user-1',
        role: TeamAccessRole.OWNER,
      },
      {
        id: 'm2',
        teamID: 'team-2',
        userUid: 'user-2',
        role: TeamAccessRole.EDITOR,
      },
      {
        id: 'm3',
        teamID: 'team-2',
        userUid: 'missing-user',
        role: TeamAccessRole.VIEWER,
      },
    ]);
    mockUserService.findUsersByIds.mockResolvedValue([
      { ...authUser, uid: 'user-1' },
      { ...authUser, uid: 'user-2' },
    ]);

    const ctx = {};
    const [members1, members2] = await Promise.all([
      teamResolver.teamMembers(team1, ctx),
      teamResolver.teamMembers(team2, ctx),
    ]);

    expect(members1).toEqual([
      {
        membershipID: 'm1',
        userUid: 'user-1',
        role: TeamAccessRole.OWNER,
      },
    ]);
    expect(members2).toEqual([
      {
        membershipID: 'm2',
        userUid: 'user-2',
        role: TeamAccessRole.EDITOR,
      },
    ]);
    expect(mockPrisma.teamMember.findMany).toHaveBeenCalledTimes(1);
    expect(mockUserService.findUsersByIds).toHaveBeenCalledTimes(1);
  });

  test('batches members first page when cursor is omitted and falls back when cursor is provided', async () => {
    mockPrisma.teamMember.findMany.mockResolvedValue([
      {
        id: 'm1',
        teamID: 'team-1',
        userUid: 'user-1',
        role: TeamAccessRole.OWNER,
      },
    ]);
    mockUserService.findUsersByIds.mockResolvedValue([
      { ...authUser, uid: 'user-1' },
    ]);

    const ctx = {};
    const [m1, m2] = await Promise.all([
      teamResolver.members(team1, undefined, ctx),
      teamResolver.members(team2, undefined, ctx),
    ]);

    expect(m1).toHaveLength(1);
    expect(m2).toEqual([]);
    expect(mockPrisma.teamMember.findMany).toHaveBeenCalledTimes(1);

    mockPrisma.teamMember.findMany.mockResolvedValue([]);
    await teamResolver.members(team1, 'm1', ctx);
    expect(mockPrisma.teamMember.findMany).toHaveBeenCalledWith({
      take: 10,
      skip: 1,
      cursor: { id: 'm1' },
      where: { teamID: 'team-1' },
    });
  });

  test('does not share loader cache across different request contexts', async () => {
    (mockPrisma.teamMember.groupBy as jest.Mock).mockResolvedValue([
      { teamID: 'team-1', role: TeamAccessRole.OWNER, _count: { _all: 1 } },
    ]);

    await teamResolver.ownersCount(team1, {});
    await teamResolver.ownersCount(team1, {});

    expect(mockPrisma.teamMember.groupBy).toHaveBeenCalledTimes(2);
  });
});

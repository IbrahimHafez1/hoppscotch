import { mockDeep, mockReset } from 'jest-mock-extended';
import { PrismaService } from 'src/prisma/prisma.service';
import { PubSubService } from 'src/pubsub/pubsub.service';
import { TeamService } from 'src/team/team.service';
import { TEAM_INVALID_COLL_ID } from 'src/errors';
import { TeamCollection } from './team-collection.model';
import { TeamCollectionService } from './team-collection.service';
import { TeamCollectionResolver } from './team-collection.resolver';

const mockPrisma = mockDeep<PrismaService>();
const mockPubSub = mockDeep<PubSubService>();
const mockTeamService = mockDeep<TeamService>();

const teamCollectionService = new TeamCollectionService(
  mockPrisma,
  mockPubSub as any,
  mockTeamService,
);
const teamCollectionResolver = new TeamCollectionResolver(
  teamCollectionService,
  mockPubSub as any,
);

beforeEach(() => {
  mockReset(mockPrisma);
});

const now = new Date();
const col1: TeamCollection = {
  id: 'col-1',
  title: 'Col 1',
  parentID: null,
  data: '{}',
};
const col2: TeamCollection = {
  id: 'col-2',
  title: 'Col 2',
  parentID: 'col-1',
  data: '{}',
};

describe('TeamCollectionResolver field batching', () => {
  test('batches team field lookups across collections into one findMany query', async () => {
    (mockPrisma.teamCollection.findMany as jest.Mock).mockResolvedValue([
      { id: 'col-1', team: { id: 'team-1', name: 'Team 1' } },
      { id: 'col-2', team: { id: 'team-2', name: 'Team 2' } },
    ]);

    const ctx = {};
    const [team1, team2] = await Promise.all([
      teamCollectionResolver.team(col1, ctx),
      teamCollectionResolver.team(col2, ctx),
    ]);

    expect(team1).toEqual({ id: 'team-1', name: 'Team 1' });
    expect(team2).toEqual({ id: 'team-2', name: 'Team 2' });
    expect(mockPrisma.teamCollection.findMany).toHaveBeenCalledTimes(1);
    expect(mockPrisma.teamCollection.findUnique).not.toHaveBeenCalled();
  });

  test('throws TEAM_INVALID_COLL_ID when collection is missing in batched team lookup', async () => {
    (mockPrisma.teamCollection.findMany as jest.Mock).mockResolvedValue([]);

    await expect(teamCollectionResolver.team(col1, {})).rejects.toThrow(
      TEAM_INVALID_COLL_ID,
    );
  });

  test('batches parent field lookups across collections into one findMany query', async () => {
    (mockPrisma.teamCollection.findMany as jest.Mock).mockResolvedValue([
      { id: 'col-1', parent: null },
      {
        id: 'col-2',
        parent: {
          id: 'col-1',
          title: 'Col 1',
          parentID: null,
          data: {},
          teamID: 'team-1',
          orderIndex: 1,
          createdOn: now,
          updatedOn: now,
        },
      },
    ]);

    const ctx = {};
    const [parent1, parent2] = await Promise.all([
      teamCollectionResolver.parent(col1, ctx),
      teamCollectionResolver.parent(col2, ctx),
    ]);

    expect(parent1).toBeNull();
    expect(parent2).toEqual({
      id: 'col-1',
      title: 'Col 1',
      parentID: null,
      data: '{}',
    });
    expect(mockPrisma.teamCollection.findMany).toHaveBeenCalledTimes(1);
    expect(mockPrisma.teamCollection.findUnique).not.toHaveBeenCalled();
  });

  test('batches children first page when cursor is omitted and falls back when cursor is provided', async () => {
    (mockPrisma.teamCollection.findMany as jest.Mock).mockResolvedValue([
      {
        id: 'child-1',
        title: 'Child 1',
        parentID: 'col-1',
        data: {},
        teamID: 'team-1',
        orderIndex: 1,
        createdOn: now,
        updatedOn: now,
      },
      {
        id: 'child-2',
        title: 'Child 2',
        parentID: 'col-1',
        data: {},
        teamID: 'team-1',
        orderIndex: 2,
        createdOn: now,
        updatedOn: now,
      },
    ]);

    const ctx = {};
    const [children1, children2] = await Promise.all([
      teamCollectionResolver.children(
        col1,
        { cursor: undefined, take: 1 },
        ctx,
      ),
      teamCollectionResolver.children(
        col2,
        { cursor: undefined, take: 10 },
        ctx,
      ),
    ]);

    expect(children1).toHaveLength(1);
    expect(children1[0].id).toBe('child-1');
    expect(children2).toEqual([]);
    expect(mockPrisma.teamCollection.findMany).toHaveBeenCalledTimes(1);

    (mockPrisma.teamCollection.findMany as jest.Mock).mockResolvedValue([]);
    await teamCollectionResolver.children(
      col1,
      { cursor: 'child-1', take: 5 },
      ctx,
    );
    expect(mockPrisma.teamCollection.findMany).toHaveBeenCalledWith({
      where: { parentID: 'col-1' },
      orderBy: { orderIndex: 'asc' },
      take: 5,
      skip: 1,
      cursor: { id: 'child-1' },
    });
  });
});

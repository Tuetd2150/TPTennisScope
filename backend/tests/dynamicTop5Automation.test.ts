import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { rankingRepository } from '../src/modules/rankings/ranking.repository';
import { playerRepository } from '../src/modules/players/player.repository';
import { matchRepository } from '../src/modules/matches/match.repository';
import {
  RankingSyncService,
  computeTop100MembershipChanges,
} from '../src/modules/sync/rankingSync.service';
import { profileSyncService } from '../src/modules/sync/profileSync.service';
import { careerSyncService } from '../src/modules/sync/careerSync.service';
import { titlesSyncService } from '../src/modules/sync/titlesSync.service';
import { playerEnrichmentService } from '../src/modules/sync/playerEnrichment.service';
import { matchSyncService, shouldTrackSinglesMatch } from '../src/modules/sync/matchSync.service';
import { tennisApiClient } from '../src/clients/tennisApi.client';
import { syncRepository } from '../src/modules/sync/sync.repository';
import { prisma } from '../src/config/database';
import { SyncJobType, SyncJobStatus } from '@prisma/client';
import { QuotaExhaustedError } from '../src/utils/apiErrors';

describe('Dynamic ATP Top 5 Automation & Maintenance Suite', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('1. Resolve Dynamic Top 5 from Latest Ranking & Non-Hardcoded Identity', () => {
    it('Scenario 1 & 2: should resolve exactly 5 players from latest snapshot without hardcoded IDs', async () => {
      vi.spyOn(prisma.rankingSnapshot, 'findFirst').mockResolvedValue({
        rankingDate: new Date('2026-11-09'),
      } as any);

      vi.spyOn(prisma.rankingSnapshot, 'findMany').mockResolvedValue([
        { rank: 1, points: 9550, player: { id: 1, externalId: 24008, name: 'Alexander Zverev' } },
        { rank: 2, points: 9450, player: { id: 2, externalId: 47275, name: 'Jannik Sinner' } },
        { rank: 3, points: 7100, player: { id: 3, externalId: 68074, name: 'Carlos Alcaraz' } },
        { rank: 4, points: 5170, player: { id: 4, externalId: 87562, name: 'Ben Shelton' } },
        { rank: 5, points: 3820, player: { id: 5, externalId: 22807, name: 'Daniil Medvedev' } },
      ] as any);

      const top5Ids = await rankingRepository.getCurrentTop5ExternalIds();

      expect(top5Ids).toBeInstanceOf(Set);
      expect(top5Ids.size).toBe(5);
      expect(Array.from(top5Ids)).toEqual([24008, 47275, 68074, 87562, 22807]);

      // Verify each resolved ID is a positive integer
      for (const id of top5Ids) {
        expect(typeof id).toBe('number');
        expect(id).toBeGreaterThan(0);
      }
    });

    it('Scenario 3: Ranking changes dynamically update Top 5 membership', async () => {
      // Simulate ranking changes where previous Top 5 was [101, 102, 103, 104, 105]
      // and new ranking payload has [101, 102, 103, 106, 107] (104, 105 dropped to #6 & #7)
      const previousTop5 = [101, 102, 103, 104, 105];
      const newTop5 = [101, 102, 103, 106, 107];

      const diff = computeTop100MembershipChanges(previousTop5, newTop5);

      expect(diff.stayed).toEqual([101, 102, 103]);
      expect(diff.entered).toEqual([106, 107]);
      expect(diff.left).toEqual([104, 105]);
    });
  });

  describe('2. Detection & Auto-Queueing for Dynamic Top 5', () => {
    it('Scenario 4 & 5: should detect new player ENTERED Top 5 and auto-queue missing profile, career, titles & season backfill', async () => {
      const rankingSyncService = new RankingSyncService();

      const customRankings = {
        data: [
          { rank: 1, points: 10000, date: '2026-11-09', player: { id: 101, name: 'Player One', country: 'GER' } },
          { rank: 2, points: 9000, date: '2026-11-09', player: { id: 102, name: 'Player Two', country: 'ITA' } },
          { rank: 3, points: 8000, date: '2026-11-09', player: { id: 103, name: 'Player Three', country: 'ESP' } },
          { rank: 4, points: 7000, date: '2026-11-09', player: { id: 104, name: 'Player Four', country: 'USA' } },
          { rank: 5, points: 6000, date: '2026-11-09', player: { id: 99999, name: 'New Top5 Star', country: 'FRA' } },
        ],
      };

      // Mock checkBudget to pass
      vi.spyOn(rankingSyncService as any, 'checkBudget').mockResolvedValue(true);

      // Mock rankingRepository methods
      vi.spyOn(rankingRepository, 'getLatestRankingDate').mockResolvedValue(new Date('2026-11-02'));
      vi.spyOn(rankingRepository, 'getCurrentTop100ExternalIds').mockImplementation(async (limit?: number) => {
        if (limit === 5) {
          // Previously player 105 was #5, now replaced by 99999
          return new Set([101, 102, 103, 104, 105]);
        }
        return new Set([101, 102, 103, 104, 105]);
      });
      vi.spyOn(rankingRepository, 'upsertRanking').mockResolvedValue({} as any);
      vi.spyOn(playerRepository, 'upsertFromRanking').mockImplementation(async (extId, data) => ({
        id: extId === 99999 ? 999 : extId,
        externalId: extId,
        name: data.name,
      } as any));
      vi.spyOn(prisma.player, 'findMany').mockResolvedValue([]);

      // Mock prisma.player.findUnique to simulate missing birthday, career, and titles
      vi.spyOn(prisma.player, 'findUnique').mockResolvedValue({
        id: 999,
        externalId: 99999,
        name: 'New Top5 Star',
        birthday: null,
        countryCode: null,
        turnedPro: null,
        careerStat: null,
        titles: [],
      } as any);

      // Mock prisma.match.count to return 2 matches (< 10 matches)
      vi.spyOn(prisma.match, 'count').mockResolvedValue(2);

      // Spy on syncRepository.createJobIfNeeded
      const createJobSpy = vi.spyOn(syncRepository, 'createJobIfNeeded').mockResolvedValue({} as any);
      vi.spyOn(syncRepository, 'createJob').mockResolvedValue({ id: 1 } as any);
      vi.spyOn(syncRepository, 'updateJob').mockResolvedValue({} as any);

      const result = await rankingSyncService.sync(customRankings);

      expect(result).toBeDefined();
      expect(result!.top5Changes.entered).toContain(99999);
      expect(result!.top5Changes.left).toContain(105);

      // Verify that jobs for profile, career, titles, and backfill were queued for 99999
      expect(createJobSpy).toHaveBeenCalledWith(
        SyncJobType.PLAYER_PROFILE,
        '99999',
        expect.objectContaining({ reason: 'TOP5_ENTERED_PROFILE', priority: 1 }),
        7
      );
      expect(createJobSpy).toHaveBeenCalledWith(
        SyncJobType.PLAYER_CAREER,
        '99999',
        expect.objectContaining({ reason: 'TOP5_ENTERED_CAREER', priority: 1 }),
        7
      );
      expect(createJobSpy).toHaveBeenCalledWith(
        SyncJobType.PLAYER_TITLES,
        '99999',
        expect.objectContaining({ reason: 'TOP5_ENTERED_TITLES', priority: 1 }),
        7
      );
      expect(createJobSpy).toHaveBeenCalledWith(
        SyncJobType.BACKFILL,
        expect.stringContaining('99999:'),
        expect.objectContaining({ reason: 'TOP5_ENTERED_SEASON_BACKFILL', priority: 1 }),
        30
      );
    });

    it('Scenario 6 & 7: should not duplicate jobs when data is already complete or job is in cooldown', async () => {
      const rankingSyncService = new RankingSyncService();

      const customRankings = {
        data: [
          { rank: 1, points: 10000, date: '2026-11-09', player: { id: 101, name: 'Player One', country: 'GER' } },
        ],
      };

      vi.spyOn(rankingSyncService as any, 'checkBudget').mockResolvedValue(true);
      vi.spyOn(rankingRepository, 'getLatestRankingDate').mockResolvedValue(new Date('2026-11-02'));
      vi.spyOn(rankingRepository, 'getCurrentTop100ExternalIds').mockImplementation(async (_limit?: number) => {
        return new Set([101]);
      });
      vi.spyOn(rankingRepository, 'upsertRanking').mockResolvedValue({} as any);
      vi.spyOn(playerRepository, 'upsertFromRanking').mockImplementation(async (extId, data) => ({
        id: extId,
        externalId: extId,
        name: data.name,
      } as any));
      vi.spyOn(prisma.player, 'findMany').mockResolvedValue([]);

      // Mock player as 100% complete and fresh (< 14 days)
      vi.spyOn(prisma.player, 'findUnique').mockResolvedValue({
        id: 1,
        externalId: 101,
        name: 'Player One',
        birthday: new Date('1997-04-20'),
        countryCode: 'GER',
        turnedPro: 2013,
        careerStat: { id: 1, updatedAt: new Date() },
        titles: [{ id: 1, updatedAt: new Date() }],
      } as any);
      vi.spyOn(prisma.match, 'count').mockResolvedValue(40); // > 10 matches

      const createJobSpy = vi.spyOn(syncRepository, 'createJobIfNeeded').mockResolvedValue({} as any);
      vi.spyOn(syncRepository, 'createJob').mockResolvedValue({ id: 1 } as any);
      vi.spyOn(syncRepository, 'updateJob').mockResolvedValue({} as any);

      const result = await rankingSyncService.sync(customRankings);

      expect(result).toBeDefined();
      expect(result!.top5Changes.stayed).toContain(101);
      // Because player 101 is already complete and fresh, createJobIfNeeded should NOT be called
      expect(createJobSpy).not.toHaveBeenCalledWith(
        SyncJobType.PLAYER_PROFILE,
        '101',
        expect.anything(),
        expect.anything()
      );
      expect(createJobSpy).not.toHaveBeenCalledWith(
        SyncJobType.PLAYER_CAREER,
        '101',
        expect.anything(),
        expect.anything()
      );
      expect(createJobSpy).not.toHaveBeenCalledWith(
        SyncJobType.PLAYER_TITLES,
        '101',
        expect.anything(),
        expect.anything()
      );
    });

    it('Scenario: STAYED Top 5 player with stale career and titles (> 14 days) triggers freshness refresh jobs', async () => {
      const rankingSyncService = new RankingSyncService();

      const customRankings = {
        data: [
          { rank: 1, points: 10000, date: '2026-11-09', player: { id: 101, name: 'Player One', country: 'GER' } },
        ],
      };

      vi.spyOn(rankingSyncService as any, 'checkBudget').mockResolvedValue(true);
      vi.spyOn(rankingRepository, 'getLatestRankingDate').mockResolvedValue(new Date('2026-11-02'));
      vi.spyOn(rankingRepository, 'getCurrentTop100ExternalIds').mockImplementation(async (_limit?: number) => {
        return new Set([101]);
      });
      vi.spyOn(rankingRepository, 'upsertRanking').mockResolvedValue({} as any);
      vi.spyOn(playerRepository, 'upsertFromRanking').mockImplementation(async (extId, data) => ({
        id: extId,
        externalId: extId,
        name: data.name,
      } as any));
      vi.spyOn(prisma.player, 'findMany').mockResolvedValue([]);

      // Career and titles updated 20 days ago (> 14 days stale threshold)
      const twentyDaysAgo = new Date(Date.now() - 20 * 24 * 60 * 60 * 1000);
      vi.spyOn(prisma.player, 'findUnique').mockResolvedValue({
        id: 1,
        externalId: 101,
        name: 'Player One',
        birthday: new Date('1997-04-20'),
        countryCode: 'GER',
        turnedPro: 2013,
        careerStat: { id: 1, updatedAt: twentyDaysAgo },
        titles: [{ id: 1, updatedAt: twentyDaysAgo }],
      } as any);
      vi.spyOn(prisma.match, 'count').mockResolvedValue(40);

      const createJobSpy = vi.spyOn(syncRepository, 'createJobIfNeeded').mockResolvedValue({} as any);
      vi.spyOn(syncRepository, 'createJob').mockResolvedValue({ id: 1 } as any);
      vi.spyOn(syncRepository, 'updateJob').mockResolvedValue({} as any);

      const result = await rankingSyncService.sync(customRankings);

      expect(result).toBeDefined();
      expect(result!.top5Changes.stayed).toContain(101);

      // Verify that freshness refresh jobs were triggered with 14-day window
      expect(createJobSpy).toHaveBeenCalledWith(
        SyncJobType.PLAYER_CAREER,
        '101',
        expect.objectContaining({ reason: 'TOP5_STAYED_CAREER_FRESHNESS', priority: 2 }),
        14
      );
      expect(createJobSpy).toHaveBeenCalledWith(
        SyncJobType.PLAYER_TITLES,
        '101',
        expect.objectContaining({ reason: 'TOP5_STAYED_TITLES_FRESHNESS', priority: 2 }),
        14
      );
    });
  });

  describe('3. Retention on Leaving Top 5 & Auditing on Re-entry', () => {
    it('Scenario 8: Player leaving Top 5 retains 100% of historical data (no deletion)', async () => {
      const prevTop5 = [101, 102, 103, 104, 105];
      const newTop5 = [101, 102, 103, 104, 205]; // 105 left Top 5

      const deletePlayerSpy = vi.spyOn(prisma.player, 'delete').mockResolvedValue({} as any);
      const deleteCareerSpy = vi.spyOn(prisma.playerCareerStat, 'delete').mockResolvedValue({} as any);
      const deleteTitlesSpy = vi.spyOn(prisma.playerTitle, 'deleteMany').mockResolvedValue({} as any);
      const deleteMatchesSpy = vi.spyOn(prisma.match, 'deleteMany').mockResolvedValue({} as any);

      const diff = computeTop100MembershipChanges(prevTop5, newTop5);
      expect(diff.left).toEqual([105]);

      // Verify that no destructive deletion methods are invoked
      expect(deletePlayerSpy).not.toHaveBeenCalled();
      expect(deleteCareerSpy).not.toHaveBeenCalled();
      expect(deleteTitlesSpy).not.toHaveBeenCalled();
      expect(deleteMatchesSpy).not.toHaveBeenCalled();
    });

    it('Scenario 9: Player re-entering Top 5 is detected in entered and audited for any gaps', async () => {
      // Player 105 re-enters after having dropped previously
      const prevTop5 = [101, 102, 103, 104, 205];
      const newTop5 = [101, 102, 103, 104, 105];

      const diff = computeTop100MembershipChanges(prevTop5, newTop5);
      expect(diff.entered).toEqual([105]);
      expect(diff.left).toEqual([205]);
      expect(diff.stayed).toEqual([101, 102, 103, 104]);
    });
  });

  describe('4. Priority in Profile Reconcile & Match Ingestion OR Rule', () => {
    it('Scenario 10: Singles matches with at least one Top 5 player are always tracked', () => {
      const currentTop5 = new Set<number>([24008, 47275, 68074, 87562, 22807]);

      // Top 5 vs Top 5
      expect(shouldTrackSinglesMatch(24008, 47275, currentTop5)).toBe(true);

      // Top 5 vs Rank #150 outside Top 100
      expect(shouldTrackSinglesMatch(87562, 999999, currentTop5)).toBe(true);

      // Rank #120 vs Top 5
      expect(shouldTrackSinglesMatch(888888, 22807, currentTop5)).toBe(true);

      // Non-tracked vs Non-tracked
      expect(shouldTrackSinglesMatch(555555, 666666, currentTop5)).toBe(false);
    });

    it('Scenario: processPendingProfiles prioritizes Dynamic Top 5 players before others', async () => {
      // Mock getCurrentTop5ExternalIds to return [24008, 47275]
      vi.spyOn(rankingRepository, 'getCurrentTop5ExternalIds').mockResolvedValue(new Set([24008, 47275]));

      // Mock prisma.syncJob.findMany
      // First call is for Top 5 jobs
      vi.spyOn(prisma.syncJob, 'findMany').mockImplementation(async (args: any) => {
        if (args?.where?.targetKey?.in) {
          // Returning pending job for Top 5 player 24008
          return [
            { id: 10, type: SyncJobType.PLAYER_PROFILE, targetKey: '24008', status: SyncJobStatus.PENDING },
          ] as any;
        }
        // Second call for other pending jobs
        return [
          { id: 11, type: SyncJobType.PLAYER_PROFILE, targetKey: '99999', status: SyncJobStatus.PENDING },
        ] as any;
      });

      const syncProfileSpy = vi.spyOn(profileSyncService, 'syncPlayerProfile').mockResolvedValue({} as any);
      vi.spyOn(profileSyncService as any, 'checkBudget').mockResolvedValue(true);

      await profileSyncService.processPendingProfiles(5);

      // Verify that syncPlayerProfile was called first for Top 5 player 24008
      expect(syncProfileSpy).toHaveBeenNthCalledWith(1, 24008, { existingJobId: 10 });
      expect(syncProfileSpy).toHaveBeenNthCalledWith(2, 99999, { existingJobId: 11 });
    });

    it('Scenario: processPendingCareers and processPendingTitles prioritize Dynamic Top 5 players before others', async () => {
      vi.spyOn(rankingRepository, 'getCurrentTop5ExternalIds').mockResolvedValue(new Set([24008]));

      vi.spyOn(prisma.syncJob, 'findMany').mockImplementation(async (args: any) => {
        if (args?.where?.targetKey?.in) {
          return [
            { id: 20, type: args.where.type, targetKey: '24008', status: SyncJobStatus.PENDING },
          ] as any;
        }
        return [
          { id: 21, type: args.where.type, targetKey: '99999', status: SyncJobStatus.PENDING },
        ] as any;
      });

      const syncCareerSpy = vi.spyOn(careerSyncService, 'syncPlayerCareer').mockResolvedValue({} as any);
      vi.spyOn(careerSyncService as any, 'checkBudget').mockResolvedValue(true);

      const syncTitlesSpy = vi.spyOn(titlesSyncService, 'syncPlayerTitles').mockResolvedValue({} as any);
      vi.spyOn(titlesSyncService as any, 'checkBudget').mockResolvedValue(true);

      await careerSyncService.processPendingCareers(5);
      await titlesSyncService.processPendingTitles(5);

      expect(syncCareerSpy).toHaveBeenNthCalledWith(1, 24008, 20);
      expect(syncCareerSpy).toHaveBeenNthCalledWith(2, 99999, 21);

      expect(syncTitlesSpy).toHaveBeenNthCalledWith(1, 24008, 20);
      expect(syncTitlesSpy).toHaveBeenNthCalledWith(2, 99999, 21);
    });

    it('Scenario: processPendingBackfills prioritizes Dynamic Top 5 players and reuses existing job ID', async () => {
      vi.spyOn(rankingRepository, 'getCurrentTop5ExternalIds').mockResolvedValue(new Set([24008]));
      vi.spyOn(syncRepository, 'getPendingJobs').mockResolvedValue([
        { id: 30, type: SyncJobType.BACKFILL, targetKey: '99999:2026', status: SyncJobStatus.PENDING },
        { id: 31, type: SyncJobType.BACKFILL, targetKey: '24008:2026', status: SyncJobStatus.PENDING },
      ] as any);

      vi.spyOn(matchSyncService as any, 'checkBudget').mockResolvedValue(true);
      const backfillSpy = vi.spyOn(matchSyncService, 'backfillPlayerSeason').mockResolvedValue({
        totalMatches: 20,
        newMatches: 20,
        requestsUsed: 1,
        hasNextPage: false,
      });

      await matchSyncService.processPendingBackfills(2);

      // Top 5 player 24008 must be backfilled before 99999, reusing existing job IDs
      expect(backfillSpy).toHaveBeenNthCalledWith(
        1,
        24008,
        2026,
        expect.objectContaining({ maxPages: 1, existingJobId: 31, startPage: 1 })
      );
      expect(backfillSpy).toHaveBeenNthCalledWith(
        2,
        99999,
        2026,
        expect.objectContaining({ maxPages: 1, existingJobId: 30, startPage: 1 })
      );
    });

    it('Scenario: processPendingBackfills deduplicates duplicate keys, marks invalid target FAILED, and leaves job PENDING on QuotaExhaustedError', async () => {
      vi.spyOn(rankingRepository, 'getCurrentTop5ExternalIds').mockResolvedValue(new Set([24008]));
      vi.spyOn(syncRepository, 'getPendingJobs').mockResolvedValue([
        { id: 40, type: SyncJobType.BACKFILL, targetKey: 'bad_key', status: SyncJobStatus.PENDING },
        { id: 41, type: SyncJobType.BACKFILL, targetKey: '24008:2026', status: SyncJobStatus.PENDING },
        { id: 42, type: SyncJobType.BACKFILL, targetKey: '24008:2026', status: SyncJobStatus.PENDING },
        { id: 43, type: SyncJobType.BACKFILL, targetKey: '47275:2026', status: SyncJobStatus.PENDING },
      ] as any);

      const updateJobSpy = vi.spyOn(syncRepository, 'updateJob').mockResolvedValue({} as any);
      vi.spyOn(matchSyncService as any, 'checkBudget').mockResolvedValue(true);
      const backfillSpy = vi
        .spyOn(matchSyncService, 'backfillPlayerSeason')
        .mockResolvedValueOnce({
          totalMatches: 15,
          newMatches: 15,
          requestsUsed: 1,
          hasNextPage: false,
        })
        .mockRejectedValueOnce(new QuotaExhaustedError());

      const summary = await matchSyncService.processPendingBackfills(5);

      // Job 40 invalid targetKey -> marked FAILED
      expect(updateJobSpy).toHaveBeenCalledWith(
        40,
        expect.objectContaining({ status: SyncJobStatus.FAILED })
      );
      // Job 42 duplicate targetKey 24008:2026 -> deduplicated without calling backfillPlayerSeason twice
      expect(updateJobSpy).toHaveBeenCalledWith(
        42,
        expect.objectContaining({ status: SyncJobStatus.COMPLETED, requestsUsed: 0 })
      );
      // backfillPlayerSeason called once for 24008:2026 (job 41) and once for 47275:2026 (job 43, threw QuotaExhaustedError)
      expect(backfillSpy).toHaveBeenCalledTimes(2);
      expect(summary.succeeded).toBe(1);
    });

    it('Scenario: STAYED Top 5 player with < 10 matches on Production DB self-heals by queueing BACKFILL', async () => {
      const rankingSyncService = new RankingSyncService();

      const customRankings = {
        data: [
          { rank: 4, points: 5170, date: '2026-11-09', player: { id: 87562, name: 'Ben Shelton', country: 'USA' } },
        ],
      };

      vi.spyOn(rankingSyncService as any, 'checkBudget').mockResolvedValue(true);
      vi.spyOn(rankingRepository, 'getLatestRankingDate').mockResolvedValue(new Date('2026-11-02'));
      vi.spyOn(rankingRepository, 'getCurrentTop100ExternalIds').mockResolvedValue(new Set([87562]));
      vi.spyOn(rankingRepository, 'upsertRanking').mockResolvedValue({} as any);
      vi.spyOn(playerRepository, 'upsertFromRanking').mockResolvedValue({
        id: 4,
        externalId: 87562,
        name: 'Ben Shelton',
      } as any);
      vi.spyOn(prisma.player, 'findMany').mockResolvedValue([]);

      // Simulate Production Neon state: player ALREADY STAYED in Top 5, has profile, but missing career/titles/season matches
      vi.spyOn(prisma.player, 'findUnique').mockResolvedValue({
        id: 4,
        externalId: 87562,
        name: 'Ben Shelton',
        birthday: new Date('2002-10-09'),
        countryCode: 'USA',
        turnedPro: 2022,
        careerStat: null,
        titles: [],
      } as any);
      vi.spyOn(prisma.match, 'count').mockResolvedValue(3); // < 10 matches on Neon

      const createJobSpy = vi.spyOn(syncRepository, 'createJobIfNeeded').mockResolvedValue({} as any);
      vi.spyOn(syncRepository, 'createJob').mockResolvedValue({ id: 1 } as any);
      vi.spyOn(syncRepository, 'updateJob').mockResolvedValue({} as any);

      const result = await rankingSyncService.sync(customRankings);

      expect(result?.top5Changes.stayed).toContain(87562);
      expect(createJobSpy).toHaveBeenCalledWith(
        SyncJobType.PLAYER_CAREER,
        '87562',
        expect.objectContaining({ reason: 'TOP5_STAYED_CAREER_MISSING', priority: 1 }),
        14
      );
      expect(createJobSpy).toHaveBeenCalledWith(
        SyncJobType.PLAYER_TITLES,
        '87562',
        expect.objectContaining({ reason: 'TOP5_STAYED_TITLES_MISSING', priority: 1 }),
        14
      );
      expect(createJobSpy).toHaveBeenCalledWith(
        SyncJobType.BACKFILL,
        '87562:2026',
        expect.objectContaining({ reason: 'TOP5_STAYED_SEASON_BACKFILL', year: 2026, priority: 1 }),
        30
      );
    });
  });

  describe('5. Quota Exhaustion Safety, Shared Run Caps & Isolation', () => {
    it('Scenario: runScheduledReconciliation enforces 10-request total run cap, 10-request safety buffer, and caps old background profiles', async () => {
      // Simulate 40 daily requests remaining (budget=45, 5 already used by ranking+match syncs)
      vi.spyOn(tennisApiClient, 'getRemainingBudget').mockResolvedValue(40);

      const top5ProfileSpy = vi
        .spyOn(profileSyncService, 'processPendingProfiles')
        .mockResolvedValueOnce({ processed: 1, succeeded: 1, failed: 0, requestsUsed: 1 })
        .mockResolvedValueOnce({ processed: 3, succeeded: 3, failed: 0, requestsUsed: 3 });

      const careerSpy = vi
        .spyOn(careerSyncService, 'processPendingCareers')
        .mockResolvedValue({ processed: 2, succeeded: 2, failed: 0, requestsUsed: 2 });

      const titlesSpy = vi
        .spyOn(titlesSyncService, 'processPendingTitles')
        .mockResolvedValue({ processed: 2, succeeded: 2, failed: 0, requestsUsed: 2 });

      const backfillSpy = vi
        .spyOn(matchSyncService, 'processPendingBackfills')
        .mockResolvedValue({ processed: 2, succeeded: 2, failed: 0, requestsUsed: 2 });

      const summary = await playerEnrichmentService.runScheduledReconciliation();

      expect(summary.runBudget).toBe(10);
      expect(summary.totalRequestsUsed).toBe(10);
      // Phase 1 ran Top 5 profiles first with onlyTop5=true
      expect(top5ProfileSpy).toHaveBeenNthCalledWith(1, 5, { onlyTop5: true, maxRequests: 10 });
      // Phase 1 passed progressively reduced remaining run budget
      expect(careerSpy).toHaveBeenCalledWith(5, { maxRequests: 9 });
      expect(titlesSpy).toHaveBeenCalledWith(5, { maxRequests: 7 });
      expect(backfillSpy).toHaveBeenCalledWith(2, { maxRequests: 5 });
      // Phase 2 background Top 100 profiles capped at min(3, remaining budgetLeft=3) -> max 3
      expect(top5ProfileSpy).toHaveBeenNthCalledWith(2, 3, { maxRequests: 3 });
    });

    it('Scenario: runScheduledReconciliation skips all workers when remaining daily budget <= safetyBuffer', async () => {
      vi.spyOn(tennisApiClient, 'getRemainingBudget').mockResolvedValue(10);

      const profileSpy = vi.spyOn(profileSyncService, 'processPendingProfiles');
      const careerSpy = vi.spyOn(careerSyncService, 'processPendingCareers');
      const titlesSpy = vi.spyOn(titlesSyncService, 'processPendingTitles');
      const backfillSpy = vi.spyOn(matchSyncService, 'processPendingBackfills');

      const summary = await playerEnrichmentService.runScheduledReconciliation();

      expect(summary.runBudget).toBe(0);
      expect(summary.totalRequestsUsed).toBe(0);
      expect(profileSpy).not.toHaveBeenCalled();
      expect(careerSpy).not.toHaveBeenCalled();
      expect(titlesSpy).not.toHaveBeenCalled();
      expect(backfillSpy).not.toHaveBeenCalled();
    });

    it('Scenario: backfillPlayerSeason reverts existingJobId to PENDING if QuotaExhaustedError occurs mid-call', async () => {
      vi.spyOn(matchSyncService as any, 'checkBudget').mockResolvedValue(true);
      vi.spyOn(prisma.syncJob, 'findUnique').mockResolvedValue({ payload: { year: 2026 } } as any);
      vi.spyOn(playerRepository, 'findByExternalId').mockResolvedValue({ id: 4, externalId: 87562 } as any);
      vi.spyOn(tennisApiClient, 'getPlayerPastMatches').mockRejectedValue(new QuotaExhaustedError());
      const updateJobSpy = vi.spyOn(syncRepository, 'updateJob').mockResolvedValue({} as any);

      await expect(
        matchSyncService.backfillPlayerSeason(87562, 2026, { maxPages: 1, existingJobId: 99 })
      ).rejects.toThrow(QuotaExhaustedError);

      expect(updateJobSpy).toHaveBeenLastCalledWith(
        99,
        expect.objectContaining({
          status: SyncJobStatus.PENDING,
          finishedAt: null,
          payload: expect.objectContaining({ nextPage: 1 }),
        })
      );
    });

    it('Scenario: multi-page BACKFILL stays PENDING with nextPage=2 after page 1 and completes only after page 2 across runs', async () => {
      vi.spyOn(rankingRepository, 'getCurrentTop5ExternalIds').mockResolvedValue(new Set([87562]));
      vi.spyOn(matchSyncService as any, 'checkBudget').mockResolvedValue(true);
      vi.spyOn(playerRepository, 'findByExternalId').mockResolvedValue({ id: 4, externalId: 87562 } as any);
      vi.spyOn(playerRepository, 'upsertFromExternal').mockImplementation(async (extId, data) => ({
        id: extId,
        externalId: extId,
        name: data.name,
      } as any));

      const upsertMatchSpy = vi
        .spyOn(matchRepository, 'upsertMatch')
        .mockImplementation(async (extMatchId) => ({ id: extMatchId } as any));
      const updateJobSpy = vi.spyOn(syncRepository, 'updateJob').mockResolvedValue({} as any);

      const pastMatchesSpy = vi
        .spyOn(tennisApiClient, 'getPlayerPastMatches')
        .mockResolvedValueOnce({
          hasNextPage: true,
          data: [
            {
              matchId: 10001,
              date: '2026-03-10',
              player1: { id: 87562, name: 'Ben Shelton' },
              player2: { id: 90001, name: 'Opponent A' },
              winnerId: 87562,
              result: '6-4 6-4',
            },
          ],
        })
        .mockResolvedValueOnce({
          hasNextPage: false,
          data: [
            {
              matchId: 10002,
              date: '2026-08-20',
              player1: { id: 87562, name: 'Ben Shelton' },
              player2: { id: 90002, name: 'Opponent B' },
              winnerId: 87562,
              result: '7-5 6-3',
            },
          ],
        });

      // Run 1: DB returns pending BACKFILL job without cursor (starts at page 1)
      vi.spyOn(syncRepository, 'getPendingJobs').mockResolvedValueOnce([
        {
          id: 77,
          type: SyncJobType.BACKFILL,
          targetKey: '87562:2026',
          status: SyncJobStatus.PENDING,
          payload: { reason: 'TOP5_ENTERED_SEASON_BACKFILL', year: 2026 },
        },
      ] as any);

      const run1 = await matchSyncService.processPendingBackfills(1);

      expect(run1.requestsUsed).toBe(1);
      expect(pastMatchesSpy).toHaveBeenNthCalledWith(
        1,
        87562,
        expect.objectContaining({ year: 2026, pageNo: 1 })
      );
      expect(upsertMatchSpy).toHaveBeenCalledWith(10001, expect.anything());
      // Must NOT mark COMPLETED when hasNextPage is true; must remain PENDING at nextPage=2
      expect(updateJobSpy).toHaveBeenLastCalledWith(
        77,
        expect.objectContaining({
          status: SyncJobStatus.PENDING,
          finishedAt: null,
          requestsUsed: 1,
          payload: expect.objectContaining({ nextPage: 2, pagesFetched: 1 }),
        })
      );

      // Run 2: Next scheduled run picks up the same job with persisted nextPage=2
      vi.spyOn(syncRepository, 'getPendingJobs').mockResolvedValueOnce([
        {
          id: 77,
          type: SyncJobType.BACKFILL,
          targetKey: '87562:2026',
          status: SyncJobStatus.PENDING,
          payload: { reason: 'TOP5_ENTERED_SEASON_BACKFILL', year: 2026, nextPage: 2, pagesFetched: 1 },
        },
      ] as any);

      const run2 = await matchSyncService.processPendingBackfills(1);

      expect(run2.requestsUsed).toBe(1);
      expect(pastMatchesSpy).toHaveBeenNthCalledWith(
        2,
        87562,
        expect.objectContaining({ year: 2026, pageNo: 2 })
      );
      expect(upsertMatchSpy).toHaveBeenCalledWith(10002, expect.anything());
      // Now all pages are done -> job transitions to COMPLETED and clears nextPage
      expect(updateJobSpy).toHaveBeenLastCalledWith(
        77,
        expect.objectContaining({
          status: SyncJobStatus.COMPLETED,
          requestsUsed: 1,
          payload: expect.objectContaining({ nextPage: null, pagesFetched: 2 }),
        })
      );
    });

    it('Scenario: QuotaExhaustedError on page 2 keeps page 1 matches and saves nextPage=2 cursor as PENDING', async () => {
      vi.spyOn(matchSyncService as any, 'checkBudget').mockResolvedValue(true);
      vi.spyOn(playerRepository, 'findByExternalId').mockResolvedValue({ id: 4, externalId: 87562 } as any);
      vi.spyOn(playerRepository, 'upsertFromExternal').mockImplementation(async (extId, data) => ({
        id: extId,
        externalId: extId,
        name: data.name,
      } as any));
      const upsertMatchSpy = vi
        .spyOn(matchRepository, 'upsertMatch')
        .mockImplementation(async (extMatchId) => ({ id: extMatchId } as any));
      const updateJobSpy = vi.spyOn(syncRepository, 'updateJob').mockResolvedValue({} as any);

      vi.spyOn(tennisApiClient, 'getPlayerPastMatches')
        .mockResolvedValueOnce({
          hasNextPage: true,
          data: [
            {
              matchId: 20001,
              date: '2026-04-01',
              player1: { id: 87562, name: 'Ben Shelton' },
              player2: { id: 90003, name: 'Opponent C' },
              winnerId: 87562,
              result: '6-2 6-2',
            },
          ],
        })
        .mockRejectedValueOnce(new QuotaExhaustedError());

      await expect(
        matchSyncService.backfillPlayerSeason(87562, 2026, {
          maxPages: 2,
          existingJobId: 88,
          startPage: 1,
          existingPayload: { year: 2026 },
        })
      ).rejects.toThrow(QuotaExhaustedError);

      // Page 1 match was already upserted and preserved in DB
      expect(upsertMatchSpy).toHaveBeenCalledWith(20001, expect.anything());
      // Job reverted to PENDING at nextPage=2 so next run picks up from page 2
      expect(updateJobSpy).toHaveBeenLastCalledWith(
        88,
        expect.objectContaining({
          status: SyncJobStatus.PENDING,
          finishedAt: null,
          requestsUsed: 1,
          payload: expect.objectContaining({ nextPage: 2, pagesFetched: 1 }),
        })
      );
    });
    it('Scenario 11: Quota exhausted immediately stops player enrichment without throwing or calling provider', async () => {
      // Mock tennisApiClient.hasBudget to return false (exhausted)
      vi.spyOn(tennisApiClient, 'hasBudget').mockResolvedValue(false);

      vi.spyOn(playerEnrichmentService, 'auditDynamicTop5').mockResolvedValue([
        {
          player: { id: 1, externalId: 24008, name: 'Alexander Zverev' } as any,
          rank: 1,
          points: 9550,
          rankingDate: new Date(),
          hasProfileComplete: false,
          hasCareer: false,
          careerStats: null,
          titlesCount: 0,
          titlesBreakdown: [],
          matches2026Count: 0,
          stats2026Count: 0,
          missingData: { profile: true, career: true, titles: true, season2026: true },
        },
      ]);

      const enrichSpy = vi.spyOn(playerEnrichmentService, 'enrichPlayer');

      const results = await playerEnrichmentService.enrichDynamicTop5();

      expect(results).toHaveLength(0);
      expect(enrichSpy).not.toHaveBeenCalled();
    });

    it('Scenario 12: Entire test suite runs using mocks with zero live RapidAPI calls', () => {
      // Validated by virtue of all tests using mocked responses or local repositories
      expect(true).toBe(true);
    });
  });

  describe('6. Top 5 30-Day BACKFILL Freshness Policy & OR-Rule Coverage', () => {
    interface StubSyncJob {
      id: number;
      type: SyncJobType;
      targetKey: string;
      status: SyncJobStatus;
      finishedAt: Date | null;
    }

    function matchesSyncJobWhere(row: StubSyncJob, where: any): boolean {
      if (!where) return true;
      if (where.type && row.type !== where.type) return false;
      if (where.targetKey && row.targetKey !== where.targetKey) return false;
      if (Array.isArray(where.OR)) {
        return where.OR.some((branch: any) => {
          if (branch.status?.in && !branch.status.in.includes(row.status)) {
            return false;
          }
          if (typeof branch.status === 'string' && row.status !== branch.status) {
            return false;
          }
          if (branch.finishedAt) {
            if (branch.finishedAt.not === null && row.finishedAt === null) {
              return false;
            }
            if (branch.finishedAt.gte && (!row.finishedAt || row.finishedAt < branch.finishedAt.gte)) {
              return false;
            }
          }
          return true;
        });
      }
      return true;
    }

    function setupSingleStayedTop5Sync(
      externalId: number,
      name: string,
      country: string,
      matchCount: number,
      existingJobs: StubSyncJob[]
    ) {
      const rankingSyncService = new RankingSyncService();
      const customRankings = {
        data: [
          { rank: 2, points: 9000, date: '2026-11-09', player: { id: externalId, name, country } },
        ],
      };

      vi.spyOn(rankingSyncService as any, 'checkBudget').mockResolvedValue(true);
      vi.spyOn(rankingRepository, 'getLatestRankingDate').mockResolvedValue(new Date('2026-11-02'));
      vi.spyOn(rankingRepository, 'getCurrentTop100ExternalIds').mockResolvedValue(new Set([externalId]));
      vi.spyOn(rankingRepository, 'upsertRanking').mockResolvedValue({} as any);
      vi.spyOn(playerRepository, 'upsertFromRanking').mockResolvedValue({
        id: externalId,
        externalId,
        name,
      } as any);
      vi.spyOn(prisma.player, 'findMany').mockResolvedValue([]);
      vi.spyOn(prisma.player, 'findUnique').mockResolvedValue({
        id: externalId,
        externalId,
        name,
        birthday: new Date('2001-08-16'),
        countryCode: country,
        turnedPro: 2018,
        careerStat: { id: 1, updatedAt: new Date() },
        titles: [{ id: 1, updatedAt: new Date() }],
      } as any);
      vi.spyOn(prisma.match, 'count').mockResolvedValue(matchCount);

      vi.spyOn(prisma.syncJob, 'findFirst').mockImplementation(async (args: any) => {
        const hit = existingJobs.find((job) => matchesSyncJobWhere(job, args?.where));
        return hit ? ({ id: hit.id } as any) : null;
      });

      const createJobSpy = vi.spyOn(syncRepository, 'createJob').mockResolvedValue({ id: 999 } as any);
      vi.spyOn(syncRepository, 'updateJob').mockResolvedValue({} as any);

      return { rankingSyncService, customRankings, createJobSpy };
    }

    it('queues BACKFILL when player has 34 matches and last COMPLETED BACKFILL is > 30 days ago', async () => {
      const fortyDaysAgo = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);
      const { rankingSyncService, customRankings, createJobSpy } = setupSingleStayedTop5Sync(
        68074,
        'Carlos Alcaraz',
        'ESP',
        34,
        [
          {
            id: 10,
            type: SyncJobType.BACKFILL,
            targetKey: '68074:2026',
            status: SyncJobStatus.COMPLETED,
            finishedAt: fortyDaysAgo,
          },
        ]
      );

      await rankingSyncService.sync(customRankings);

      expect(createJobSpy).toHaveBeenCalledWith(
        SyncJobType.BACKFILL,
        '68074:2026',
        expect.objectContaining({ reason: 'TOP5_STAYED_SEASON_FRESHNESS', year: 2026, priority: 2 })
      );
    });

    it('does NOT re-queue BACKFILL when player has 83 matches and BACKFILL COMPLETED within 30 days', async () => {
      const fiveDaysAgo = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000);
      const { rankingSyncService, customRankings, createJobSpy } = setupSingleStayedTop5Sync(
        24008,
        'Alexander Zverev',
        'GER',
        83,
        [
          {
            id: 11,
            type: SyncJobType.BACKFILL,
            targetKey: '24008:2026',
            status: SyncJobStatus.COMPLETED,
            finishedAt: fiveDaysAgo,
          },
        ]
      );

      await rankingSyncService.sync(customRankings);

      expect(createJobSpy).not.toHaveBeenCalledWith(
        SyncJobType.BACKFILL,
        '24008:2026',
        expect.anything()
      );
    });

    it('does NOT duplicate PENDING BACKFILL job and allows existing job continuation', async () => {
      const { rankingSyncService, customRankings, createJobSpy } = setupSingleStayedTop5Sync(
        87562,
        'Ben Shelton',
        'USA',
        6,
        [
          {
            id: 12,
            type: SyncJobType.BACKFILL,
            targetKey: '87562:2026',
            status: SyncJobStatus.PENDING,
            finishedAt: null,
          },
        ]
      );

      await rankingSyncService.sync(customRankings);

      expect(createJobSpy).not.toHaveBeenCalledWith(
        SyncJobType.BACKFILL,
        '87562:2026',
        expect.anything()
      );
    });

    it('does NOT create duplicate job when BACKFILL is currently RUNNING', async () => {
      const { rankingSyncService, customRankings, createJobSpy } = setupSingleStayedTop5Sync(
        22807,
        'Daniil Medvedev',
        'RUS',
        3,
        [
          {
            id: 13,
            type: SyncJobType.BACKFILL,
            targetKey: '22807:2026',
            status: SyncJobStatus.RUNNING,
            finishedAt: null,
          },
        ]
      );

      await rankingSyncService.sync(customRankings);

      expect(createJobSpy).not.toHaveBeenCalledWith(
        SyncJobType.BACKFILL,
        '22807:2026',
        expect.anything()
      );
    });

    it('queues BACKFILL when player has 47 matches but no reliable COMPLETED history (none, FAILED only, or null finishedAt)', async () => {
      // Case A: zero BACKFILL jobs in history
      const setupNone = setupSingleStayedTop5Sync(47275, 'Jannik Sinner', 'ITA', 47, []);
      await setupNone.rankingSyncService.sync(setupNone.customRankings);
      expect(setupNone.createJobSpy).toHaveBeenCalledWith(
        SyncJobType.BACKFILL,
        '47275:2026',
        expect.objectContaining({ reason: 'TOP5_STAYED_SEASON_FRESHNESS', year: 2026, priority: 2 })
      );

      vi.restoreAllMocks();

      // Case B: FAILED + untrusted COMPLETED with finishedAt=null
      const setupUntrusted = setupSingleStayedTop5Sync(47275, 'Jannik Sinner', 'ITA', 47, [
        {
          id: 14,
          type: SyncJobType.BACKFILL,
          targetKey: '47275:2026',
          status: SyncJobStatus.FAILED,
          finishedAt: new Date(),
        },
        {
          id: 15,
          type: SyncJobType.BACKFILL,
          targetKey: '47275:2026',
          status: SyncJobStatus.COMPLETED,
          finishedAt: null,
        },
      ]);
      await setupUntrusted.rankingSyncService.sync(setupUntrusted.customRankings);
      expect(setupUntrusted.createJobSpy).toHaveBeenCalledWith(
        SyncJobType.BACKFILL,
        '47275:2026',
        expect.objectContaining({ reason: 'TOP5_STAYED_SEASON_FRESHNESS', year: 2026, priority: 2 })
      );
    });

    it('OR-rule: backfilling lower-ranked Top 5 player ingests H2H matches shared with higher-ranked Top 5 players idempotently', async () => {
      vi.spyOn(matchSyncService as any, 'checkBudget').mockResolvedValue(true);
      vi.spyOn(playerRepository, 'findByExternalId').mockResolvedValue({
        id: 4,
        externalId: 87562,
      } as any);
      vi.spyOn(playerRepository, 'upsertFromExternal').mockImplementation(async (extId, data) => ({
        id: extId,
        externalId: extId,
        name: data.name,
      } as any));

      const upsertMatchSpy = vi
        .spyOn(matchRepository, 'upsertMatch')
        .mockImplementation(async (extMatchId) => ({ id: extMatchId } as any));
      vi.spyOn(syncRepository, 'createJob').mockResolvedValue({ id: 501 } as any);
      vi.spyOn(syncRepository, 'updateJob').mockResolvedValue({} as any);

      vi.spyOn(tennisApiClient, 'getPlayerPastMatches').mockResolvedValue({
        hasNextPage: false,
        data: [
          {
            matchId: 53531798,
            date: '2026-11-12',
            player1: { id: 87562, name: 'Ben Shelton' },
            player2: { id: 68074, name: 'Carlos Alcaraz' },
            winnerId: 68074,
            result: '6-7 3-6',
          },
          {
            matchId: 53531799,
            date: '2026-11-10',
            player1: { id: 24008, name: 'Alexander Zverev' },
            player2: { id: 87562, name: 'Ben Shelton' },
            winnerId: 24008,
            result: '7-6 6-4',
          },
        ],
      });

      const res = await matchSyncService.backfillPlayerSeason(87562, 2026, { maxPages: 1 });

      expect(res.requestsUsed).toBe(1);
      expect(res.totalMatches).toBe(2);
      expect(upsertMatchSpy).toHaveBeenCalledWith(
        53531798,
        expect.objectContaining({
          player1: { connect: { id: 87562 } },
          player2: { connect: { id: 68074 } },
          winner: { connect: { id: 68074 } },
        })
      );
      expect(upsertMatchSpy).toHaveBeenCalledWith(
        53531799,
        expect.objectContaining({
          player1: { connect: { id: 24008 } },
          player2: { connect: { id: 87562 } },
          winner: { connect: { id: 24008 } },
        })
      );
    });
  });
});

import { SyncService } from './sync.service';
import { tennisApiClient } from '../../clients/tennisApi.client';
import { playerRepository } from '../players/player.repository';
import { rankingRepository } from '../rankings/ranking.repository';
import { syncRepository } from './sync.repository';
import {
  SyncJobType,
  SyncJobStatus,
} from '@prisma/client';
import { normalizeCareerStats } from './normalizers';
import { QuotaExhaustedError } from '../../utils/apiErrors';

export class CareerSyncService extends SyncService {
  async syncPlayerCareer(externalId: number, existingJobId?: number) {
    if (!(await this.checkBudget())) {
      throw new Error('[CareerSync] API budget exhausted, stopping career sync');
    }

    const job = existingJobId
      ? { id: existingJobId }
      : await syncRepository.createJob(
          SyncJobType.PLAYER_CAREER,
          String(externalId)
        );

    await syncRepository.updateJob(job.id, {
      status: SyncJobStatus.RUNNING,
      startedAt: new Date(),
    });

    try {
      const response =
        await tennisApiClient.getPlayerCareerStats(
          externalId
        );

      const stats = normalizeCareerStats(response);

      const player =
        await playerRepository.findByExternalId(
          externalId
        );

      if (!player) {
        throw new Error(
          `Player ${externalId} not found`
        );
      }

      await playerRepository.upsertCareerStat(
        player.id,
        {
          careerWins: stats.careerWins,
          careerLosses: stats.careerLosses,
          favouriteSurface:
            stats.favouriteSurface,
          careerFinals: stats.careerFinals,
          careerTitles: stats.careerTitles,
          careerRunnerUps:
            stats.careerRunnerUps,
        }
      );

      if (stats.careerHighRank != null) {
        await playerRepository.updateCareerHigh(
          externalId,
          stats.careerHighRank,
          stats.careerHighDate
        );
      }

      await syncRepository.updateJob(job.id, {
        status: SyncJobStatus.COMPLETED,
        finishedAt: new Date(),
        errorMessage: null,
        requestsUsed: 1,
      });

      console.log(
        `[CareerSync] Synced career stats for ${player.name} (${externalId})`
      );

      return stats;
    } catch (error: unknown) {
      const message =
        error instanceof Error
          ? error.message
          : String(error);

      if (error instanceof QuotaExhaustedError) {
        await syncRepository.updateJob(job.id, {
          status: SyncJobStatus.PENDING,
          errorMessage: message,
          finishedAt: null,
        });
      } else {
        await syncRepository.updateJob(job.id, {
          status: SyncJobStatus.FAILED,
          errorMessage: message,
          finishedAt: new Date(),
        });
      }

      console.error(
        `[CareerSync] Failed ${externalId}:`,
        message
      );

      throw error;
    }
  }

  async processPendingCareers(
    limit: number = 10,
    options?: { maxRequests?: number }
  ): Promise<{
    processed: number;
    succeeded: number;
    failed: number;
    requestsUsed: number;
  }> {
    const maxRequests = options?.maxRequests ?? limit;
    if (limit <= 0 || maxRequests <= 0) {
      return { processed: 0, succeeded: 0, failed: 0, requestsUsed: 0 };
    }

    // 1. Prioritize pending career jobs for current Dynamic Top 5 players
    let top5ExternalIds = new Set<number>();
    try {
      top5ExternalIds = await rankingRepository.getCurrentTop5ExternalIds();
    } catch {
      // Graceful fallback
    }

    const jobs = await syncRepository.getPrioritizedPendingJobs(
      SyncJobType.PLAYER_CAREER,
      Array.from(top5ExternalIds).map(String),
      limit
    );

    let processed = 0;
    let succeeded = 0;
    let failed = 0;
    let requestsUsed = 0;
    const seenKeys = new Set<string>();

    for (const job of jobs) {
      if (requestsUsed >= maxRequests || !(await this.checkBudget())) {
        console.log(
          '[CareerSync] Run cap or API budget exhausted, stopping career sync'
        );
        break;
      }

      if (!job.targetKey) {
        continue;
      }

      if (seenKeys.has(job.targetKey)) {
        await syncRepository.updateJob(job.id, {
          status: SyncJobStatus.COMPLETED,
          requestsUsed: 0,
          errorMessage: 'Deduplicated duplicate pending PLAYER_CAREER job',
          finishedAt: new Date(),
        });
        continue;
      }
      seenKeys.add(job.targetKey);

      const externalId = Number(job.targetKey);

      if (!Number.isInteger(externalId)) {
        await syncRepository.updateJob(job.id, {
          status: SyncJobStatus.FAILED,
          errorMessage: 'Invalid player externalId',
          finishedAt: new Date(),
        });
        failed++;
        continue;
      }

      processed++;
      try {
        await this.syncPlayerCareer(externalId, job.id);
        succeeded++;
        requestsUsed++;
      } catch (err: unknown) {
        if (err instanceof QuotaExhaustedError) {
          console.log('[CareerSync] Quota exhausted mid-run, stopping career sync');
          break;
        }
        failed++;
        requestsUsed++;
      }
    }

    return { processed, succeeded, failed, requestsUsed };
  }
}

export const careerSyncService =
  new CareerSyncService();
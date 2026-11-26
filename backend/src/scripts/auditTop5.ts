import { prisma } from '../config/database';
import { parseAge, winPercentage, firstServePct, firstServePointsWonPct, secondServePointsWonPct, breakPointsSavedPct, breakPointsConvertedPct } from '../utils/tennisStats';
import { getQuotaWindowKey } from '../utils/quotaWindow';
import { tennisApiClient } from '../clients/tennisApi.client';

interface Top5PlayerAudit {
  rank: number;
  playerId: number;
  externalId: number;
  name: string;
  points: number;
  rankingDate: string;
  basicProfile: {
    hasBirthday: boolean;
    birthday: string | null;
    age: number | null;
    hasCountry: boolean;
    countryCode: string | null;
    turnedPro: number | null;
    heightCm: number | null;
    weightKg: number | null;
    hand: string;
    backhand: string;
    coach: string | null;
    birthplace: string | null;
    residence: string | null;
    status: string | null;
    careerHighRank: number | null;
    careerHighDate: string | null;
  };
  career: {
    hasCareer: boolean;
    careerWins: number | null;
    careerLosses: number | null;
    careerWinPct: number | null;
    favouriteSurface: string | null;
    careerFinals: number | null;
    careerTitles: number | null;
    careerRunnerUps: number | null;
  };
  titles: {
    count: number;
    breakdown: Array<{
      tourRankId: number;
      tourRankName: string;
      titlesWon: number;
      finalsLost: number;
    }>;
  };
  season2026: {
    matchesCount: number;
    wins: number;
    losses: number;
    winPct: number | null;
    tournamentsCount: number;
    surfaces: Record<string, { wins: number; losses: number }>;
  };
  matchStats: {
    matchesWithStats: number;
    statsCoveragePct: number;
    sampleStatsTotals: {
      aces: number;
      doubleFaults: number;
      firstServePct: number | null;
      firstServePointsWonPct: number | null;
      secondServePointsWonPct: number | null;
      breakPointsSavedPct: number | null;
      breakPointsConvertedPct: number | null;
    };
  };
  gaps: string[];
  estimatedRequestsNeeded: {
    profile: number;
    career: number;
    titles: number;
    seasonMatches: number;
    total: number;
  };
}

async function runAudit() {
  console.log('=== TENNISSCOPE: DYNAMIC CURRENT TOP 5 AUDIT ===\n');

  // 1. Quota Window Audit
  const quotaWindowKey = getQuotaWindowKey();
  const remainingBudget = await tennisApiClient.getRemainingBudget();
  const todayUsed = await tennisApiClient.getTodayRequestCount();

  console.log(`Quota Window Key: ${quotaWindowKey}`);
  console.log(`Local Ledger Usage in Window: ${todayUsed} requests`);
  console.log(`Remaining Budget in Window:   ${remainingBudget} requests (Limit: 45)\n`);

  // 2. Resolve Dynamic Current Top 5 from latest RankingSnapshot
  const latestSnapshot = await prisma.rankingSnapshot.findFirst({
    orderBy: { rankingDate: 'desc' },
    select: { rankingDate: true },
  });

  if (!latestSnapshot) {
    throw new Error('No ranking snapshots found in DB!');
  }

  const latestDate = latestSnapshot.rankingDate;
  const targetYear = latestDate.getFullYear();
  console.log(`Authoritative Latest Ranking Date: ${latestDate.toISOString().split('T')[0]}\n`);

  const top5Snapshots = await prisma.rankingSnapshot.findMany({
    where: {
      rankingDate: latestDate,
      rank: { lte: 5 },
    },
    include: {
      player: {
        include: {
          careerStat: true,
          titles: { orderBy: { tourRankId: 'asc' } },
          matchesAsPlayer1: {
            where: {
              matchDate: {
                gte: new Date(`${targetYear}-01-01`),
                lte: new Date(`${targetYear}-12-31T23:59:59.999Z`),
              },
            },
            include: {
              tournament: true,
              playerStats: true,
            },
          },
          matchesAsPlayer2: {
            where: {
              matchDate: {
                gte: new Date(`${targetYear}-01-01`),
                lte: new Date(`${targetYear}-12-31T23:59:59.999Z`),
              },
            },
            include: {
              tournament: true,
              playerStats: true,
            },
          },
        },
      },
    },
    orderBy: { rank: 'asc' },
  });

  const audits: Top5PlayerAudit[] = [];

  for (const snap of top5Snapshots) {
    const p = snap.player;
    const allMatches = [...p.matchesAsPlayer1, ...p.matchesAsPlayer2];

    let wins = 0;
    let losses = 0;
    const tournamentsSet = new Set<string>();
    const surfaces: Record<string, { wins: number; losses: number }> = {
      Hard: { wins: 0, losses: 0 },
      Clay: { wins: 0, losses: 0 },
      Grass: { wins: 0, losses: 0 },
    };

    let matchesWithStats = 0;
    let totalAces = 0;
    let totalDF = 0;
    let total1stIn = 0;
    let total1stOf = 0;
    let total1stWon = 0;
    let total1stTotal = 0;
    let total2ndWon = 0;
    let total2ndTotal = 0;
    let totalBPSaved = 0;
    let totalBPFaced = 0;
    let totalBPWon = 0;
    let totalBPChances = 0;

    for (const m of allMatches) {
      const isWinner = m.winnerId === p.id;
      if (isWinner) wins++;
      else losses++;

      if (m.tournament?.name) tournamentsSet.add(m.tournament.name);

      const surface = m.tournament?.surface || 'Hard';
      if (!surfaces[surface]) surfaces[surface] = { wins: 0, losses: 0 };
      if (isWinner) surfaces[surface].wins++;
      else surfaces[surface].losses++;

      const pStat = m.playerStats?.find((s) => s.playerId === p.id);
      if (pStat && (pStat.aces != null || pStat.firstServe != null)) {
        matchesWithStats++;
        totalAces += pStat.aces || 0;
        totalDF += pStat.doubleFaults || 0;
        total1stIn += pStat.firstServe || 0;
        total1stOf += pStat.firstServeOf || 0;
        total1stWon += pStat.firstServePointsWon || 0;
        total1stTotal += pStat.firstServePointsTotal || 0;
        total2ndWon += pStat.secondServePointsWon || 0;
        total2ndTotal += pStat.secondServePointsTotal || 0;
        totalBPSaved += pStat.breakPointsSaved || 0;
        totalBPFaced += pStat.breakPointsFaced || 0;
        totalBPWon += pStat.breakPointsWon || 0;
        totalBPChances += pStat.breakPointChances || 0;
      }
    }

    const gaps: string[] = [];
    const estimatedRequests = { profile: 0, career: 0, titles: 0, seasonMatches: 0, total: 0 };

    // Check Profile
    const hasBasicProfile = Boolean(p.birthday && p.countryCode && p.turnedPro != null);
    if (!hasBasicProfile) {
      gaps.push('Missing basic profile fields (birthday/age or turnedPro)');
      estimatedRequests.profile = 1;
    }

    // Check Career
    const hasCareer = Boolean(p.careerStat);
    if (!hasCareer) {
      gaps.push('Missing career statistics (W-L, favourite surface, titles/finals)');
      estimatedRequests.career = 1;
    }

    // Check Titles
    const titlesCount = p.titles.length;
    if (titlesCount === 0) {
      gaps.push('Missing titles / trophy cabinet breakdown');
      estimatedRequests.titles = 1;
    }

    // Check Season Matches
    if (allMatches.length < 10) {
      gaps.push(`Low 2026 match coverage (${allMatches.length} matches, under standard baseline 10)`);
      estimatedRequests.seasonMatches = 1;
    }

    estimatedRequests.total =
      estimatedRequests.profile +
      estimatedRequests.career +
      estimatedRequests.titles +
      estimatedRequests.seasonMatches;

    const audit: Top5PlayerAudit = {
      rank: snap.rank,
      playerId: p.id,
      externalId: p.externalId,
      name: p.name,
      points: snap.points,
      rankingDate: latestDate.toISOString().split('T')[0],
      basicProfile: {
        hasBirthday: !!p.birthday,
        birthday: p.birthday ? p.birthday.toISOString().split('T')[0] : null,
        age: parseAge(p.birthday),
        hasCountry: !!p.countryCode,
        countryCode: p.countryCode,
        turnedPro: p.turnedPro,
        heightCm: p.heightCm,
        weightKg: p.weightKg,
        hand: p.hand,
        backhand: p.backhand,
        coach: p.coach,
        birthplace: p.birthplace,
        residence: p.residence,
        status: p.status,
        careerHighRank: p.careerHighRank,
        careerHighDate: p.careerHighDate ? p.careerHighDate.toISOString().split('T')[0] : null,
      },
      career: {
        hasCareer,
        careerWins: p.careerStat?.careerWins ?? null,
        careerLosses: p.careerStat?.careerLosses ?? null,
        careerWinPct: winPercentage(p.careerStat?.careerWins, p.careerStat?.careerLosses),
        favouriteSurface: p.careerStat?.favouriteSurface ?? null,
        careerFinals: p.careerStat?.careerFinals ?? null,
        careerTitles: p.careerStat?.careerTitles ?? null,
        careerRunnerUps: p.careerStat?.careerRunnerUps ?? null,
      },
      titles: {
        count: titlesCount,
        breakdown: p.titles.map((t) => ({
          tourRankId: t.tourRankId,
          tourRankName: t.tourRankName,
          titlesWon: t.titlesWon,
          finalsLost: t.finalsLost,
        })),
      },
      season2026: {
        matchesCount: allMatches.length,
        wins,
        losses,
        winPct: winPercentage(wins, losses),
        tournamentsCount: tournamentsSet.size,
        surfaces,
      },
      matchStats: {
        matchesWithStats,
        statsCoveragePct: allMatches.length > 0 ? (matchesWithStats / allMatches.length) * 100 : 0,
        sampleStatsTotals: {
          aces: totalAces,
          doubleFaults: totalDF,
          firstServePct: firstServePct(total1stIn, total1stOf),
          firstServePointsWonPct: firstServePointsWonPct(total1stWon, total1stTotal),
          secondServePointsWonPct: secondServePointsWonPct(total2ndWon, total2ndTotal),
          breakPointsSavedPct: breakPointsSavedPct(totalBPSaved, totalBPFaced),
          breakPointsConvertedPct: breakPointsConvertedPct(totalBPWon, totalBPChances),
        },
      },
      gaps,
      estimatedRequestsNeeded: estimatedRequests,
    };

    audits.push(audit);
  }

  // Print Coverage Matrix and Detailed Breakdown
  console.log('-------------------------------------------------------------------------------------------------------------------');
  console.log('| Rank | Player Name           | External ID | Profile | Career | Titles | 2026 Matches | Match Stats | Requests Needed |');
  console.log('-------------------------------------------------------------------------------------------------------------------');
  let grandTotalRequests = 0;
  for (const a of audits) {
    const profStr = a.basicProfile.hasBirthday && a.basicProfile.hasCountry && a.basicProfile.turnedPro != null ? 'COMPLETE' : 'INCOMPLETE';
    const carStr = a.career.hasCareer ? 'COMPLETE' : 'MISSING';
    const titStr = a.titles.count > 0 ? `${a.titles.count} entries` : 'MISSING';
    const matStr = `${a.season2026.matchesCount} matches`;
    const statStr = `${a.matchStats.matchesWithStats}/${a.season2026.matchesCount} (${a.matchStats.statsCoveragePct.toFixed(0)}%)`;
    console.log(
      `| #${a.rank}   | ${a.name.padEnd(21)} | ${String(a.externalId).padEnd(11)} | ${profStr.padEnd(7)} | ${carStr.padEnd(6)} | ${titStr.padEnd(6)} | ${matStr.padEnd(12)} | ${statStr.padEnd(11)} | ${String(a.estimatedRequestsNeeded.total).padEnd(15)} |`
    );
    grandTotalRequests += a.estimatedRequestsNeeded.total;
  }
  console.log('-------------------------------------------------------------------------------------------------------------------');
  console.log(`TOTAL ESTIMATED REQUESTS REQUIRED FOR TOP 5: ${grandTotalRequests} requests\n`);

  for (const a of audits) {
    console.log(`=== RANK #${a.rank}: ${a.name} (externalId: ${a.externalId}, id: ${a.playerId}) ===`);
    console.log(`  Points: ${a.points} | Ranking Date: ${a.rankingDate}`);
    console.log(`  Profile: Country=${a.basicProfile.countryCode}, Birthday=${a.basicProfile.birthday}, Age=${a.basicProfile.age}, TurnedPro=${a.basicProfile.turnedPro}, Height=${a.basicProfile.heightCm}cm, Weight=${a.basicProfile.weightKg}kg, Plays=${a.basicProfile.hand}/${a.basicProfile.backhand}, Coach=${a.basicProfile.coach}`);
    console.log(`  Career: Wins=${a.career.careerWins}, Losses=${a.career.careerLosses}, WinPct=${a.career.careerWinPct?.toFixed(1)}%, FavSurface=${a.career.favouriteSurface}, Titles=${a.career.careerTitles}, Finals=${a.career.careerFinals}`);
    console.log(`  Titles Count: ${a.titles.count}`);
    if (a.titles.count > 0) {
      console.log(`  Titles Breakdown: ${a.titles.breakdown.map((t) => `${t.tourRankName}: ${t.titlesWon}W/${t.finalsLost}F`).join(', ')}`);
    }
    console.log(`  2026 Season: Matches=${a.season2026.matchesCount} (${a.season2026.wins}W-${a.season2026.losses}L, WinPct=${a.season2026.winPct?.toFixed(1)}%), Tournaments=${a.season2026.tournamentsCount}`);
    console.log(`  Surfaces W-L: Hard(${a.season2026.surfaces.Hard?.wins || 0}W-${a.season2026.surfaces.Hard?.losses || 0}L), Clay(${a.season2026.surfaces.Clay?.wins || 0}W-${a.season2026.surfaces.Clay?.losses || 0}L), Grass(${a.season2026.surfaces.Grass?.wins || 0}W-${a.season2026.surfaces.Grass?.losses || 0}L)`);
    console.log(`  Match Stats Coverage: ${a.matchStats.matchesWithStats}/${a.season2026.matchesCount} matches (${a.matchStats.statsCoveragePct.toFixed(1)}%)`);
    if (a.matchStats.matchesWithStats > 0) {
      console.log(`    Aces=${a.matchStats.sampleStatsTotals.aces}, DoubleFaults=${a.matchStats.sampleStatsTotals.doubleFaults}, 1stServe%=${a.matchStats.sampleStatsTotals.firstServePct?.toFixed(1)}%, 1stWon%=${a.matchStats.sampleStatsTotals.firstServePointsWonPct?.toFixed(1)}%, 2ndWon%=${a.matchStats.sampleStatsTotals.secondServePointsWonPct?.toFixed(1)}%, BPSaved%=${a.matchStats.sampleStatsTotals.breakPointsSavedPct?.toFixed(1)}%`);
    }
    console.log(`  Gaps Detected: ${a.gaps.length === 0 ? 'NONE (DATA COMPLETE)' : a.gaps.join('; ')}`);
    console.log(`  Estimated Requests Needed: Profile=${a.estimatedRequestsNeeded.profile}, Career=${a.estimatedRequestsNeeded.career}, Titles=${a.estimatedRequestsNeeded.titles}, SeasonMatches=${a.estimatedRequestsNeeded.seasonMatches} -> TOTAL: ${a.estimatedRequestsNeeded.total}\n`);
  }
}

runAudit()
  .catch((e) => {
    console.error('Audit failed:', e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());

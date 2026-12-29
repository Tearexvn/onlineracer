import {
  AIRunnerState,
  BotTournamentId,
  RelativeWindSample,
  RunnerState,
  WeatherCondition,
} from '../types';
import { DraftingClusterSet } from './AerodynamicsSystem';
import { GeneratedField, generateTournamentField } from './BotGenerator';
import { BotPsychologyEngine, PlayerBaitEvent } from './BotPsychologyEngine';

export class AIManager {
  public runners: AIRunnerState[] = [];
  private readonly psychology = new BotPsychologyEngine();

  public generateField(
    tournamentId: BotTournamentId,
    remotePlayerCount = 0
  ): GeneratedField {
    const field = generateTournamentField(tournamentId, remotePlayerCount);
    this.psychology.reset(field.top1Tier, field.leadReferencePaceSec);
    this.runners = field.bots;
    return field;
  }

  public update(
    realDt: number,
    raceDt: number,
    raceTimeSec: number,
    allRunners: readonly RunnerState[] = this.runners,
    baitEvent?: PlayerBaitEvent,
    weather?: WeatherCondition,
    relWind?: RelativeWindSample,
    clusters?: DraftingClusterSet
  ): void {
    this.psychology.update(
      realDt,
      raceDt,
      raceTimeSec,
      this.runners,
      allRunners,
      baitEvent,
      weather,
      relWind,
      clusters
    );
  }
}

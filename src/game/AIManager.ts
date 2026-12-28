import { AIRunnerState, BotTournamentId, RunnerState } from '../types';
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
    this.psychology.reset(field.top1Tier);
    this.runners = field.bots;
    return field;
  }

  public update(
    realDt: number,
    raceDt: number,
    raceTimeSec: number,
    allRunners: readonly RunnerState[] = this.runners,
    baitEvent?: PlayerBaitEvent
  ): void {
    this.psychology.update(realDt, raceDt, raceTimeSec, this.runners, allRunners, baitEvent);
  }
}

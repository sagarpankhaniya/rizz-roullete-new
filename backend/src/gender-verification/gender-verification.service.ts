import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RedisService } from '../redis/redis.service';
import { UsersService } from '../users/users.service';

type BinaryGender = 'male' | 'female';

type AiGenderResponse = {
  faceDetected: boolean;
  multipleFaces?: boolean;
  gender?: BinaryGender;
  confidence?: number;
};

export type GenderVerificationResult = AiGenderResponse & {
  expectedGender: BinaryGender;
  matchesProfile: boolean | null;
  confidenceAccepted: boolean;
  verificationPassed: boolean;
  accountBanned: boolean;
};

export type GenderVerificationBatchResult = {
  frames: GenderVerificationResult[];
  verificationPassed: boolean;
  accountBanned: boolean;
  matchingFrames: number;
  mismatchingFrames: number;
  sawMultipleFaces: boolean;
};

const BAN_REASON =
  'Account banned after gender verification mismatch.';

@Injectable()
export class GenderVerificationService {
  private readonly logger = new Logger(GenderVerificationService.name);
  private readonly aiServiceUrl: string;
  private readonly confidenceThreshold: number;
  private readonly required: boolean;

  constructor(
    config: ConfigService,
    private readonly usersService: UsersService,
    private readonly redis: RedisService,
  ) {
    this.aiServiceUrl = (
      config.get<string>('aiService.url') ?? 'http://127.0.0.1:8000'
    ).replace(/\/$/, '');
    this.confidenceThreshold =
      config.get<number>('aiService.genderConfidenceThreshold') ?? 0.6;
    this.required =
      config.get<boolean>('verification.enforceCameraVerification') ?? false;
    if (!this.required) {
      this.logger.warn(
        'Gender verification disabled (ENFORCE_CAMERA_VERIFICATION=false or non-production NODE_ENV).',
      );
    }
  }

  async verify(
    userId: string,
    image: string,
  ): Promise<GenderVerificationResult> {
    const batch = await this.verifyBatch(userId, [image]);
    const frame = batch.frames[0];
    if (!frame) {
      throw new ServiceUnavailableException(
        'Gender verification did not return a result.',
      );
    }
    return frame;
  }

  async verifyBatch(
    userId: string,
    images: string[],
  ): Promise<GenderVerificationBatchResult> {
    const user = await this.usersService.findById(userId);
    if (!user) {
      throw new NotFoundException('User not found.');
    }
    if (user.isBanned) {
      throw new ForbiddenException({
        error: user.banReason ?? 'You are banned.',
        code: 'USER_BANNED',
      });
    }
    if (user.gender !== 'male' && user.gender !== 'female') {
      throw new BadRequestException(
        'A male or female profile gender is required for verification.',
      );
    }

    if (!this.required) {
      const stub: GenderVerificationResult = {
        faceDetected: true,
        expectedGender: user.gender,
        matchesProfile: true,
        confidenceAccepted: true,
        verificationPassed: true,
        accountBanned: false,
      };
      return {
        frames: [stub],
        verificationPassed: true,
        accountBanned: false,
        matchingFrames: 1,
        mismatchingFrames: 0,
        sawMultipleFaces: false,
      };
    }

    const frames: GenderVerificationResult[] = [];
    let verificationPassed = false;
    let accountBanned = false;
    let matchingFrames = 0;
    let mismatchingFrames = 0;
    let sawMultipleFaces = false;

    const expectedGender = user.gender as BinaryGender;

    for (const image of images) {
      const frame = await this.inferFrame(expectedGender, userId, image);
      frames.push(frame);
      sawMultipleFaces ||= Boolean(frame.multipleFaces);
      verificationPassed = frame.verificationPassed;
      accountBanned = frame.accountBanned;
      if (
        frame.matchesProfile !== null &&
        frame.confidenceAccepted
      ) {
        if (frame.matchesProfile) {
          matchingFrames += 1;
        } else {
          mismatchingFrames += 1;
        }
      }
      if (accountBanned || verificationPassed) {
        break;
      }
    }

    return {
      frames,
      verificationPassed,
      accountBanned,
      matchingFrames,
      mismatchingFrames,
      sawMultipleFaces,
    };
  }

  private async inferFrame(
    expectedGender: BinaryGender,
    userId: string,
    image: string,
  ): Promise<GenderVerificationResult> {
    let response: Response;
    try {
      response = await fetch(`${this.aiServiceUrl}/verify-gender`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ image }),
        signal: AbortSignal.timeout(25_000),
      });
    } catch (error) {
      this.logger.error(
        `AI gender request failed: ${(error as Error).message}`,
      );
      throw new ServiceUnavailableException(
        'Gender verification is temporarily unavailable.',
      );
    }

    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      this.logger.error(
        `AI gender request returned ${response.status}: ${detail.slice(0, 300)}`,
      );
      throw new ServiceUnavailableException(
        'Gender verification is temporarily unavailable.',
      );
    }

    const result = (await response.json()) as AiGenderResponse;
    const canCompare =
      result.faceDetected &&
      !result.multipleFaces &&
      (result.gender === 'male' || result.gender === 'female');
    const matchesProfile = canCompare ? result.gender === expectedGender : null;
    const confidenceAccepted =
      typeof result.confidence === 'number' &&
      result.confidence >= this.confidenceThreshold;
    const isConfidentMatch =
      matchesProfile === true && confidenceAccepted;
    const isConfidentMismatch =
      matchesProfile === false && confidenceAccepted;

    const detectedGender =
      result.gender === 'male' || result.gender === 'female'
        ? result.gender
        : undefined;

    const { verificationPassed, accountBanned } =
      await this.recordFrameResult(userId, {
        isConfidentMatch,
        isConfidentMismatch,
        detectedGender,
      });

    return {
      faceDetected: Boolean(result.faceDetected),
      ...(result.multipleFaces !== undefined
        ? { multipleFaces: Boolean(result.multipleFaces) }
        : {}),
      ...(result.gender ? { gender: result.gender } : {}),
      ...(typeof result.confidence === 'number'
        ? { confidence: result.confidence }
        : {}),
      expectedGender,
      matchesProfile,
      confidenceAccepted,
      verificationPassed,
      accountBanned,
    };
  }

  async isVerified(userId: string): Promise<boolean> {
    if (!this.required) {
      return true;
    }
    const value = await this.redis
      .getClient()
      .get(this.redis.key(`gender-verification:verified:${userId}`));
    return value === '1';
  }

  /** After admin unban: drop counters so a fresh verification flow can start. */
  async resetVerificationState(userId: string): Promise<void> {
    const client = this.redis.getClient();
    await client.del(
      this.redis.key(`gender-verification:progress:${userId}`),
      this.redis.key(`gender-verification:mismatch:${userId}`),
      this.redis.key(`gender-verification:verified:${userId}`),
    );
  }

  private async recordFrameResult(
    userId: string,
    outcome: {
      isConfidentMatch: boolean;
      isConfidentMismatch: boolean;
      detectedGender?: BinaryGender;
    },
  ): Promise<{ verificationPassed: boolean; accountBanned: boolean }> {
    const client = this.redis.getClient();
    const progressKey = this.redis.key(
      `gender-verification:progress:${userId}`,
    );
    const mismatchKey = this.redis.key(
      `gender-verification:mismatch:${userId}`,
    );
    const verifiedKey = this.redis.key(
      `gender-verification:verified:${userId}`,
    );

    if (outcome.isConfidentMismatch) {
      await client.del(progressKey, verifiedKey);
      const mismatchCount = await client.incr(mismatchKey);
      await client.expire(mismatchKey, 60);

      if (mismatchCount >= 2) {
        await client.del(mismatchKey);
        if (
          outcome.detectedGender === 'male' ||
          outcome.detectedGender === 'female'
        ) {
          await this.usersService.banUserForGenderMismatch(
            userId,
            BAN_REASON,
            outcome.detectedGender,
          );
          this.logger.warn(
            `Banned user ${userId} after gender verification mismatch; profile gender set to ${outcome.detectedGender}`,
          );
        } else {
          await this.usersService.banUser(userId, BAN_REASON);
          this.logger.warn(
            `Banned user ${userId} after gender verification mismatch (no detected gender to sync)`,
          );
        }
        return { verificationPassed: false, accountBanned: true };
      }

      return { verificationPassed: false, accountBanned: false };
    }

    if (!outcome.isConfidentMatch) {
      // Keep an existing verified session alive across temporary no-face frames
      // so in-call rechecks do not unlock matchmaking incorrectly.
      await client.del(progressKey);
      const stillVerified = await client.get(verifiedKey);
      return {
        verificationPassed: stillVerified === '1',
        accountBanned: false,
      };
    }

    await client.del(mismatchKey);
    const count = await client.incr(progressKey);
    await client.expire(progressKey, 60);
    if (count < 2) {
      const stillVerified = await client.get(verifiedKey);
      return {
        verificationPassed: stillVerified === '1',
        accountBanned: false,
      };
    }

    await client.set(verifiedKey, '1', 'EX', 30 * 60);
    return { verificationPassed: true, accountBanned: false };
  }
}

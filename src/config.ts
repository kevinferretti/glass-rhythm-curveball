const humanPaddleResponse = Object.freeze({
  responseRate: -30 * Math.log(1 / 3),
});

const deterministicBotPaddleResponse = Object.freeze({
  maxAcceleration: 260,
});

export type BotProfileKey = "striker" | "counter";

export type BotProfile = {
  aggression: number;
  reaction: number;
  spinIntent: number;
  disguise: number;
};

export type RankedLadderTier = {
  id: string;
  label: string;
  shortLabel: string;
  requiredWins: number;
  botProfile: BotProfileKey;
  reactionScale: number;
  spinScale: number;
  disguiseBonus: number;
};

const botProfiles: Record<BotProfileKey, BotProfile> = {
  striker: {
    aggression: 0.78,
    reaction: 1.07,
    spinIntent: 0.9,
    disguise: 0.2,
  },
  counter: {
    aggression: 0.56,
    reaction: 0.98,
    spinIntent: 0.44,
    disguise: 0.15,
  },
};

export const arena = {
  width: 5,
  height: 5,
  depth: 15,
  wallZ: 7.5,
};

export const cameraRig = {
  targetHeightFill: 0.9,
  targetWidthFill: 0.92,
};

export const paddles = {
  size: 1.72,
  wallInset: 0.08,
  responseRate: humanPaddleResponse.responseRate,
};

export const physics = {
  baseSpeed: 10.4,
  aimStrength: 3.15,
  swipeLaunchInfluence: 0.42,
  minSwipeForSpin: 0.9,
  fullSwipeForSpin: 12.4,
  maxSwipeForSpin: 30,
  maxSpin: 4.8,
  recentSwipeAttackRate: 34,
  recentSwipeDecayRate: 5.2,
  serveBallOffset: 0.36,
  minForwardSpeed: 10.1,
  maxPace: 28,
  curveStrength: 5.7,
  curveEarlyBoost: 1.55,
  curveEarlyWindow: 0.28,
  spinDecayRate: 2,
  lateSpinStartSwipe: 8.8,
  lateSpinFullSwipe: 16,
  maxLateSpin: 4.5,
  lateCurveStrength: 13,
  lateCurveDelay: 0.34,
  lateCurveWindow: 0.26,
  lateSpinDecayRate: 1.16,
  maxTransverseSpeed: 10.2,
  wallBounce: 0.94,
  wallSpinBounce: -0.66,
  cornerAimSofteningStart: 0.68,
  cornerAimDamping: 0.34,
  cornerEscapeStart: 0.76,
  cornerEscapeImpulse: 1.25,
  cornerSpinDamping: 0.58,
};

export const gameplay = {
  autoBotServeDelaySeconds: 0.72,
  botPaddle: deterministicBotPaddleResponse,
  match: {
    targetScore: 7,
    winBy: 1,
    rankedWinBy: 2,
  },
  botProfiles,
  rankedLadder: {
    storageKey: "glass-rhythm-curveball:ranked-ladder:v1",
    tiers: [
      {
        id: "bronze",
        label: "Bronze Circuit",
        shortLabel: "BRONZE",
        requiredWins: 2,
        botProfile: "counter",
        reactionScale: 0.92,
        spinScale: 0.74,
        disguiseBonus: -0.03,
      },
      {
        id: "silver",
        label: "Silver Circuit",
        shortLabel: "SILVER",
        requiredWins: 3,
        botProfile: "counter",
        reactionScale: 1,
        spinScale: 0.9,
        disguiseBonus: 0,
      },
      {
        id: "gold",
        label: "Gold Circuit",
        shortLabel: "GOLD",
        requiredWins: 3,
        botProfile: "striker",
        reactionScale: 1,
        spinScale: 0.94,
        disguiseBonus: 0,
      },
      {
        id: "prism",
        label: "Prism Circuit",
        shortLabel: "PRISM",
        requiredWins: 4,
        botProfile: "striker",
        reactionScale: 1.06,
        spinScale: 1.06,
        disguiseBonus: 0.03,
      },
      {
        id: "apex",
        label: "Apex Circuit",
        shortLabel: "APEX",
        requiredWins: 0,
        botProfile: "striker",
        reactionScale: 1.12,
        spinScale: 1.16,
        disguiseBonus: 0.05,
      },
    ] satisfies RankedLadderTier[],
  },
};

export const renderQuality = {
  desktopMaxPixelRatio: 2,
  mobileMaxPixelRatio: 1.5,
  minPixelRatio: 1,
  slowFrameSeconds: 1 / 48,
  recoverFrameSeconds: 1 / 58,
  slowFrameCountForStepDown: 24,
  fastFrameCountForStepUp: 180,
  pixelRatioStep: 0.15,
};

export const multiplayer = {
  onlinePracticePaddle: humanPaddleResponse,
  rankedPaddle: humanPaddleResponse,
  p2p: {
    peerConnection: {
      iceServers: [{ urls: ["stun:stun.l.google.com:19302"] }],
    },
    negotiationTimeoutMs: 8_000,
    statsIntervalMs: 1_000,
  },
  opponentInterpolation: {
    minDelayMs: 72,
    maxDelayMs: 150,
    sampleSafetyIntervals: 1.25,
    oneWayLatencyWeight: 0.5,
    rttJitterWeight: 1,
    paddleJitterWeight: 1.75,
  },
  ballCorrection: {
    sampleDistance: 0.01,
    settleDistance: 0.001,
    smallDistance: 0.35,
    largeDistance: 1.6,
    minBlendSeconds: 0.075,
    maxBlendSeconds: 0.16,
    hardSnapDistance: 1.85,
  },
  reconnectGraceMs: 30_000,
  reconnectBaseDelayMs: 450,
  reconnectMaxDelayMs: 5_000,
};

export type HudElements = {
  playerTag: HTMLElement;
  playerLabel: HTMLElement;
  playerScore: HTMLElement;
  botTag: HTMLElement;
  botLabel: HTMLElement;
  botScore: HTMLElement;
  matchCore: HTMLElement;
  statusText: HTMLElement;
  rallyText: HTMLElement;
  spinMeter: HTMLMeterElement;
  paceMeter: HTMLMeterElement;
  ladderPanel: HTMLElement;
  ladderMode: HTMLElement;
  ladderRank: HTMLElement;
  ladderMeter: HTMLMeterElement;
  ladderProgress: HTMLElement;
  ladderDetail: HTMLElement;
  audioToggle: HTMLButtonElement;
  onlinePanel: HTMLElement;
  onlineModeLabel: HTMLElement;
  onlineRoomCode: HTMLElement;
  onlineSetupControls: HTMLElement;
  onlineRoomControls: HTMLElement;
  createOnlineButton: HTMLButtonElement;
  matchmakingButton: HTMLButtonElement;
  leaderboardButton: HTMLButtonElement;
  rankedMatchButton: HTMLButtonElement;
  onlineBotButton: HTMLButtonElement;
  p2pRoomButton: HTMLButtonElement;
  joinRoomInput: HTMLInputElement;
  joinRoomButton: HTMLButtonElement;
  roomLeaderboardButton: HTMLButtonElement;
  copyInviteButton: HTMLButtonElement;
  leaveRoomButton: HTMLButtonElement;
  leaderboardPanel: HTMLElement;
  leaderboardStatus: HTMLElement;
  leaderboardList: HTMLOListElement;
  leaderboardEmpty: HTMLElement;
  leaderboardCloseButton: HTMLButtonElement;
  connectionPanel: HTMLElement;
  routeLabel: HTMLElement;
  routeDetail: HTMLElement;
  retryDirectButton: HTMLButtonElement;
  serverRouteButton: HTMLButtonElement;
  matchPanel: HTMLElement;
  matchPanelKicker: HTMLElement;
  matchPanelTitle: HTMLElement;
  matchPanelStats: HTMLElement;
  copyResultButton: HTMLButtonElement;
  rematchButton: HTMLButtonElement;
  serveHint: HTMLElement;
  serveHintKicker: HTMLElement;
  serveHintAction: HTMLElement;
};

export type GameDom = {
  canvas: HTMLCanvasElement;
  hud: HudElements;
};

function requiredElement<T extends Element>(selector: string) {
  const element = document.querySelector<T>(selector);
  if (!element) {
    throw new Error(`Missing required game DOM node: ${selector}`);
  }
  return element;
}

export function getGameDom(): GameDom {
  return {
    canvas: requiredElement<HTMLCanvasElement>("#game"),
    hud: {
      playerTag: requiredElement<HTMLElement>(".player-tag--home"),
      playerLabel: requiredElement<HTMLElement>("#playerLabel"),
      playerScore: requiredElement<HTMLElement>("#playerScore"),
      botTag: requiredElement<HTMLElement>(".player-tag--away"),
      botLabel: requiredElement<HTMLElement>("#botLabel"),
      botScore: requiredElement<HTMLElement>("#botScore"),
      matchCore: requiredElement<HTMLElement>(".match-core"),
      statusText: requiredElement<HTMLElement>("#statusText"),
      rallyText: requiredElement<HTMLElement>("#rallyText"),
      spinMeter: requiredElement<HTMLMeterElement>("#spinMeter"),
      paceMeter: requiredElement<HTMLMeterElement>("#paceMeter"),
      ladderPanel: requiredElement<HTMLElement>("#ladderPanel"),
      ladderMode: requiredElement<HTMLElement>("#ladderMode"),
      ladderRank: requiredElement<HTMLElement>("#ladderRank"),
      ladderMeter: requiredElement<HTMLMeterElement>("#ladderMeter"),
      ladderProgress: requiredElement<HTMLElement>("#ladderProgress"),
      ladderDetail: requiredElement<HTMLElement>("#ladderDetail"),
      audioToggle: requiredElement<HTMLButtonElement>("#audioToggle"),
      onlinePanel: requiredElement<HTMLElement>("#onlinePanel"),
      onlineModeLabel: requiredElement<HTMLElement>("#onlineModeLabel"),
      onlineRoomCode: requiredElement<HTMLElement>("#onlineRoomCode"),
      onlineSetupControls: requiredElement<HTMLElement>("#onlineSetupControls"),
      onlineRoomControls: requiredElement<HTMLElement>("#onlineRoomControls"),
      createOnlineButton: requiredElement<HTMLButtonElement>("#createOnlineButton"),
      matchmakingButton: requiredElement<HTMLButtonElement>("#matchmakingButton"),
      leaderboardButton: requiredElement<HTMLButtonElement>("#leaderboardButton"),
      rankedMatchButton: requiredElement<HTMLButtonElement>("#rankedMatchButton"),
      onlineBotButton: requiredElement<HTMLButtonElement>("#onlineBotButton"),
      p2pRoomButton: requiredElement<HTMLButtonElement>("#p2pRoomButton"),
      joinRoomInput: requiredElement<HTMLInputElement>("#joinRoomInput"),
      joinRoomButton: requiredElement<HTMLButtonElement>("#joinRoomButton"),
      roomLeaderboardButton: requiredElement<HTMLButtonElement>("#roomLeaderboardButton"),
      copyInviteButton: requiredElement<HTMLButtonElement>("#copyInviteButton"),
      leaveRoomButton: requiredElement<HTMLButtonElement>("#leaveRoomButton"),
      leaderboardPanel: requiredElement<HTMLElement>("#leaderboardPanel"),
      leaderboardStatus: requiredElement<HTMLElement>("#leaderboardStatus"),
      leaderboardList: requiredElement<HTMLOListElement>("#leaderboardList"),
      leaderboardEmpty: requiredElement<HTMLElement>("#leaderboardEmpty"),
      leaderboardCloseButton: requiredElement<HTMLButtonElement>("#leaderboardCloseButton"),
      connectionPanel: requiredElement<HTMLElement>("#connectionPanel"),
      routeLabel: requiredElement<HTMLElement>("#routeLabel"),
      routeDetail: requiredElement<HTMLElement>("#routeDetail"),
      retryDirectButton: requiredElement<HTMLButtonElement>("#retryDirectButton"),
      serverRouteButton: requiredElement<HTMLButtonElement>("#serverRouteButton"),
      matchPanel: requiredElement<HTMLElement>("#matchPanel"),
      matchPanelKicker: requiredElement<HTMLElement>("#matchPanelKicker"),
      matchPanelTitle: requiredElement<HTMLElement>("#matchPanelTitle"),
      matchPanelStats: requiredElement<HTMLElement>("#matchPanelStats"),
      copyResultButton: requiredElement<HTMLButtonElement>("#copyResultButton"),
      rematchButton: requiredElement<HTMLButtonElement>("#rematchButton"),
      serveHint: requiredElement<HTMLElement>("#serveHint"),
      serveHintKicker: requiredElement<HTMLElement>("#serveHint span"),
      serveHintAction: requiredElement<HTMLElement>("#serveHint strong"),
    },
  };
}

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
  audioToggle: HTMLButtonElement;
  connectionPanel: HTMLElement;
  routeLabel: HTMLElement;
  routeDetail: HTMLElement;
  retryDirectButton: HTMLButtonElement;
  serverRouteButton: HTMLButtonElement;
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
      audioToggle: requiredElement<HTMLButtonElement>("#audioToggle"),
      connectionPanel: requiredElement<HTMLElement>("#connectionPanel"),
      routeLabel: requiredElement<HTMLElement>("#routeLabel"),
      routeDetail: requiredElement<HTMLElement>("#routeDetail"),
      retryDirectButton: requiredElement<HTMLButtonElement>("#retryDirectButton"),
      serverRouteButton: requiredElement<HTMLButtonElement>("#serverRouteButton"),
      serveHint: requiredElement<HTMLElement>("#serveHint"),
      serveHintKicker: requiredElement<HTMLElement>("#serveHint span"),
      serveHintAction: requiredElement<HTMLElement>("#serveHint strong"),
    },
  };
}

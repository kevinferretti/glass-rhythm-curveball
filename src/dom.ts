export type HudElements = {
  playerLabel: HTMLElement;
  playerScore: HTMLElement;
  botLabel: HTMLElement;
  botScore: HTMLElement;
  statusText: HTMLElement;
  rallyText: HTMLElement;
  spinMeter: HTMLMeterElement;
  paceMeter: HTMLMeterElement;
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
      playerLabel: requiredElement<HTMLElement>("#playerLabel"),
      playerScore: requiredElement<HTMLElement>("#playerScore"),
      botLabel: requiredElement<HTMLElement>("#botLabel"),
      botScore: requiredElement<HTMLElement>("#botScore"),
      statusText: requiredElement<HTMLElement>("#statusText"),
      rallyText: requiredElement<HTMLElement>("#rallyText"),
      spinMeter: requiredElement<HTMLMeterElement>("#spinMeter"),
      paceMeter: requiredElement<HTMLMeterElement>("#paceMeter"),
      serveHint: requiredElement<HTMLElement>("#serveHint"),
      serveHintKicker: requiredElement<HTMLElement>("#serveHint span"),
      serveHintAction: requiredElement<HTMLElement>("#serveHint strong"),
    },
  };
}

export type HudElements = {
  playerScore: HTMLElement;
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
      playerScore: requiredElement<HTMLElement>("#playerScore"),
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

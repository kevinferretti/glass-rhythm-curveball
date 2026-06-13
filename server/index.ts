import { CurveballRoomServer } from "./RoomServer";

const server = new CurveballRoomServer();
const { host, port } = await server.listen();

console.log(`Curveball multiplayer server listening on ws://${host}:${port}/multiplayer`);

function shutdown() {
  server
    .close()
    .catch((error) => {
      console.error(error);
      process.exitCode = 1;
    })
    .finally(() => {
      process.exit();
    });
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
